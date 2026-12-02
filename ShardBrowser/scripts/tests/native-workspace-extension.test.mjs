import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../../src-tauri/browser-extension/shardx-native-workspace/background.js", import.meta.url), "utf8");
const nativeHost = await readFile(new URL("../../src-tauri/src/native_host/workspace.rs", import.meta.url), "utf8");
const readiness = nativeHost.match(/const WORKSPACE_TOOLS_READY: &str = r#"([\s\S]*?)"#;/)?.[1];

test("worker readiness waits for delayed background initialization without executing an action", async () => {
  assert.ok(readiness, "the native host supplies its real readiness expression");
  let calls = 0;
  const context = vm.createContext({ setTimeout, Date });
  const waiting = vm.runInContext(readiness, context);
  setTimeout(() => { context.workspaceTools = () => { calls++; }; }, 35);
  assert.equal(await waiting, true);
  assert.equal(calls, 0, "readiness never creates a duplicate tab or repeats a tool action");
  assert.equal(await vm.runInContext(readiness, context), true, "an initialized worker is immediately ready");
});

test("worker readiness ends when initialization never completes", async () => {
  let now = 0;
  const context = vm.createContext({
    Date: { now: () => now },
    setTimeout: (callback, delay) => { now += delay; queueMicrotask(callback); },
  });
  assert.equal(await vm.runInContext(readiness, context), false);
  assert.equal(now, 3000, "an unavailable worker has a bounded wait");
});

async function fixture(initial, closeDuringTransfer = false) {
  const windows = structuredClone(initial);
  const handlers = [];
  const calls = [];
  const errors = [];
  const bookmarks = [];
  let zoom = 1;
  const event = { addListener: callback => handlers.push(callback) };
  const tab = id => windows.flatMap(w => w.tabs).find(t => t.id === id);
  const detach = id => {
    const owner = windows.find(w => w.tabs.some(t => t.id === id));
    const result = owner.tabs.splice(owner.tabs.findIndex(t => t.id === id), 1)[0];
    if (!owner.tabs.length) windows.splice(windows.indexOf(owner), 1);
    return result;
  };
  let nextId = 100;
  const chrome = {
    windows: {
      onCreated: event, onRemoved: event,
      async getAll() { return structuredClone(windows); },
      async create(options) {
        calls.push(["create", options]);
        if (closeDuringTransfer) { detach(options.tabId); throw Error("tab closed"); }
        const moved = detach(options.tabId);
        const window = { id: nextId++, type: "normal", tabs: [moved] };
        moved.windowId = window.id;
        windows.push(window);
        for (const handler of handlers) void handler();
        return structuredClone(window);
      }
    },
    tabs: {
      onCreated: event, onAttached: event,
      async query(filter) { return structuredClone(windows.flatMap(w => w.tabs).filter(t =>
        (!filter.windowId || t.windowId === filter.windowId) && (!filter.active || t.active))); },
      async create(options) {
        const owner = windows.find(w => w.id === options.windowId);
        assert.ok(owner, "new tabs use the existing primary window");
        owner.tabs.forEach(t => { t.active = false; });
        const created = { id: nextId++, ...options };
        owner.tabs.push(created);
        calls.push(["createTab", options]);
        return created;
      },
      async getZoom() { return zoom; },
      async setZoom(id, value) { assert.ok(tab(id)); zoom = value; },
      async get(id) { const found = tab(id); if (!found) throw Error("tab closed"); return found; },
      async move(id, options) {
        calls.push(["move", id, options]);
        const owner = windows.find(w => w.tabs.some(t => t.id === id));
        assert(owner);
        const moved = detach(id);
        moved.windowId = options.windowId;
        windows.find(w => w.id === options.windowId).tabs.push(moved);
        for (const handler of handlers) void handler();
      },
      async update(id, options) {
        const moved = tab(id);
        const owner = windows.find(w => w.id === moved.windowId);
        owner.tabs.forEach(t => { t.active = t.id === id; });
        Object.assign(moved, options);
      }
    },
    bookmarks: {
      async search({ url }) { return bookmarks.filter(b => b.url === url); },
      async getTree() { return [{ children: [{ id: "bar", folderType: "bookmarks-bar" }] }]; },
      async create(value) { bookmarks.push({ ...value, id: String(bookmarks.length) }); },
      async remove(id) { bookmarks.splice(bookmarks.findIndex(b => b.id === id), 1); },
    },
    management: { async getAll() { return [
      { id: "native", type: "extension", enabled: true },
      { id: "action-extension", type: "extension", enabled: true, name: "Action tool", optionsUrl: "chrome-extension://action/options.html" },
    ]; } },
    runtime: { id: "native", onStartup: event, onInstalled: event }
  };
  const context = vm.createContext({ chrome, setTimeout, console: { error: (...args) => errors.push(args) } });
  vm.runInContext(source, context);
  await new Promise(resolve => setTimeout(resolve, 350));
  return { windows, calls, errors, tools: context.workspaceTools, bookmarks };
}
const normal = { id: 1, type: "normal", tabs: [{ id: 10, windowId: 1, active: true }] };
const popup = { id: 2, type: "popup", tabs: [{ id: 20, windowId: 2, active: true, state: "retained" }] };

test("popups move existing tabs directly; event bursts settle", async () => {
  const result = await fixture([normal, popup]);
  assert.equal(result.windows.length, 1);
  assert.equal(result.windows[0].id, 1);
  assert.deepEqual(result.windows[0].tabs.map(t => t.id), [10, 20]);
  assert.equal(result.windows[0].tabs[1].state, "retained");
  assert.deepEqual(result.calls.map(c => c[0]), ["move"]);
  assert.equal(result.errors.length, 0);
});
test("restored normal windows merge without creating or reloading tabs", async () => {
  const result = await fixture([normal, { ...popup, type: "normal" }]);
  assert.equal(result.windows.length, 1);
  assert.deepEqual(result.calls.map(c => c[0]), ["move"]);
});
test("a lone popup becomes the primary normal window", async () => {
  const result = await fixture([popup]);
  assert.equal(result.windows.length, 1);
  assert.equal(result.windows[0].type, "normal");
  assert.equal(result.windows[0].tabs[0].id, 20);
});
test("last popup closing during primary creation settles without retry loop", async () => {
  const result = await fixture([popup], true);
  assert.equal(result.windows.length, 0);
  assert.equal(result.calls.length, 1);
  assert.equal(result.errors.length, 1);
});

test("browser tools use the selected profile's active tab, persist bookmarks and create tabs in the existing window", async () => {
  const result = await fixture([{ ...normal, tabs: [
    { id: 10, windowId: 1, active: true, title: "Selected", url: "https://selected.test/" },
    { id: 11, windowId: 1, active: false, title: "Background", url: "https://background.test/" },
  ] }]);
  const state = await result.tools("state");
  assert.equal(state.extensions.length, 1, "internal host extension is omitted");
  assert.equal(state.bookmarked, false);
  assert.equal((await result.tools("bookmark")).bookmarked, true);
  assert.equal(result.bookmarks[0].url, "https://selected.test/");
  assert.equal((await result.tools("bookmark")).bookmarked, false);
  assert.equal(result.bookmarks.length, 0);
  await assert.rejects(result.tools("unsupported"), /Unknown browser tool/);
  await result.tools("newTab", "about:blank#unique-target");
  assert.equal(result.windows.length, 1);
  assert.equal(result.windows[0].tabs.at(-1).url, "about:blank#unique-target");
  assert.equal(result.calls.at(-1)[0], "createTab");
});
