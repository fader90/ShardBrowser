// Deterministic work counter, not a mocked implementation or wall-clock score.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import { productionSource } from './helpers/chat-scroll-source.mjs';
const [source, mode]=process.argv.slice(2);
assert(source && ['baseline','modified'].includes(mode),'source path and baseline|modified required');
const code=await productionSource(source);
const dom=new JSDOM('<div id="message"><span class="selectable-text">Hello <b>world</b><span class="quoted-message">quote</span><button>translate</button></span></div>');
let clones=0;const original=dom.window.Node.prototype.cloneNode;
dom.window.Node.prototype.cloneNode=function(...args){clones++;return original.apply(this,args)};
const context=vm.createContext({});
vm.runInContext(`${code.functions.get('messageTextElement')}\n${code.functions.get('messageText')}\nglobalThis.extract=messageText;`,context);
const node=dom.window.document.querySelector('#message');
for(let i=0;i<1000;i++)assert.equal(context.extract(node),'Hello world');
node.querySelector('b').textContent='recycled';assert.equal(context.extract(node),'Hello recycled');
assert.equal(clones,mode==='baseline'?1001:0);
console.log(JSON.stringify({input:'1000 text reads + 1 recycled-node read',textPreserved:true,cloneCount:clones,result:'PASS'}));dom.window.close();
