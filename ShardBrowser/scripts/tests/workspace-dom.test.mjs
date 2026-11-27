import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { join } from "node:path";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
const { JSDOM } = createRequire(import.meta.url)("jsdom");
const dom = new JSDOM('<div id="root"></div>', { url: "http://localhost/" });
for (const key of ["window", "document", "localStorage", "HTMLElement", "HTMLDialogElement", "Event", "KeyboardEvent", "MouseEvent"]) globalThis[key] = dom.window[key];
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
const directory = await mkdtemp(fileURLToPath(new URL(".workspace-dom-", import.meta.url)));
test.after(() => rm(directory, { recursive: true, force: true }));
const sourceRoot = fileURLToPath(new URL("../../src/", import.meta.url));
const result = await build({
  stdin: { contents: `export { FirstRunGate } from './widgets/FirstRunGate/FirstRunGate'; export { WorkspacePage } from './pages/workspace/index'; export { NativeBrowserPane } from './pages/workspace/NativeBrowserPane'; export { useWorkspace } from './pages/workspace/state'; export { AppShell } from './widgets/AppShell/AppShell'; export { ThemeProvider } from '@proxyshard/shardx-ui-kit'; export { useProfile } from './entities/profile'; export { useNav } from './shared/model/navigation'; export { useLang } from './shared/i18n';`, resolveDir: sourceRoot, loader: "tsx" },
  bundle: true, write: false, format: "esm", platform: "node", packages: "external", loader: { ".css": "empty" }, jsx: "automatic",
  plugins: [{ name: "test-only-native-ipc", setup(builder) {
    builder.onResolve({ filter: /^@proxyshard\/shardx-ui-kit$/ }, () => ({ path: fileURLToPath(import.meta.resolve("@proxyshard/shardx-ui-kit")) }));
    builder.onResolve({ filter: /^@tauri-apps\// }, (args) => ({ path: args.path, namespace: "native-test" }));
    builder.onLoad({ filter: /.*/, namespace: "native-test" }, () => ({ contents: `export const invoke = (...args) => globalThis.__workspaceInvoke(...args); export const listen = async () => () => {}; export const open = async () => null; export const save = async () => null; export const openPath = async () => {}; export const openUrl = async () => {};`, loader: "js" }));
  } }],
});
const modulePath = join(directory, "workspace.mjs");
await writeFile(modulePath, result.outputFiles[0].text);
const { WorkspacePage, NativeBrowserPane, useWorkspace, AppShell, ThemeProvider, useProfile, useNav, useLang, FirstRunGate } = await import(pathToFileURL(modulePath).href);
function Frame() {
  const { layout, focused } = useWorkspace();
  return React.createElement(ThemeProvider, null, React.createElement(AppShell, { navigationHidden: focused || !layout.navigation, focused }, React.createElement(WorkspacePage)));
}
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const pending = new Map();
const raw = (id) => ({ name: id, _meta: { id }, navigator: { user_agent: `${id}-agent` } });
const profiles = ["Alpha", "Beta"].map((id) => ({ id, name: id, tags: [], folder: "", proxy_id: null, pinned: false, extensions: [] }));
globalThis.__workspaceInvoke = async (command, args) => {
  if (command === "profile_get") { const request = deferred(); pending.set(args.id, request); return request.promise; }
  if (command === "workspace_info") return { config_root: "/preview/config", data_root: "/preview/data", runtime_root: "/preview/runtime", api_port: 40326, view_transport: "engine_native_abi_pending", single_window: { available: false, transport: "engine_native_abi_pending", engine_version: "158.0.8127.36", engine_build: "4", reason: "fixed engine native view ABI pending" } };
  if (command === "host_screen") return [1280, 800];
  if (command === "gpu_compat_report") return [];
  if (command === "extension_list") return [];
  throw new Error(`Unexpected IPC: ${command}`);
};
const host = document.getElementById("root");
const root = createRoot(host);
const click = async (element) => { assert.ok(element, "click target exists"); await act(async () => element.click()); };
const button = (text) => [...host.querySelectorAll("button")].find((el) => el.textContent === text);
const select = (label) => host.querySelector(`select[aria-label="${label}"]`);

test("pinned installed engine opens the workbench without installing a missing fingerprint library", async () => {
  const gateHost = document.createElement("div");
  document.body.append(gateHost);
  const gateRoot = createRoot(gateHost);
  const previous = globalThis.__workspaceInvoke;
  const calls = [];
  window.__TAURI_INTERNALS__ = {};
  globalThis.__workspaceInvoke = async command => {
    calls.push(command);
    if (command === "license_status") return { can_launch: true };
    if (command === "runtime_status") return {
      installed: true, fingerprints_installed: false, update_available: false,
      spec: { browser: { key: "macos-arm64", label: "test" } },
      engine_lock: { binary_path: "/bundle/engine", locked_files: 351 },
    };
    throw new Error(`Unexpected installer invocation: ${command}`);
  };
  try {
    await act(async () => gateRoot.render(React.createElement(FirstRunGate, null, "workbench-ready")));
    assert.equal(gateHost.textContent, "workbench-ready");
    assert.deepEqual(calls, ["license_status", "runtime_status"]);
  } finally {
    await act(async () => gateRoot.unmount());
    gateHost.remove();
    globalThis.__workspaceInvoke = previous;
    delete window.__TAURI_INTERNALS__;
  }
});

test("real workspace switches accounts, rejects stale details and restores hidden panels", async () => {
  useLang.getState().setLang("en");
  useProfile.setState({ profiles, proxies: [], fingerprints: [], status: "ready", init: async () => {}, startProcessPolling: () => () => {} });
  await act(async () => root.render(React.createElement(Frame)));
  assert.equal(host.querySelector("h2").textContent, "Alpha");
  assert.ok(host.querySelector(".ws-toolbar"), "workspace uses the shared shell toolbar");
  assert.equal(host.querySelector(".ws-header"), null, "legacy workspace header is not rendered");
  assert.equal(host.querySelector(".ws-primary").disabled, true);
  assert.ok(host.querySelector(".ws-fallback"), "independent launch remains visibly secondary");
  assert.ok(button("Fallback: independent window"));
  await act(async () => useWorkspace.getState().updateLayout({ header: false }));
  assert.ok(button("Full environment settings"), "hiding the toolbar keeps the active-account editor reachable");
  assert.equal(host.querySelectorAll(".ws-content-heading").length, 1, "account identity uses one heading row");
  await act(async () => useWorkspace.getState().updateLayout({ header: true }));
  const switcher = select("Quick account switch");
  assert.ok(switcher);
  await act(async () => { switcher.value = "Beta"; switcher.dispatchEvent(new Event("change", { bubbles: true })); });
  await act(async () => { pending.get("Beta").resolve(raw("Beta")); });
  await act(async () => { pending.get("Alpha").resolve(raw("Alpha")); });
  assert.equal(host.querySelector("h2").textContent, "Beta");
  assert.ok(host.textContent.includes("Beta-agent"));
  assert.ok(!host.textContent.includes("Alpha-agent"));
  const accountPane = () => host.querySelector(".ws-accounts");
  await click(host.querySelector(".ws-pane-heading button"));
  assert.equal(accountPane(), null);
  await click(button("Focus"));
  assert.equal(host.querySelector(".app-navigation"), null);
  assert.ok(select("Quick account switch"));
  await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  assert.ok(host.querySelector(".app-navigation"));
  assert.equal(accountPane(), null, "focus exit preserves previously hidden panel");
  await click(host.querySelector('nav button[title="Proxies"]'));
  assert.equal(useNav.getState().section, "proxies");
  const saved = JSON.parse(localStorage.getItem("niuniu.single-window.layout.v1"));
  assert.equal(saved.accounts, false);
  assert.equal(saved.activeId, undefined);
  await act(async () => root.unmount());
});

test("full environment dialog reuses the existing editor and account binding", async () => {
  const nextRoot = createRoot(host);
  useWorkspace.setState({ activeId: null });
  useProfile.getState().cancelEdit();
  await act(async () => nextRoot.render(React.createElement(Frame)));
  await act(async () => { pending.get("Alpha").resolve(raw("Alpha")); });
  const trigger = button("Full environment settings");
  trigger.focus();
  await click(trigger);
  assert.ok(host.querySelector("dialog[open]"), "editor opens while the stored configuration is loading");
  assert.equal(select("Quick account switch").disabled, true, "a pending edit cannot race an account switch");
  await act(async () => { pending.get("Alpha").resolve({ ...raw("Alpha"), _meta: { id: "Alpha", extensions: ["existing-tool"], proxy_id: "original-proxy" } }); });
  const dialog = host.querySelector("dialog[open]");
  assert.ok(dialog, "editor opens in the same document");
  assert.equal(useProfile.getState().draft.proxy_id, "original-proxy");
  assert.deepEqual(useProfile.getState().draft.extensions, ["existing-tool"]);
  assert.ok(dialog.querySelector("input"), "original editor inputs render");
  assert.equal(select("Quick account switch").disabled, true);
  await act(async () => { useProfile.getState().cancelEdit(); });
  assert.equal(host.querySelector("dialog"), null);
  assert.equal(document.activeElement, trigger);
  await act(async () => nextRoot.unmount());
});

test("native browser controls bind real view identifiers, hide behind dialogs and release their viewport", async () => {
  const calls = [];
  const previous = globalThis.__workspaceInvoke;
  globalThis.MutationObserver = dom.window.MutationObserver;
  globalThis.ResizeObserver = class { constructor(callback) { this.callback = callback; } observe() { this.callback(); } disconnect() {} };
  globalThis.requestAnimationFrame = callback => setTimeout(callback, 0);
  globalThis.cancelAnimationFrame = clearTimeout;
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  const rectangle = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function () {
    return this.classList.contains("ws-native-viewport")
      ? { x: 100, y: 120, width: 800, height: 500, top: 120, left: 100, right: 900, bottom: 620 }
      : rectangle.call(this);
  };
  globalThis.__workspaceInvoke = async (command, args) => {
    calls.push({ command, args });
    if (command === "workspace_native_state") return {
      activeId: "Alpha", sources: [{ profileId: "Alpha", viewId: "view-a", session: "session-a", ready: true, targetId: "target-a" }],
      tabs: [{ id: "target-a", title: "Native page", url: "https://example.test/" }],
    };
    if (command === "workspace_native_action" || command === "workspace_native_bounds") return null;
    throw new Error(`Unexpected native pane IPC: ${command}`);
  };
  const nativeRoot = createRoot(host);
  try {
    await act(async () => { nativeRoot.render(React.createElement(NativeBrowserPane, { profileId: "Alpha", suspended: false })); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    assert.ok(calls.some(call => call.command === "workspace_native_bounds" && call.args.visible && call.args.width === 800));
    assert.equal(host.querySelector("canvas, iframe, webview"), null, "the renderer only owns native view controls, not mirrored page pixels");
    await click(host.querySelector('[aria-label="New tab"]'));
    assert.ok(calls.some(call => call.command === "workspace_native_action" && call.args.action === "newTab"
      && call.args.binding.profileId === "Alpha" && call.args.binding.viewId === "view-a" && call.args.binding.session === "session-a"));
    assert.ok(calls.filter(call => call.command === "workspace_native_bounds").every(call =>
      call.args.binding.profileId === "Alpha" && call.args.binding.session === "session-a"));
    const dialog = document.createElement("dialog"); document.body.append(dialog); dialog.showModal();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    assert.equal(calls.filter(call => call.command === "workspace_native_bounds").at(-1).args.visible, false);
    dialog.remove();
    await act(async () => { nativeRoot.render(React.createElement(NativeBrowserPane, { profileId: "Beta", suspended: false })); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    assert.equal(calls.filter(call => call.command === "workspace_native_bounds").at(-1).args.visible, false, "an Alpha view must not remain visible for Beta");
  } finally {
    await act(async () => nativeRoot.unmount());
    assert.equal(calls.filter(call => call.command === "workspace_native_bounds").at(-1).args.visible, false);
    HTMLElement.prototype.getBoundingClientRect = rectangle;
    globalThis.__workspaceInvoke = previous;
  }
});
