const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../content.js'), 'utf8');

function scrollContext(scrollTop) {
  let anchorTop = 150;
  const anchor = {
    isConnected: true,
    getBoundingClientRect: () => ({ top: anchorTop, bottom: anchorTop + 80 }),
  };
  const main = {
    contains: node => node === scroller,
    querySelectorAll: () => [anchor],
  };
  const scroller = {
    parentElement: main,
    isConnected: true,
    scrollHeight: 1000,
    clientHeight: 400,
    scrollTop,
    getBoundingClientRect: () => ({ top: 100, bottom: 500 }),
  };
  const message = { parentElement: scroller };
  const frames = [];
  const context = vm.createContext({
    document: { querySelector: selector => selector === '#main' ? main : null },
    getComputedStyle: () => ({ overflowY: 'auto' }),
    window: { requestAnimationFrame: callback => { frames.push(callback); return frames.length; }, setTimeout },
    translationScrollRestoreSnapshot: null,
    translationScrollRestoreFrame: 0,
  });
  const captureStart = source.indexOf('  function captureTranslationScrollSnapshot(');
  const mountStart = source.indexOf('\n  function mountMessageTranslation(', captureStart);
  assert.ok(captureStart >= 0 && mountStart > captureStart);
  vm.runInContext(source.slice(captureStart, mountStart), context);
  return { context, scroller, anchor, message, frames, setAnchorTop: value => { anchorTop = value; } };
}

test('translation layout restoration keeps the current view anchored instead of pinning to latest', () => {
  const fixture = scrollContext(580);
  const snapshot = fixture.context.captureTranslationScrollSnapshot(fixture.message);
  assert.equal(snapshot.anchor, fixture.anchor);
  fixture.scroller.scrollHeight = 1200;
  fixture.setAnchorTop(215);
  fixture.context.restoreTranslationScrollSnapshot(snapshot);
  assert.equal(fixture.scroller.scrollTop, 645);
});

test('translation layout restoration preserves the first visible message while reading history', () => {
  const fixture = scrollContext(300);
  const snapshot = fixture.context.captureTranslationScrollSnapshot(fixture.message);
  assert.equal(snapshot.scrollTop, 300);
  fixture.setAnchorTop(215);
  fixture.context.restoreTranslationScrollSnapshot(snapshot);
  assert.equal(fixture.scroller.scrollTop, 365);
});

test('scheduled translation layout restoration uses the captured visible-message anchor', () => {
  const fixture = scrollContext(300);
  const snapshot = fixture.context.captureTranslationScrollSnapshot(fixture.message);
  fixture.context.scheduleTranslationScrollRestore(fixture.message, snapshot);
  fixture.setAnchorTop(215);
  assert.equal(fixture.frames.length, 1);
  fixture.frames.shift()();
  assert.equal(fixture.scroller.scrollTop, 365);
});

test('ordinary translations follow their parent message width without minimum expansion', () => {
  const styles = source.match(/\.shardx-translation\.shardx-message-inline \{([^}]+)\}/)?.[1] || '';
  assert.match(styles, /display:\s*block/);
  assert.match(styles, /flex:\s*0\s+0\s+100%/);
  assert.match(styles, /width:\s*100%/);
  assert.match(styles, /min-width:\s*0/);
  assert.match(styles, /max-width:\s*100%/);
  assert.match(styles, /box-sizing:\s*border-box/);
  assert.match(styles, /margin:\s*6px 0 0/);
  assert.match(source, /\.shardx-message-inline \.shardx-translation-body\s*\{[^}]*border-inline-start:\s*3px solid currentColor/);
  assert.match(source, /\.shardx-message-inline \.message-language::before,[\s\S]*?border-top:\s*2px solid currentColor/);
  assert.doesNotMatch(styles, /display:\s*inline-flex/);
});

test('voice translation results match their message frame without forced minimum width', () => {
  const styles = [...source.matchAll(/\.shardx-voice-result\s*\{([^}]+)\}/g)].map(match => match[1]).join('\n');
  assert.match(styles, /width:\s*100%/);
  assert.match(styles, /max-width:\s*100%/);
  assert.match(styles, /min-width:\s*0/);
  assert.match(styles, /box-sizing:\s*border-box/);
  assert.match(source, /\.shardx-voice-result-outgoing\s*\{\s*align-self:\s*flex-end[^}]*margin-inline-start:\s*auto/);
  assert.match(source, /\.shardx-voice-result-incoming\s*\{\s*align-self:\s*flex-start[^}]*margin-inline-end:\s*auto/);
  assert.match(source, /\.shardx-voice-action\s*\{[^}]*min-height:\s*24px[^}]*padding:\s*3px 8px/);
  assert.match(source, /\.shardx-voice-message\s*\{[^}]*width:\s*50%[^}]*max-width:\s*50%/);
  assert.match(source, /\.shardx-voice-message-outgoing\s*\{[^}]*margin-inline-start:\s*auto/);
  assert.match(source, /\.shardx-voice-message-incoming\s*\{[^}]*margin-inline-end:\s*auto/);
  assert.match(source, /root\.classList\.add\("shardx-voice-message"\)/);
  assert.match(source, /button\.textContent = "语音译"/);
  assert.match(source, /\.shardx-ai-result-tools\s*\{[^}]*flex-wrap:\s*wrap[^}]*max-width:\s*100%/);
});

test('AI text result frames remain within the parent message width', () => {
  const styles = source.match(/\.shardx-ai-result\s*\{([^}]+)\}/)?.[1] || '';
  assert.match(styles, /width:\s*100%/);
  assert.match(styles, /min-width:\s*0/);
  assert.match(styles, /max-width:\s*100%/);
  assert.match(styles, /box-sizing:\s*border-box/);
});

test('composer focus and click do not force the conversation to the latest message', () => {
  assert.doesNotMatch(source, /pinLatestMessagesFromComposer/);
  assert.doesNotMatch(source, /document\.addEventListener\("focusin",\s*pinLatestMessagesFromComposer/);
  assert.doesNotMatch(source, /document\.addEventListener\("click",\s*pinLatestMessagesFromComposer/);
});

test('AI translation result insertion preserves the captured viewport snapshot', () => {
  const renderStart = source.indexOf('  function renderAiMessageResult(');
  const renderEnd = source.indexOf('\n  async function translateAiMessage(', renderStart);
  const translateEnd = source.indexOf('\n  let autoAiRunning', renderEnd);
  const renderSource = source.slice(renderStart, renderEnd);
  const translateSource = source.slice(renderEnd, translateEnd);
  assert.match(renderSource, /const scrollSnapshot = options\.scrollSnapshot \|\| captureTranslationScrollSnapshot\(node\)/);
  assert.match(renderSource, /node\.appendChild\(result\);\s*scheduleTranslationScrollRestore\(node, scrollSnapshot\)/);
  assert.match(translateSource, /const scrollSnapshot = captureTranslationScrollSnapshot\(node\)/);
  assert.match(translateSource, /persist: false, scrollSnapshot/);
});
