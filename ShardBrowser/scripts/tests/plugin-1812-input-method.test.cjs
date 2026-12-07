const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { JSDOM } = require('jsdom');
const root = process.env.VERIFY_EXTENSION_ROOT || path.join(__dirname, '../../src-tauri/browser-extension/shardx-web-assistant');
const helperPath = path.join(root, 'input-method-guard.js');

function fixture(markup = '<section><input><button>Save</button></section>') {
  const dom = new JSDOM(markup, { runScripts: 'outside-only', pretendToBeVisual: true });
  dom.window.eval(fs.readFileSync(helperPath, 'utf8'));
  const guard = dom.window.ShardXInputMethodGuard;
  guard.watchRoot(dom.window.document);
  return { dom, window: dom.window, document: dom.window.document, guard,
    tick: () => new Promise(resolve => dom.window.setTimeout(resolve, 10)) };
}

test('1.8.12 input-method helper loads before the send guard in both source and bundled manifests', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  assert.equal(manifest.version, '1.8.13');
  const early = manifest.content_scripts.find(script => script.run_at === 'document_start' && script.world !== 'MAIN');
  assert.ok(early.js.indexOf('input-method-guard.js') >= 0);
  assert.ok(early.js.indexOf('input-method-guard.js') < early.js.indexOf('composer-send-guard.js'));
  const content = fs.readFileSync(path.join(root, 'content.js'), 'utf8');
  for (const hook of ['watchRoot(shadow)', 'watchRoot(ui)', 'deferRefresh(popover', 'deferRefresh(panel.querySelector', 'deferRefresh(root']) {
    assert.ok(content.includes(hook), `production content connects ${hook}`);
  }
});

test('composition state survives keyboard events without isComposing and ends after native commit', () => {
  const f = fixture();
  try {
    const input = f.document.querySelector('input');
    input.dispatchEvent(new f.window.CompositionEvent('compositionstart', { bubbles: true }));
    assert.equal(f.guard.isComposing({ target: input, isComposing: false }), true);
    input.dispatchEvent(new f.window.CompositionEvent('compositionend', { bubbles: true }));
    assert.equal(f.guard.isComposing({ target: input }), false);
    assert.equal(f.guard.isComposing({ target: input, keyCode: 229 }), true);
  } finally { f.dom.window.close(); }
});

test('same-account refresh retains input identity, draft and selection until focus leaves', async () => {
  const f = fixture();
  try {
    const container = f.document.querySelector('section'), input = container.querySelector('input');
    input.value = '中文草稿'; input.focus(); input.setSelectionRange(1, 3);
    let refreshes = 0;
    const refresh = () => { refreshes++; container.innerHTML = '<input value="refreshed">'; };
    assert.equal(f.guard.deferRefresh(container, 'account-A|customer-A', refresh), true);
    await f.tick();
    assert.equal(refreshes, 0); assert.equal(container.querySelector('input'), input);
    assert.equal(input.value, '中文草稿'); assert.equal(input.selectionStart, 1); assert.equal(input.selectionEnd, 3);
    input.blur(); await f.tick();
    assert.equal(refreshes, 1); assert.notEqual(container.querySelector('input'), input);
  } finally { f.dom.window.close(); }
});

test('composition-only refresh waits for compositionend and coalesces to the latest callback', async () => {
  const f = fixture();
  try {
    const container = f.document.querySelector('section'), input = container.querySelector('input');
    input.dispatchEvent(new f.window.CompositionEvent('compositionstart', { bubbles: true }));
    const calls = [];
    assert.equal(f.guard.deferRefresh(container, 'same', () => calls.push('stale')), true);
    assert.equal(f.guard.deferRefresh(container, 'same', () => calls.push('latest')), true);
    await f.tick(); assert.deepEqual(calls, []);
    input.dispatchEvent(new f.window.CompositionEvent('compositionend', { bubbles: true }));
    assert.deepEqual(calls, [], 'native final input runs before refresh');
    await f.tick(); assert.deepEqual(calls, ['latest']);
  } finally { f.dom.window.close(); }
});

test('account or customer switches invalidate deferred callbacks immediately', async () => {
  const f = fixture();
  try {
    const container = f.document.querySelector('section'), input = container.querySelector('input');
    input.focus(); let stale = 0;
    assert.equal(f.guard.deferRefresh(container, 'account-A|customer-A', () => stale++), true);
    assert.equal(f.guard.deferRefresh(container, 'account-B|customer-B', () => assert.fail('caller performs immediate rebinding')), false);
    input.blur(); await f.tick(); assert.equal(stale, 0);
  } finally { f.dom.window.close(); }
});

test('moving focus from an editor to Save keeps the click target alive', async () => {
  const f = fixture();
  try {
    const container = f.document.querySelector('section'), input = container.querySelector('input'), button = container.querySelector('button');
    let clicks = 0, refreshes = 0;
    button.addEventListener('click', () => clicks++);
    input.focus(); f.guard.deferRefresh(container, 'same', () => refreshes++);
    button.focus(); await f.tick(); button.click();
    assert.equal(clicks, 1); assert.equal(refreshes, 0); assert.equal(container.querySelector('button'), button);
    button.blur(); await f.tick(); assert.equal(refreshes, 1);
  } finally { f.dom.window.close(); }
});

test('disconnected panels discard queued refreshes', async () => {
  const f = fixture();
  try {
    const container = f.document.querySelector('section'), input = container.querySelector('input');
    input.focus(); let calls = 0; f.guard.deferRefresh(container, 'same', () => calls++);
    container.remove(); input.dispatchEvent(new f.window.CompositionEvent('compositionend', { bubbles: true }));
    f.document.dispatchEvent(new f.window.FocusEvent('focusout', { bubbles: true }));
    await f.tick(); assert.equal(calls, 0);
  } finally { f.dom.window.close(); }
});

test('shadow-root editors retain focus and refresh only after blur', async () => {
  const f = fixture('<div id="host"></div>');
  try {
    const shadow = f.document.querySelector('#host').attachShadow({ mode: 'open' });
    shadow.innerHTML = '<section><textarea></textarea></section>';
    f.guard.watchRoot(shadow);
    const container = shadow.querySelector('section'), input = shadow.querySelector('textarea');
    input.focus(); let calls = 0;
    assert.equal(f.guard.deferRefresh(container, 'same', () => calls++), true);
    await f.tick(); assert.equal(calls, 0);
    input.blur(); await f.tick(); assert.equal(calls, 1);
  } finally { f.dom.window.close(); }
});

test('send guard stops IME Enter without preventing native composition commit', () => {
  const f = fixture('<div id="main"><footer><div contenteditable="true" role="textbox">中文草稿</div></footer></div>');
  try {
    f.window.eval(fs.readFileSync(path.join(root, 'composer-send-guard.js'), 'utf8'));
    const input = f.document.querySelector('[contenteditable]');
    let nativeSends = 0;
    f.document.addEventListener('keydown', () => nativeSends++);
    input.dispatchEvent(new f.window.CompositionEvent('compositionstart', { bubbles: true }));
    const enter = new f.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    input.dispatchEvent(enter);
    assert.equal(nativeSends, 0); assert.equal(enter.defaultPrevented, false);
    input.dispatchEvent(new f.window.CompositionEvent('compositionend', { bubbles: true }));
    let delegated = 0;
    f.window.ShardXComposerSendGuard.connect(() => { delegated++; return true; });
    input.dispatchEvent(new f.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    assert.equal(delegated, 1);
  } finally { f.dom.window.close(); }
});
