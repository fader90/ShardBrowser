const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const root = process.env.VERIFY_EXTENSION_ROOT || path.join(__dirname, '../../src-tauri/browser-extension/shardx-web-assistant');
const source = fs.readFileSync(path.join(root, 'content.js'), 'utf8');
function load(context, name) {
  const start = source.search(new RegExp(`  (?:async )?function ${name}\\(`));
  assert.ok(start >= 0, name);
  vm.runInContext(source.slice(start, source.indexOf('\n  }', start) + 4), context);
}
function fixture() {
  const dom = new JSDOM('<input value="草稿不要改变"><button>复制</button>', { pretendToBeVisual: true });
  const { window } = dom;
  const context = vm.createContext({ window, document: window.document, navigator: window.navigator, Error, String });
  for (const fn of ['copyAiTextFallback', 'copyAiSuggestion']) load(context, fn);
  return { dom, window, context, button: window.document.querySelector('button') };
}
test('copy takes synchronous fast path and keeps draft focus and selection', async () => {
  const f = fixture();
  try {
    let copied = '', asyncCalls = 0;
    Object.defineProperty(f.window.navigator, 'clipboard', { value: { writeText: () => { asyncCalls++; return new Promise(() => {}); } } });
    f.window.document.execCommand = name => {
      assert.equal(name, 'copy');
      copied = f.window.document.querySelector('textarea').value;
      return true;
    };
    const editor = f.window.document.querySelector('input');
    editor.focus(); editor.setSelectionRange(1, 3, 'backward');
    await Promise.race([f.context.copyAiSuggestion('Texto para pegar', f.button), new Promise((_, reject) => setTimeout(() => reject(Error('clipboard stalled')), 150))]);
    assert.equal(copied, 'Texto para pegar'); assert.equal(asyncCalls, 0);
    assert.equal(f.window.document.activeElement, editor);
    assert.equal(editor.value, '草稿不要改变'); assert.equal(editor.selectionStart, 1); assert.equal(editor.selectionEnd, 3);
    assert.equal(editor.selectionDirection, 'backward');
    assert.equal(f.window.document.querySelector('textarea'), null);
    assert.equal(f.button.textContent, '已复制');
  } finally { f.dom.window.close(); }
});
test('copy preserves a shadow-root contenteditable caret', () => {
  const f = fixture();
  try {
    const host = f.window.document.createElement('div'); f.window.document.body.append(host);
    const shadow = host.attachShadow({ mode: 'open' }); shadow.innerHTML = '<input value="中文内容">';
    const editor = shadow.querySelector('input'); editor.focus(); editor.setSelectionRange(2, 3);
    f.window.document.execCommand = () => { f.window.document.querySelector('textarea').focus(); return true; };
    assert.equal(f.context.copyAiTextFallback('copy'), true);
    assert.equal(shadow.activeElement, editor); assert.equal(editor.selectionStart, 2); assert.equal(editor.selectionEnd, 3);
  } finally { f.dom.window.close(); }
});
test('async clipboard remains a fallback when native copy is unavailable', async () => {
  const f = fixture();
  try {
    const values = [];
    f.window.document.execCommand = () => false;
    Object.defineProperty(f.window.navigator, 'clipboard', { value: { writeText: async text => values.push(text) } });
    await f.context.copyAiSuggestion('こんにちは', f.button);
    assert.deepEqual(values, ['こんにちは']); assert.equal(f.button.textContent, '已复制');
  } finally { f.dom.window.close(); }
});
test('failed native copy restores focus even when execCommand throws', async () => {
  const f = fixture();
  try {
    const editor = f.window.document.querySelector('input'); editor.focus(); editor.setSelectionRange(1, 2);
    f.window.document.execCommand = () => { throw Error('copy not available'); };
    Object.defineProperty(f.window.navigator, 'clipboard', { value: { writeText: async () => {} } });
    await f.context.copyAiSuggestion('hello', f.button);
    assert.equal(f.window.document.activeElement, editor); assert.equal(editor.selectionStart, 1);
    assert.equal(f.window.document.querySelector('textarea'), null); assert.equal(f.button.textContent, '已复制');
  } finally { f.dom.window.close(); }
});
function composerFixture() {
  const dom = new JSDOM('<div id="main"><footer><div contenteditable="true">initial</div></footer></div>', { runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  window.eval(fs.readFileSync(path.join(root, 'input-method-guard.js'), 'utf8'));
  window.ShardXInputMethodGuard.watchRoot(window.document);
  const composer = window.document.querySelector('[contenteditable]'), timers = new Map(); let id = 0, reads = 0;
  const states = new Map(), calls = [];
  const context = vm.createContext({ window, document: window.document,
    setTimeout: (fn, delay) => { timers.set(++id, { fn, delay }); return id; }, clearTimeout: id => timers.delete(id),
    composerInputStates: states, sendingComposers: new Set(),
    findComposer: () => composer, composerText: () => { reads++; return composer.textContent; },
    inputTranslationSettings: () => ({ inputTranslationMode: 'auto' }),
    createComposerInputPanel: (_composer, state) => { state.tools = {}; state.panel = composer.parentElement; },
    removeComposerInputControls() {}, clearComposerTranslation() {},
    setComposerTranslationLayout: () => calls.push('layout'), translateComposerInput: () => calls.push('translate'),
  });
  for (const fn of ['markComposerPasteInput', 'composerInputWasPasted', 'scanComposerInputControls']) load(context, fn);
  context.scanComposerInputControls(); reads = 0; calls.length = 0;
  return { dom, window, composer, context, states, timers, calls, reads: () => reads,
    flush: () => { const todo = [...timers]; timers.clear(); for (const [, timer] of todo) timer.fn(); } };
}
test('paste plus input events coalesce to one deferred draft read without intercepting native paste', () => {
  const f = composerFixture();
  try {
    const paste = new f.window.Event('paste', { bubbles: true, cancelable: true });
    f.composer.dispatchEvent(paste); f.composer.textContent = 'pasted text';
    f.composer.dispatchEvent(new f.window.InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }));
    f.composer.dispatchEvent(new f.window.InputEvent('input', { bubbles: true, inputType: 'insertText' }));
    assert.equal(paste.defaultPrevented, false); assert.equal(f.reads(), 0, 'no synchronous DOM scan in native paste dispatch');
    f.flush(); assert.equal(f.reads(), 1); assert.equal(f.states.get(f.composer).tools.hidden, false);
    assert.deepEqual(f.calls, ['layout']);
  } finally { f.dom.window.close(); }
});
test('IME updates do not read/rewrite drafts or translate until composition commits', () => {
  const f = composerFixture();
  try {
    f.composer.dispatchEvent(new f.window.CompositionEvent('compositionstart', { bubbles: true }));
    f.composer.dispatchEvent(new f.window.InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', isComposing: true }));
    f.flush(); assert.equal(f.reads(), 0); assert.deepEqual(f.calls, []);
    f.composer.textContent = '完整中文';
    f.composer.dispatchEvent(new f.window.CompositionEvent('compositionend', { bubbles: true }));
    f.flush(); assert.equal(f.reads(), 1);
    f.flush(); assert.ok(f.calls.includes('translate'));
  } finally { f.dom.window.close(); }
});

test('IME candidate Enter is blocked even when the draft already matches its target language', () => {
  const f = composerFixture();
  try {
    let nativeEnters = 0;
    f.context.ShardXInputMethodGuard = f.window.ShardXInputMethodGuard;
    f.context.shouldTranslateDraft = () => false;
    f.context.allowNextSendClick = new Set();
    load(f.context, 'installComposerSendGuards');
    f.context.installComposerSendGuards();
    f.composer.textContent = 'Hola';
    f.window.document.addEventListener('keydown', () => nativeEnters++);
    f.composer.dispatchEvent(new f.window.CompositionEvent('compositionstart', { bubbles: true }));
    const enter = new f.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    f.composer.dispatchEvent(enter);
    assert.equal(nativeEnters, 0, 'language screening must never bypass IME protection');
    assert.equal(enter.defaultPrevented, false, 'candidate commit keeps its native default');
    f.composer.dispatchEvent(new f.window.CompositionEvent('compositionend', { bubbles: true }));
    f.composer.dispatchEvent(new f.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    assert.equal(nativeEnters, 1, 'a deliberate post-commit Enter remains available');
  } finally { f.dom.window.close(); }
});
