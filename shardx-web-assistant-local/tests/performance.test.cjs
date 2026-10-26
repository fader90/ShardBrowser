const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {JSDOM}=require('jsdom');
const source=fs.readFileSync(path.join(__dirname,'../content.js'),'utf8');
function fn(name){const start=source.indexOf(`  function ${name}(`);assert.ok(start>=0,name);return source.slice(start,source.indexOf('\n  }',start)+4);}
function storageFixture(){
  const values=new Map();let reads=0;
  const c=vm.createContext({localStorage:{getItem:k=>{reads++;return values.get(k)||null;},setItem:(k,v)=>values.set(k,v)},STORAGE:{translationConfig:'config'},remoteSyncInitialized:false});
  vm.runInContext(fn('readJson')+'\n'+fn('writeJson'),c);
  return {c,values,reads:()=>reads};
}
test('scan storage cache decodes once and writes invalidate the same scan; later scans see external edits',()=>{
  const {c,values,reads}=storageFixture();values.set('history','{"value":1}');
  c.readJson.scanCache=new Map();
  for(let i=0;i<120;i++)assert.equal(c.readJson('history',{}).value,1);
  assert.equal(reads(),1);
  c.writeJson('history',{value:2});assert.equal(c.readJson('history',{}).value,2);
  c.readJson.scanCache=null;values.set('history','{"value":3}');assert.equal(c.readJson('history',{}).value,3);
});
test('missing storage preserves each caller fallback and JSON null stays null',()=>{
  const {c,values}=storageFixture();c.readJson.scanCache=new Map();
  assert.equal(c.readJson('missing','a'),'a');assert.equal(c.readJson('missing','b'),'b');
  values.set('null','null');assert.equal(c.readJson('null','fallback'),null);assert.equal(c.readJson('null','other'),null);
});
test('message text cache releases between scans so edits and reused nodes are read again',()=>{
  const dom=new JSDOM('<div id="message"><span data-testid="selectable-text">SAMPLE <button>UI</button> original</span></div>');
  try{
    const c=vm.createContext({});vm.runInContext(fn('messageTextElement')+'\n'+fn('messageText'),c);
    const node=dom.window.document.querySelector('#message');c.messageText.scanCache=new WeakMap();
    assert.equal(c.messageText(node),'SAMPLE original');
    node.querySelector('span').textContent='SAMPLE edited';assert.equal(c.messageText(node),'SAMPLE original');
    c.messageText.scanCache=null;assert.equal(c.messageText(node),'SAMPLE edited');
  }finally{dom.window.close();}
});
test('message text extraction ignores quoted messages and translates only the sender body',()=>{
  const dom=new JSDOM('<div id="message"><div data-testid="quoted-message"><span data-testid="selectable-text">Hola, esta es la prueba de función de traducción</span></div><span data-testid="selectable-text">Problemas de traducción de referencias de prueba</span></div>');
  try{
    const c=vm.createContext({});vm.runInContext(fn('messageTextElement')+'\n'+fn('messageText'),c);
    const node=dom.window.document.querySelector('#message');
    assert.equal(c.messageText(node),'Problemas de traducción de referencias de prueba');
    assert.equal(c.messageTextElement(node).textContent,'Problemas de traducción de referencias de prueba');
  }finally{dom.window.close();}
});
test('failed scan releases both transient caches',()=>{
  const c=vm.createContext({runtimeState:{invalidated:false},document:{querySelector:()=>({})},readJson(){},messageText(){},renderTranslationFloatingClock(){},renderQuickScrollControls(){},normalizeTranslationDisplays(){throw Error('SAMPLE failure');}});
  vm.runInContext(fn('scanMessages'),c);assert.throws(()=>c.scanMessages(),/SAMPLE failure/);
  assert.equal(c.readJson.scanCache,null);assert.equal(c.messageText.scanCache,null);
});
test('scope scheduler merges contacts and composer; full work supersedes scopes; invalidated runtime stops pending work',()=>{
  const callbacks=[],calls=[];const c=vm.createContext({runtimeState:{invalidated:false},document:{hidden:false},window:{setTimeout:(callback,delay)=>{callbacks.push({callback,delay});return callbacks.length;}},scanTimer:0,scanQueued:false,scanScopes:new Set(),scanMessages:()=>calls.push('all'),scanContactList:()=>calls.push('contacts'),scanComposerInputControls:()=>calls.push('composer')});
  vm.runInContext(fn('scheduleScan'),c);
  c.scheduleScan(80,'contacts');c.scheduleScan(80,'composer');assert.equal(callbacks.length,1);callbacks.shift().callback();assert.deepEqual(calls,['contacts','composer']);
  calls.length=0;c.scheduleScan(80,'contacts');c.scheduleScan();callbacks.shift().callback();assert.deepEqual(calls,['all']);
  calls.length=0;c.document.hidden=true;c.scheduleScan();assert.equal(callbacks[0].delay,1000);c.runtimeState.invalidated=true;callbacks.shift().callback();assert.deepEqual(calls,[]);
});
test('contact class and row-id churn scans once before paint; unrelated app attributes are ignored',()=>{
  const frames=[],calls=[];
  class SampleElement{constructor(area){this.area=area;}closest(selector){return selector.includes('#pane-side')&&this.area==='contacts'?{}:null;}}
  const c=vm.createContext({Element:SampleElement,requestAnimationFrame:fn=>{frames.push(fn);return frames.length;},contactScanFrame:0,runtimeState:{invalidated:false},scanContactList:()=>calls.push('contacts'),scheduleScan:(delay,scope)=>calls.push([delay,scope]),isAssistantMutation:()=>false});
  vm.runInContext(fn('scheduleContactScan')+'\n'+fn('handleObservedMutation'),c);
  const record={type:'attributes',target:new SampleElement('contacts')};
  c.handleObservedMutation(record);c.handleObservedMutation(record);assert.equal(frames.length,1);assert.deepEqual(calls,[]);
  frames.shift()();assert.deepEqual(calls,['contacts']);
  c.handleObservedMutation({type:'attributes',target:new SampleElement('main')});assert.deepEqual(calls,['contacts']);
  c.runtimeState.invalidated=true;c.handleObservedMutation(record);assert.equal(frames.length,0);
});
test('assistant filtering excludes owned text/UI and still observes native rows with injected layout classes',()=>{
  const dom=new JSDOM('<div class="shardx-contact-row-has-meta"><span id="native">SAMPLE</span><div data-shardx-contact-meta><span id="tag">SAMPLE tag</span></div><div data-shardx-contact-avatar-meta><span id="avatar-meta">SAMPLE stage</span></div></div><div class="shardx-translation"><span id="translation">SAMPLE translated</span></div>');
  try{
    const c=vm.createContext({Element:dom.window.Element});vm.runInContext(fn('isAssistantNode')+'\n'+fn('isAssistantMutation'),c);
    const d=dom.window.document;assert.equal(c.isAssistantNode(d.querySelector('#native')),false);assert.equal(c.isAssistantNode(d.querySelector('#tag')),true);
    assert.equal(c.isAssistantNode(d.querySelector('#avatar-meta')),true);
    assert.equal(c.isAssistantMutation({target:d.querySelector('#translation').firstChild,addedNodes:[],removedNodes:[]}),true);
    assert.equal(c.isAssistantMutation({target:d.querySelector('#native').firstChild,addedNodes:[],removedNodes:[]}),false);
  }finally{dom.window.close();}
});
