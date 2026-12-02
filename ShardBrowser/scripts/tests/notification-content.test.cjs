const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
function harness(title) {
  const dom = new JSDOM(`<title>${title}</title><div id="pane-side"><div role="row" aria-label="+52 123456789 2026 unread messages"><span data-testid="icon-unread-count" aria-label="4 mensajes no leídos">4</span></div><div role="row"><span data-testid="icon-unread-count" aria-label="2 mensajes no leídos">2</span></div></div>`, { runScripts: "outside-only", url: "https://web.whatsapp.com/" });
  const { window } = dom;
  window.Element.prototype.getBoundingClientRect = () => ({ width: 20, height: 20 });
  window.setInterval = () => 1;
  const reports = [];
  window.chrome = { runtime: { sendMessage: (value, callback) => { reports.push(value); callback({ ok: true }); } } };
  for (const file of ["unread-count.js", "content.js"]) window.eval(fs.readFileSync(path.join(__dirname, "../../src-tauri/browser-extension/shardx-notification-bridge", file), "utf8"));
  return { dom, window, reports };
}
test("canonical title total beats phone numbers and message totals in translated WhatsApp rows", () => {
  const h = harness("(5) WhatsApp");
  assert.equal(h.reports[0].unread, 5);
  h.dom.window.close();
});
test("title changes push immediately; without title, count only actual unread-chat badges", async () => {
  const h = harness("WhatsApp");
  assert.equal(h.reports[0].unread, 2);
  h.window.document.title = "(7) WhatsApp";
  await new Promise(resolve => setTimeout(resolve, 230));
  assert.equal(h.reports.at(-1).unread, 7);
  h.window.document.title = "WhatsApp";
  h.window.document.querySelectorAll('[data-testid="icon-unread-count"]').forEach(node => node.remove());
  await new Promise(resolve => setTimeout(resolve, 230));
  assert.equal(h.reports.at(-1).unread, 0);
  h.dom.window.close();
});
