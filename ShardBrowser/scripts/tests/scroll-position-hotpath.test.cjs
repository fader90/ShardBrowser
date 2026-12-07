const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const fs = require("node:fs");
const vm = require("node:vm");
const sandbox = { module: { exports: {} } };
vm.runInNewContext(fs.readFileSync(process.env.POSITION_SOURCE || path.resolve(__dirname, "../../src-tauri/browser-extension/shardx-web-assistant/conversation-position.js"), "utf8"), sandbox);
const { create } = sandbox.module.exports;

async function fixture(count = 1000) {
  const dom = new JSDOM('<main id="main"><section></section><footer><input></footer></main><aside></aside>');
  const doc = dom.window.document, pane = doc.querySelector("section");
  let reads = 0, surfaceReads = 0, writes = 0, sequence = 0, now = 0, stored;
  const timers = new Map();
  Object.defineProperty(doc, "hidden", { value: false });
  Object.defineProperty(pane, "clientHeight", { value: 500 });
  Object.defineProperty(pane, "scrollHeight", { value: count * 100 });
  pane.getBoundingClientRect = () => ({ top: 0, bottom: 500, height: 500 });
  for (let i = 0; i < count; i++) {
    const node = doc.createElement("div");
    node.dataset.testid = "msg-container"; node.dataset.id = String(i);
    node.getBoundingClientRect = () => { reads++; return { top: i * 100 - pane.scrollTop, bottom: (i + 1) * 100 - pane.scrollTop }; };
    pane.append(node);
  }
  const controller = create({
    window: dom.window, document: doc, now: () => now,
    setTimer(fn, ms) { timers.set(++sequence, { fn, at: now + ms }); return sequence; },
    clearTimer(id) { timers.delete(id); },
    getSurface() { surfaceReads++; return { element: pane, token: "chat" }; },
    resolveContext: async () => ({ accountId: "account", conversationId: "chat" }),
    read: () => ({ entries: [] }), write: value => { stored = value; writes++; },
  });
  await controller.refresh();
  reads = surfaceReads = writes = 0;
  return {
    doc, pane, controller, get reads() { return reads; }, get surfaceReads() { return surfaceReads; },
    get writes() { return writes; }, get stored() { return stored; },
    async advance(to) {
      for (;;) {
        const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > to) break;
        now = next[1].at; timers.delete(next[0]); next[1].fn();
        await Promise.resolve();
      }
      now = to;
    },
    dispose() { controller.destroy(); dom.window.close(); },
  };
}

test("50 scroll events do not synchronously measure 1000 messages", async () => {
  const f = await fixture();
  try {
    for (let i = 0; i < 50; i++) { f.pane.scrollTop = i; f.pane.dispatchEvent(new f.doc.defaultView.Event("scroll")); }
    assert.equal(f.reads, 0, "scroll callback must not force layout");
    assert.equal(f.surfaceReads, 0, "scroll callback must not query the conversation DOM");
    await f.advance(120);
    assert(f.reads <= 7, `visible anchors should short-circuit: ${f.reads} geometry reads`);
    assert.equal(f.surfaceReads, 1);
    await f.advance(400);
    assert.equal(f.writes, 1);
    assert.equal(f.stored.entries[0].anchors[0].offset, -49);
  } finally { f.dispose(); }
});

test("unrelated pointer movement/typing never queries the conversation surface", async () => {
  const f = await fixture();
  try {
    for (let i = 0; i < 50; i++) {
      f.doc.querySelector("aside").dispatchEvent(new f.doc.defaultView.WheelEvent("wheel", { bubbles: true }));
      f.doc.querySelector("input").dispatchEvent(new f.doc.defaultView.KeyboardEvent("keydown", { key: "a", bubbles: true }));
    }
    assert.equal(f.surfaceReads, 0);
    assert.equal(f.reads, 0);
  } finally { f.dispose(); }
});

test("ordinary wheel bursts validate the surface once at capture, not per input", async () => {
  const f = await fixture();
  try {
    for (let i = 0; i < 50; i++) f.pane.dispatchEvent(new f.doc.defaultView.WheelEvent("wheel", { bubbles: true }));
    assert.equal(f.surfaceReads, 0);
    assert.equal(f.controller.status().result, "user-controlled");
    await f.advance(120);
    assert.equal(f.surfaceReads, 1);
    assert(f.reads <= 6);
  } finally { f.dispose(); }
});

test("explicit checkpoint cancels a queued capture and keeps the final position", async () => {
  const f = await fixture();
  try {
    f.pane.scrollTop = 42; f.pane.dispatchEvent(new f.doc.defaultView.Event("scroll"));
    f.controller.checkpoint();
    const reads = f.reads;
    await f.advance(400);
    assert.equal(f.reads, reads, "no redundant delayed capture after a checkpoint");
    assert.equal(f.stored.entries[0].anchors[0].offset, -42);
  } finally { f.dispose(); }
});
