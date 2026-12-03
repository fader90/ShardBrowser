const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");
const root = process.env.VERIFY_EXTENSION_ROOT || path.join(__dirname, "../../src-tauri/browser-extension/shardx-web-assistant");
const source = fs.readFileSync(path.join(root, "content.js"), "utf8");

function load(context, name) {
  vm.runInContext(fs.readFileSync(path.join(root, "translation-guard.js"), "utf8"), context);
  const start = source.search(new RegExp(`  (?:async )?function ${name}\\(`));
  assert.ok(start >= 0, name);
  vm.runInContext(source.slice(start, source.indexOf("\n  }", start) + 4), context);
}

function fixture() {
  const dom = new JSDOM('<div id="main"><footer><div contenteditable="true" role="textbox">你好</div><button aria-label="Enviar"><svg><title>ic-send-filled</title></svg></button></footer></div><div id="plugin"></div>');
  const { window } = dom, { document } = window;
  const composer = document.querySelector("[contenteditable]");
  const native = [], calls = [], statuses = [];
  const context = vm.createContext({
    window, document, host: document.querySelector("#plugin"), setTimeout, clearTimeout,
    translationConfig: { outgoingSource: "zh-CN", outgoingTarget: "es" },
    composerText: node => node.textContent, findComposer: () => composer,
    sendingComposers: new Set(), allowNextSendClick: new Set(),
    translationEnabled: () => true,
    translateOutgoingAndSend: node => calls.push(node.textContent),
    composerStatus: (_node, text) => statuses.push(text),
    languageLabel: code => code,
  });
  for (const name of ["isSpanishLikely", "detectLanguage", "textMatchesLanguage",
    "translationResultMatchesTarget", "shouldTranslateDraft", "isComposerSendButton",
    "installComposerSendGuards"]) load(context, name);
  context.installComposerSendGuards();
  for (const type of ["keydown", "keypress", "keyup", "click"]) {
    document.addEventListener(type, () => native.push(type), true);
  }
  return { dom, window, document, composer, context, native, calls, statuses };
}

test("Spanish output rejects unchanged Chinese, mixed Chinese, supplementary Han and other scripts", () => {
  const f = fixture();
  for (const text of ["你好", "Hola，中文", "𠮷野家", "こんにちは", "Здравствуйте", "مرحبا", "Hello, this is a test message."]) {
    assert.equal(f.context.translationResultMatchesTarget(text, "es"), false, text);
  }
  for (const text of ["Hola", "Correcto", "¡Buenos días!", "OK", "123", "🙂"]) {
    assert.equal(f.context.translationResultMatchesTarget(text, "es"), true, text);
  }
  assert.equal(f.context.translationResultMatchesTarget("Hola", "zh-CN"), false);
  assert.equal(f.context.translationResultMatchesTarget("こんにちは", "ja"), true);
  assert.equal(f.context.translationResultMatchesTarget("สวัสดี", "th"), true);
  f.dom.window.close();
});

test("a stale release marker never permits Chinese at the final native event boundary", () => {
  const f = fixture();
  f.context.allowNextSendClick.add(f.composer);
  f.context.sendingComposers.add(f.composer);
  f.document.querySelector("button").click();
  assert.deepEqual(f.native, []);
  f.dom.window.close();
});

test("send decision follows target language even when source is misconfigured or equal to target", () => {
  const f = fixture();
  for (const sourceLanguage of ["en", "es", "auto", "zh-CN"]) {
    f.context.translationConfig.outgoingSource = sourceLanguage;
    assert.equal(f.context.shouldTranslateDraft("你好"), true, sourceLanguage);
    assert.equal(f.context.shouldTranslateDraft("Hola"), false, sourceLanguage);
  }
  f.dom.window.close();
});

test("turning auto-translation off does not silently send a wrong-language draft", () => {
  const f = fixture();
  f.context.translationEnabled = () => false;
  f.document.querySelector("button").click();
  assert.deepEqual(f.native, []);
  assert.deepEqual(f.calls, []);
  assert.ok(f.statuses.some(text => /翻译/.test(text)));
  f.dom.window.close();
});

test("IME confirm can commit text but never reaches native send; keyup cannot leak Chinese either", () => {
  const f = fixture();
  for (const type of ["keydown", "keypress"]) {
    const event = new f.window.KeyboardEvent(type, { key: "Enter", isComposing: true, bubbles: true, cancelable: true });
    f.composer.dispatchEvent(event);
    assert.equal(event.defaultPrevented, false, "preserve browser IME default");
  }
  const keyup = new f.window.KeyboardEvent("keyup", { key: "Enter", bubbles: true, cancelable: true });
  f.composer.dispatchEvent(keyup);
  assert.deepEqual(f.native, []);
  assert.deepEqual(f.calls, []);
  f.dom.window.close();
});

test("a connected but no-op handler fails closed before native send", () => {
  const dom = new JSDOM('<div id="main"><footer><div contenteditable="true" role="textbox">你好</div><button aria-label="Enviar"></button></footer></div>');
  const context = vm.createContext({ window: dom.window, document: dom.window.document });
  vm.runInContext(fs.readFileSync(path.join(root, "composer-send-guard.js"), "utf8"), context);
  context.ShardXComposerSendGuard.connect(() => {});
  let sent = false;
  dom.window.document.addEventListener("click", () => { sent = true; }, true);
  dom.window.document.querySelector("button").click();
  assert.equal(sent, false);
  dom.window.close();
});
