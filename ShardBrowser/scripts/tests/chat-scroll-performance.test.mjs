import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { productionSource, schedulerScript } from './helpers/chat-scroll-source.mjs';
const code = await productionSource();
function fixture(hidden = false) {
  let now=0,seq=0;const jobs=new Map(),calls=[];
  const record=scope=>calls.push({scope,time:now});
  const context=vm.createContext({ Date:{now:()=>now},document:{hidden},runtimeState:{invalidated:false},
    setTimeout:(f,ms=0)=>{jobs.set(++seq,{f,at:now+ms});return seq},clearTimeout:id=>jobs.delete(id),record,
    scanMessages:()=>record('all'),scanContactList:()=>record('contacts'),scanComposerInputControls:()=>record('composer'),scanVoiceMessages:()=>record('voice') });
  context.window=context;vm.runInContext(schedulerScript(code),context);
  const advance=to=>{let guard=0;while(true){const entry=[...jobs].filter(([,v])=>v.at<=to).sort((a,b)=>a[1].at-b[1].at)[0];if(!entry)break;assert(++guard<10000,'timer loop');now=entry[1].at;jobs.delete(entry[0]);entry[1].f();}now=to;};
  return {context,calls,advance,jobs};
}
test('scroll mutations wait for settle instead of scanning each 80ms',()=>{
 const f=fixture();for(let t=0;t<1000;t+=40){f.advance(t);f.context.scroll();f.context.scheduleScan(80)}
 f.advance(1119);assert.equal(f.calls.length,0);f.advance(1200);assert.equal(f.calls.length,1);assert.equal(f.calls[0].scope,'all');
});
test('continuous scrolling cannot starve new-message processing',()=>{
 const f=fixture();for(let t=0;t<5000;t+=40){f.advance(t);f.context.scroll();f.context.scheduleScan(80)}f.advance(5300);
 assert(f.calls.length>=4&&f.calls.length<=5,`bounded scans: ${f.calls.length}`);
 assert(f.calls[0].time<=1200);
});
test('composer work bypasses queued nonurgent scroll work',()=>{
 const f=fixture();f.context.scroll();f.context.scheduleScan(800,'all');f.context.scheduleScan(20,'composer');f.advance(20);
 assert.deepEqual(f.calls,[{scope:'composer',time:20}]);f.advance(900);assert.equal(f.calls[1].scope,'all');
});
test('14 hidden accounts retain bounded message processing without visual scans',()=>{
 let scans=0;for(let i=0;i<14;i++){const f=fixture(true);for(let t=0;t<10000;t+=40){f.advance(t);f.context.scheduleScan(80);f.context.scheduleScan(80,'contacts');f.context.scheduleScan(80,'voice')}f.advance(10000);scans+=f.calls.filter(c=>c.scope==='all').length;assert(!f.calls.some(c=>c.scope==='contacts'||c.scope==='voice'));}
 assert(scans<=42,`14 hidden instances ran ${scans} message scans (limit 42 in 10s)`);
});
test('foreground return drains retained visual scopes promptly',()=>{
 const f=fixture(true);f.context.scheduleScan(80,'contacts');f.context.scheduleScan(80,'voice');f.advance(1200);assert.equal(f.calls.length,0);
 f.context.document.hidden=false;f.context.visibility();f.advance(1200);assert.deepEqual(new Set(f.calls.map(c=>c.scope)),new Set(['contacts','voice']));
});
test('invalidation cancels pending work',()=>{const f=fixture();f.context.scheduleScan();f.context.runtimeState.invalidated=true;f.advance(2000);assert.equal(f.calls.length,0);assert.equal(f.jobs.size,0)});
test('scroller lookup caches the live pane, invalidates detached nodes and avoids descendant walks',()=>{
 const dom=new JSDOM('<div id="main"><section style="overflow-y:auto"><div data-testid="msg-container">hello</div></section></div>');
 const main=dom.window.document.querySelector('#main');let walks=0;const original=main.querySelectorAll.bind(main);main.querySelectorAll=(s)=>{if(s==='*')walks++;return original(s)};
 const context=vm.createContext({document:dom.window.document,getComputedStyle:dom.window.getComputedStyle,Date});
 vm.runInContext(`let messageScrollerCache=null;${code.functions.get('conversationMessageScroller')}globalThis.find=conversationMessageScroller;`,context);
 const first=main.firstElementChild;for(let i=0;i<100;i++)assert.equal(context.find(),first);assert.equal(walks,0);
 first.remove();const replacement=dom.window.document.createElement('section');replacement.style.overflowY='scroll';replacement.innerHTML='<div data-testid="msg-container">new</div>';main.append(replacement);assert.equal(context.find(),replacement);
 replacement.style.overflowY='visible';assert.equal(context.find(),null);dom.window.close();
});
test('Win32 periodic maintenance leaves UI timer and stable refresh is bounded to 2Hz',async()=>{
 const base=process.env.CHAT_SCROLL_NATIVE_ROOT ? new URL('file://'+process.env.CHAT_SCROLL_NATIVE_ROOT.replace(/\/$/,'')+'/') : new URL('../../src-tauri/src/native_host/',import.meta.url);
 const win=await readFile(new URL('windows.rs',base),'utf8');const model=await readFile(new URL('windows_model.rs',base),'utf8');
 const timer=win.slice(win.indexOf('if message == WM_TIMER'),win.indexOf('if message == WM_NCDESTROY'));
 assert(!timer.includes('refresh(&mut host)'), 'periodic cross-process geometry must not run on UI thread');
 assert.match(win,/maintenance_due/);assert.match(model,/from_millis\(500\)/);
});
test('complete content script boots with manifest helpers and handles a real mutation/scroll burst',async()=>{
 const errors=[];
 const dom=new JSDOM('<title>WhatsApp</title><div id="main"><header></header><div data-testid="conversation-panel-messages" style="overflow-y:auto"><div data-testid="msg-container"><span class="selectable-text">Hello</span></div></div><footer><div contenteditable="true" role="textbox"></div></footer></div>',{url:'https://web.whatsapp.com/',runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window, observers=[];
 const NativeObserver=w.MutationObserver;
 w.MutationObserver=class extends NativeObserver { constructor(callback){super(callback);observers.push(this)} };
 w.addEventListener('error',e=>{errors.push(e.error?.message||e.message);e.preventDefault()});
 w.ResizeObserver=class{observe(){}unobserve(){}disconnect(){}};
 w.matchMedia=()=>({matches:false,addEventListener(){},removeEventListener(){}});
 w.chrome={runtime:{id:'fixture',onMessage:{addListener(){}},sendMessage:(value,cb)=>{const r={ok:true,version:code.source.match(/ASSISTANT_VERSION = "([^"]+)"/)[1],scriptVersion:code.source.match(/ASSISTANT_VERSION = "([^"]+)"/)[1],data:{}};cb?.(r);return Promise.resolve(r)},getURL:p=>p},storage:{onChanged:{addListener(){}},local:{get:async()=>({}),set:async()=>{}}}};
 w.fetch=async()=>({ok:false,status:503,json:async()=>({})});w.setInterval=()=>1;
 try {
  const base=new URL('../../src-tauri/browser-extension/shardx-web-assistant/',import.meta.url);
  const manifest=JSON.parse(await readFile(new URL('manifest.json',base),'utf8'));
  for(const name of manifest.content_scripts.filter(script=>script.world!=='MAIN').flatMap(script=>script.js||[])){
   if(name==='deployment-settings.js'){w.NIUNIU_DEPLOYMENT={aiUrl:'https://fixture.invalid',syncUrl:'https://fixture.invalid',token:''};continue}
   w.eval(name==='content.js'?code.source:await readFile(new URL(name,base),'utf8'));
  }
  assert(w.document.querySelector('#shardx-web-assistant'));
  const scroller=w.document.querySelector('[data-testid="conversation-panel-messages"]');
  for(let i=0;i<12;i++){scroller.dispatchEvent(new w.Event('scroll'));scroller.querySelector('span').textContent=`message ${i}`;await new Promise(r=>setTimeout(r,10))}
  await new Promise(r=>setTimeout(r,600));assert.deepEqual(errors,[]);assert.equal(w.document.querySelector("#shardx-web-assistant").dataset.runtime,"已连接");
 } finally {for(const observer of observers)observer.disconnect();await new Promise(r=>setImmediate(r));w.close()}
});
test('hidden scan preserves translation/AI and statistics while skipping visual decoration',()=>{
 const calls=[],node={};
 const context={conversationPositionController:null,document:{hidden:true,querySelector:()=>({})},runtimeState:{invalidated:false},readJson:()=>{},messageText:()=> 'incoming text',
 currentConversation:()=>({key:'chat:fixture'}),updateAutoTranslationConversation:()=>true,findMessageNodes:()=>[node],
 lastConversationKey:'',lastPaintedConversationKey:'',autoTranslationConversationGeneration:1,autoTranslatedNodes:new WeakMap(),autoTranslationQueued:new WeakSet(),autoTranslationRetries:new WeakMap(),autoTranslationQueue:[],
 translationEnabled:key=>key==='autoIncoming',isOutgoingMessage:()=>false,shouldTranslateIncoming:()=>true,messageTranslationKey:()=> 'fixture-message',Date};
 for(const name of ['renderTranslationFloatingClock','renderQuickScrollControls','normalizeTranslationDisplays','scanComposerInputControls','restoreCachedTranslations','addMessageAction','scanAutoAi','scanVoiceMessages','updateArchivedHistoryView','updateCurrentContactStats','scheduleContactScan','processAutoTranslationQueue'])context[name]=()=>calls.push(name);
 vm.runInNewContext(`${code.functions.get('scanMessages')} scanMessages();`,context);
 assert(calls.includes('scanAutoAi'));assert(calls.includes('updateCurrentContactStats'));assert(calls.includes('processAutoTranslationQueue'));
 assert.equal(context.autoTranslationQueue.length,1,'incoming translation work remains queued');
 for(const name of ['renderTranslationFloatingClock','renderQuickScrollControls','normalizeTranslationDisplays','scanVoiceMessages','addMessageAction','updateArchivedHistoryView'])assert(!calls.includes(name),name);
});
test('scrolling scan defers cached/AI translation DOM writes until settled but retains statistics',()=>{
 const calls=[],node={};
 const context={conversationPositionController:null,panel:{classList:{contains:()=>true}},document:{hidden:false,querySelector:()=>({})},runtimeState:{invalidated:false},readJson:()=>{},messageText:()=> 'incoming text',
 currentConversation:()=>({key:'chat:fixture'}),updateAutoTranslationConversation:()=>true,findMessageNodes:()=>[node],
 lastConversationKey:'',lastPaintedConversationKey:'',autoTranslationConversationGeneration:1,autoTranslatedNodes:new WeakMap(),autoTranslationQueued:new WeakSet(),autoTranslationRetries:new WeakMap(),autoTranslationQueue:[],
 translationEnabled:()=>true,isOutgoingMessage:()=>false,shouldTranslateIncoming:()=>true,messageTranslationKey:()=> 'fixture-message',Date};
 for(const name of ['renderTranslationFloatingClock','renderQuickScrollControls','normalizeTranslationDisplays','scanComposerInputControls','restoreCachedTranslations','addMessageAction','scanAutoAi','scanVoiceMessages','updateArchivedHistoryView','updateCurrentContactStats','scheduleContactScan','processAutoTranslationQueue'])context[name]=()=>calls.push(name);
 vm.runInNewContext(`${code.functions.get('scanMessages')} scanMessages({allowVisual:false});`,context);
 assert(calls.includes('updateCurrentContactStats'));
 for(const name of ['restoreCachedTranslations','scanAutoAi','processAutoTranslationQueue','addMessageAction'])assert(!calls.includes(name),name);
 assert.equal(context.autoTranslationQueue.length,0);
 calls.length=0;
 vm.runInNewContext('scanMessages();',context);
 for(const name of ['restoreCachedTranslations','scanAutoAi','processAutoTranslationQueue'])assert(calls.includes(name),name);
 assert.equal(context.autoTranslationQueue.length,1);
});
