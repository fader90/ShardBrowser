import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import { productionSource } from './helpers/chat-scroll-source.mjs';
const code=await productionSource();
function load(names,context){return vm.runInNewContext(names.map(name=>{assert(code.functions.has(name),`production function ${name}`);return code.functions.get(name)}).join('\n')+'\n({'+names.join(',')+'})',context)}
test('12000 native mutations enqueue once per scope; hover classes enqueue no scans',()=>{
 const dom=new JSDOM('<div id="main"><p id="message"></p><footer><b id="editor"></b></footer></div><aside id="pane-side"><i></i></aside>');
 const calls=[];const ctx={Element:dom.window.Element,scheduleScan:(delay,scope='all')=>calls.push(scope),scheduleContactScan:()=>calls.push('contacts')};
 const f=load(['isAssistantNode','isAssistantMutation','observedMutationScope','handleObservedMutations'],ctx);
 const change=target=>({type:'characterData',target,addedNodes:[],removedNodes:[]});
 const targets=['#message','#editor','#pane-side i'].map(s=>dom.window.document.querySelector(s));
 const records=Array.from({length:12000},(_,i)=>change(targets[i%3]));
 f.handleObservedMutations(records);assert.deepEqual(calls.sort(),['all','composer','contacts']);calls.length=0;
 f.handleObservedMutations(records.map(r=>({...r,type:'attributes',attributeName:'class'})));assert.equal(calls.length,0);targets[0].dataset.testid='msg-container';f.handleObservedMutations([{...change(targets[0]),type:'attributes',attributeName:'class'}]);assert.deepEqual(calls,['all']);dom.window.close();
});
test('message extraction preserves exclusions, emoji and recycled text without cloning DOM',()=>{
 const dom=new JSDOM('<div id="message"><span class="selectable-text">Hola <b>👋</b><span aria-hidden="true">hidden</span><span class="quoted-message">quote</span><button>译</button><span> mundo</span><span class="shardx-translation">translation</span></span></div>');
 let clones=0;const old=dom.window.Node.prototype.cloneNode;dom.window.Node.prototype.cloneNode=function(...args){clones++;return old.apply(this,args)};
 const f=load(['messageTextElement','messageText'],{});const node=dom.window.document.querySelector('#message');
 for(let i=0;i<1000;i++)assert.equal(f.messageText(node),'Hola 👋 mundo');
 node.querySelector('b').textContent='changed';assert.equal(f.messageText(node),'Hola changed mundo');assert.equal(clones,0);dom.window.close();
});
test('conversation snapshot is reused within a scan and never reused after the scan',()=>{
 let reads=0;const f=load(['currentConversation'],{readCurrentConversation:()=>({key:'chat:'+ ++reads})});
 assert.equal(f.currentConversation().key,'chat:1');f.currentConversation.scanCache={key:'chat:snapshot'};
 for(let i=0;i<1000;i++)assert.equal(f.currentConversation().key,'chat:snapshot');assert.equal(reads,1);
 f.currentConversation.scanCache=null;assert.equal(f.currentConversation().key,'chat:2');
});
test('visual work waits until scrolling settles, message deadlines remain bounded',()=>{
 let time=0,seq=0;const jobs=new Map(),runs=[];
 const f=load(['createChatWorkScheduler'],{});const s=f.createChatWorkScheduler({now:()=>time,setTimer:(f,ms)=>{jobs.set(++seq,{f,time:time+ms});return seq},clearTimer:id=>jobs.delete(id),isHidden:()=>false,isInvalidated:()=>false,run:scopes=>runs.push({scopes:[...scopes],time})});
 function advance(to){for(;;){const e=[...jobs].sort((a,b)=>a[1].time-b[1].time)[0];if(!e||e[1].time>to)break;time=e[1].time;jobs.delete(e[0]);e[1].f()}time=to}
 s.schedule(0,'contacts');s.schedule(0,'all');s.schedule(0,'settled');
 for(let t=0;t<2000;t+=40){s.scrolling();advance(t)}
 assert(s.isScrolling());assert(runs.some(r=>r.scopes.includes('all')&&r.time<=1200));assert(!runs.some(r=>r.scopes.includes('contacts')||r.scopes.includes('settled')));
 advance(2160);assert(!s.isScrolling());assert(runs.some(r=>r.scopes.includes('contacts')));assert(runs.some(r=>r.scopes.includes('settled')));
});
