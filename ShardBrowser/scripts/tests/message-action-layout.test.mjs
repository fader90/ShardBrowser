import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import { productionSource } from './helpers/chat-scroll-source.mjs';

const code = await productionSource();
export const hostCss = code.source.match(/hostStyle\.textContent = `([\s\S]*?)`;/)[1];
export const actionCode = ['messageTextElement', 'messageContentMount', 'mountMessageAction', 'addMessageAction']
  .filter(name => code.functions.has(name)).map(name => code.functions.get(name)).join('\n');
export const dependencies = `
const aiConfig = { showMessageButtons: true, outgoingSelector: '[data-testid="msg-container"]', sourceLanguage: 'auto', targetLanguage: 'zh', outgoingTargetLanguage: 'es' };
const DEFAULT_AI_CONFIG = aiConfig, copy = { translateOne: '按方向翻译' };
const isOutgoingMessage = node => node.dataset.direction === 'outgoing';
const findOutgoingOriginal = () => '', messageText = () => 'fixture text';
const restoreAiMessageResult = () => {}, languageLabel = x => x;
const renderLocalOriginal = () => {};
const translateAiMessage = (node, button) => { node.dataset.clicked = String(Number(node.dataset.clicked || 0) + 1); };
`;
export const markup = `<div data-testid="msg-container"><div class="copyable-text" data-pre-plain-text="fixture">
<div class="native-body"><div data-testid="quoted-message"><span class="selectable-text">Quoted text</span></div>
<span class="selectable-text" id="actual-text">Hola</span><span data-testid="msg-meta">23:23</span>
<button class="native-menu" aria-label="Message menu">⌄</button></div>
<section class="shardx-translation">译文</section></div></div>`;

function fixture() {
  const dom = new JSDOM(markup);
  const { document } = dom.window;
  const context = vm.createContext({ document });
  vm.runInContext(dependencies + actionCode + '\nglobalThis.add = addMessageAction;globalThis.config = aiConfig;', context);
  return { dom, document, context, node: document.querySelector('[data-testid="msg-container"]') };
}

test('message action lives outside native text/menu and before translation, never inside a quote', () => {
  const f = fixture();
  try {
    f.context.add(f.node);
    const button = f.node.querySelector('.shardx-message-action');
    assert(button);
    const row = button.parentElement;
    assert(row.classList.contains('shardx-message-actions'), 'dedicated normal-flow action row');
    assert.equal(row.parentElement, f.node.querySelector('.native-body'));
    assert(row.compareDocumentPosition(f.node.querySelector('.shardx-translation')) & f.dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
    assert.equal(f.node.querySelector('[data-testid="quoted-message"] .shardx-message-action'), null);
    button.click();
    assert.equal(f.node.dataset.clicked, '1');
    assert.equal(button.type, 'button');
  } finally { f.dom.window.close(); }
});

test('a translation already mounted beside metadata stays after the controls', () => {
  const f = fixture();
  try {
    const body = f.node.querySelector('.native-body');
    const translation = f.node.querySelector('.shardx-translation');
    body.append(translation);
    f.context.add(f.node);
    assert.equal(f.node.querySelector('.shardx-message-actions').nextElementSibling, translation);
  } finally { f.dom.window.close(); }
});

test('rescans migrate existing buttons without duplication, layout reads or lost pending state', () => {
  const f = fixture();
  try {
    const button = f.document.createElement('button');
    button.className = 'shardx-message-action';
    button.textContent = '…'; button.disabled = true;
    let clicks = 0; button.addEventListener('click', () => clicks++);
    f.node.querySelector('#actual-text').after(button);
    f.node.dataset.shardxTranslatedAction = '1';
    f.node.getBoundingClientRect = () => assert.fail('layout read');
    for (let i = 0; i < 50; i++) f.context.add(f.node);
    assert.equal(f.node.querySelectorAll('.shardx-message-actions').length, 1);
    assert.equal(f.node.querySelectorAll('.shardx-message-action').length, 1);
    assert(button.parentElement.classList.contains('shardx-message-actions'));
    assert.equal(button.disabled, true);
    assert.equal(button.textContent, '…');
    button.disabled = false; button.click(); assert.equal(clicks, 1);
    button.parentElement.remove();
    f.context.add(f.node);
    assert.equal(f.node.querySelectorAll('.shardx-message-action').length, 1, 'recycled DOM does not retain a stale marker');
  } finally { f.dom.window.close(); }
});

test('disabling message buttons removes their layout row and leaves native controls unchanged', () => {
  const f = fixture();
  try {
    const native = f.node.querySelector('.native-body').outerHTML;
    f.context.add(f.node); f.context.config.showMessageButtons = false; f.context.add(f.node);
    assert.equal(f.node.querySelector('.shardx-message-actions'), null);
    assert.equal(f.node.querySelector('.shardx-message-action'), null);
    assert.equal(f.node.querySelector('.native-body').outerHTML, native);
    assert(f.node.querySelector('.shardx-translation'));
  } finally { f.dom.window.close(); }
});

test('button placement supports outgoing messages and fallback text containers', () => {
  const f = fixture();
  try {
    f.node.dataset.direction = 'outgoing';
    f.node.innerHTML = '<div data-pre-plain-text="fixture">No selectable span</div>';
    f.context.add(f.node);
    const button = f.node.querySelector('.shardx-message-action');
    assert(button.classList.contains('shardx-outgoing-action'));
    assert(button.parentElement.classList.contains('shardx-message-actions'));
    assert.equal(button.parentElement.parentElement, f.node.querySelector('[data-pre-plain-text]'));
  } finally { f.dom.window.close(); }
});
