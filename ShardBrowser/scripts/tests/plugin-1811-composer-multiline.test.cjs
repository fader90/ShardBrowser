const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");
const root = process.env.VERIFY_EXTENSION_ROOT || path.join(__dirname, "../../src-tauri/browser-extension/shardx-web-assistant");
const source = fs.readFileSync(path.join(root, "content.js"), "utf8");

function fixture(html, renderedText) {
  const dom = new JSDOM(`<div contenteditable="true" data-lexical-editor="true">${html}</div>`);
  const composer = dom.window.document.querySelector("[contenteditable]");
  // Match Chromium's observed innerText: block layout inserted five newlines
  // between three Lexical paragraphs, although the document contains two.
  if (renderedText !== undefined) Object.defineProperty(composer, "innerText", { configurable: true, value: renderedText });
  const context = vm.createContext({
    MutationObserver: dom.window.MutationObserver, setTimeout, clearTimeout,
    findComposer: () => composer,
  });
  for (const name of ["composerText", "waitForComposerText", "replaceComposerText"]) {
    const start = source.search(new RegExp(`  (?:async )?function ${name}\\(`));
    assert.ok(start >= 0, name);
    vm.runInContext(source.slice(start, source.indexOf("\n  }", start) + 4), context);
  }
  return { dom, composer, context };
}

test("Lexical paragraph structure, not CSS innerText, defines multiline draft", () => {
  const f = fixture('<p><span>Hola. </span></p><p><br data-lexical-managed-linebreak="true"></p><p><span>Segunda línea.</span></p>',
    "Hola. \n\n\n\n\nSegunda línea.");
  try {
    assert.equal(f.context.composerText(f.composer), "Hola. \n\nSegunda línea.");
  } finally { f.dom.window.close(); }
});

test("inline breaks and formatted spans keep meaningful text and spacing", () => {
  const f = fixture("<p><strong>Uno</strong><br><em>dos</em></p><p>tres  cuatro</p>", "CSS-dependent text");
  try {
    assert.equal(f.context.composerText(f.composer), "Uno\ndos\ntres  cuatro");
    f.composer.removeAttribute("data-lexical-editor");
    assert.equal(f.context.composerText(f.composer), "CSS-dependent text", "non-Lexical fallback is unchanged");
    assert.equal(f.context.composerText({ value: "  Uno\r\ndos  " }), "Uno\ndos");
  } finally { f.dom.window.close(); }
});

test("bridge-updated multiline translation is accepted despite visual paragraph gaps", async () => {
  const expected = "Hola. \n\nSegunda línea.";
  const f = fixture("<p>中文原文</p>", "中文原文");
  try {
    f.context.callComposeBridge = async (action, payload) => {
      if (action === "get-active-chat") return { active: true, id: "self-test" };
      assert.equal(action, "set-compose-text");
      assert.equal(payload.text, expected);
      f.composer.innerHTML = '<p>Hola. </p><p><br data-lexical-managed-linebreak="true"></p><p>Segunda línea.</p>';
      Object.defineProperty(f.composer, "innerText", { configurable: true, value: "Hola. \n\n\n\n\nSegunda línea." });
      return { ok: true };
    };
    await f.context.replaceComposerText(f.composer, expected);
    assert.equal(f.context.composerText(f.composer), expected);
  } finally { f.dom.window.close(); }
});

test("multiline comparison still rejects changed content and changed internal spaces", async () => {
  const f = fixture("<p>Uno</p><p>dos  tres</p>", "Uno\n\ndos  tres");
  try {
    assert.equal(await f.context.waitForComposerText(f.composer, "Uno\ndos  tres", 20), true);
    assert.equal(await f.context.waitForComposerText(f.composer, "Uno\ndos tres", 20), false);
    assert.equal(await f.context.waitForComposerText(f.composer, "Otro\ndos  tres", 20), false);
  } finally { f.dom.window.close(); }
});
