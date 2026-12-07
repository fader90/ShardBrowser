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


test("nested unread badge icons survive Spanish labels and hidden account geometry", () => {
  const h = harness("WhatsApp");
  const pane = h.window.document.querySelector("#pane-side");
  pane.innerHTML = '<div role="row" aria-label="+52 1234 2026"><span data-testid="icon-unread-count"><span>3</span></span></div><div role="row"><span data-testid="icon-unread-count"><span>1</span></span></div>';
  h.window.Element.prototype.getBoundingClientRect = () => ({ width: 0, height: 0 });
  // A hidden native account has no painted bounds, but these real DOM badges
  // are still unread. Do not equate compositor visibility with read status.
  Object.defineProperty(h.window.document, "hidden", { value: true, configurable: true });
  return new Promise(resolve => setTimeout(resolve, 230)).then(() => {
    assert.equal(h.reports.at(-1).unread, 2);
    h.dom.window.close();
  });
});

test("visible nested badges count chats once, not every nested child or phone digit", async () => {
  const h = harness("WhatsApp");
  h.window.document.querySelector("#pane-side").innerHTML = '<div role="row" aria-label="+52 123456789 2026 unread"><span data-testid="icon-unread-count" aria-label="3 mensajes no leídos"><span>3</span></span></div>';
  await new Promise(resolve => setTimeout(resolve, 230));
  assert.equal(h.reports.at(-1).unread, 1);
  h.dom.window.close();
});
