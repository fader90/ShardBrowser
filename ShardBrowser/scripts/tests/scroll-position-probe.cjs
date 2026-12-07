// Deterministic work accounting of the production controller, not an FPS mock.
const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const [source, mode] = process.argv.slice(2);
assert(source && ["baseline", "modified"].includes(mode));
const context = { module: { exports: {} } };
vm.runInNewContext(fs.readFileSync(source, "utf8"), context);
const dom = new JSDOM("<section></section>");
const doc = dom.window.document, el = doc.querySelector("section");
let reads = 0, now = 0, sequence = 0;
const timers = new Map();
Object.defineProperty(doc, "hidden", { value: false });
Object.defineProperty(el, "clientHeight", { value: 500 });
Object.defineProperty(el, "scrollHeight", { value: 100000 });
el.getBoundingClientRect = () => ({ top: 0, bottom: 500, height: 500 });
for (let i = 0; i < 1000; i++) {
  const n = doc.createElement("div"); n.dataset.testid = "msg-container"; n.dataset.id = String(i);
  n.getBoundingClientRect = () => { reads++; return { top: i * 100 - el.scrollTop, bottom: (i + 1) * 100 - el.scrollTop }; };
  el.append(n);
}
const controller = context.module.exports.create({
  window: dom.window, document: doc, now: () => now,
  setTimer(fn, ms) { timers.set(++sequence, { fn, at: now + ms }); return sequence; },
  clearTimer(id) { timers.delete(id); },
  getSurface: () => ({ element: el, token: "chat" }),
  resolveContext: async () => ({ accountId: "account", conversationId: "chat" }),
  read: () => ({ entries: [] }), write() {},
});
(async () => {
  await controller.refresh(); reads = 0;
  for (let i = 0; i < 50; i++) { el.scrollTop = i; el.dispatchEvent(new dom.window.Event("scroll")); }
  const immediateRectReads = reads;
  for (;;) {
    const entry = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
    if (!entry || entry[1].at > 120) break;
    now = entry[1].at; timers.delete(entry[0]); entry[1].fn();
  }
  if (mode === "baseline") assert(immediateRectReads >= 50000);
  else { assert.equal(immediateRectReads, 0); assert(reads <= 7); }
  console.log(JSON.stringify({ mode, messages: 1000, scrollEvents: 50, immediateRectReads, totalRectReadsAt120ms: reads, result: "PASS" }));
  controller.destroy(); dom.window.close();
})().catch(error => { console.error(error); dom.window.close(); process.exitCode = 1; });
