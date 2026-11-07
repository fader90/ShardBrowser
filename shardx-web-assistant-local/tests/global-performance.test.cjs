const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {JSDOM}=require('jsdom');
const root=process.env.PERFORMANCE_SOURCE_DIR || path.join(__dirname,'..');
const read=name=>fs.readFileSync(path.join(root,name),'utf8');
const source=read('content.js');
function fn(name){const start=source.indexOf(`  function ${name}(`);assert.ok(start>=0,name);return source.slice(start,source.indexOf('\n  }',start)+4);}
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));

test('history decoding reuses unchanged raw JSON, detects external edits/removal and failed writes',()=>{
 const data=new Map([['ai','{"a":1}']]);let parses=0,fail=false;
 const c=vm.createContext({STORAGE:{aiResults:'ai',translationCache:'text',voiceResults:'voice',translationConfig:'config'},remoteSyncInitialized:false,
  JSON:{parse:raw=>{parses++;return JSON.parse(raw);},stringify:JSON.stringify},
  localStorage:{getItem:k=>data.get(k)??null,setItem:(k,v)=>{if(fail)throw Error('quota');data.set(k,v);}}});
 vm.runInContext(fn('readJson')+'\n'+fn('writeJson'),c);
 for(let i=0;i<8;i++){c.readJson.scanCache=new Map();assert.equal(c.readJson('ai',{}).a,1);c.readJson.scanCache=null;}
 assert.equal(parses,1,'unchanged history should decode once across scans');
 data.set('ai','{"a":2}');assert.equal(c.readJson('ai',{}).a,2);
 const old=c.readJson('ai',{});old.a=9;fail=true;c.writeJson('ai',old);assert.equal(c.readJson('ai',{}).a,2,'failed write must drop mutated decoded object');
 data.delete('ai');assert.equal(c.readJson('ai','empty'),'empty');assert.equal(c.readJson('ai','other'),'other');
 data.set('ai','null');assert.equal(c.readJson('ai','fallback'),null);
 data.set('ai','bad JSON');assert.equal(c.readJson('ai','fallback'),'fallback');
 data.set('config','{"x":1}');assert.notEqual(c.readJson('config',{}),c.readJson('config',{}),'settings must not retain mutable decoded objects');
});
test('retained histories are bounded and oversized histories remain readable',()=>{
 const data=new Map();const c=vm.createContext({STORAGE:{aiResults:'ai',translationCache:'text',voiceResults:'voice'},localStorage:{getItem:k=>data.get(k)??null}});
 vm.runInContext(fn('readJson'),c);
 for(const key of ['ai','text','voice']){data.set(key,JSON.stringify({value:'x'.repeat(800000)}));assert.equal(c.readJson(key,{}).value.length,800000);}
 assert.ok([...(c.readJson.histories?.values() || [])].reduce((n,x)=>n+x.raw.length,0)<=2*1024*1024);
 data.set('ai',JSON.stringify({value:'x'.repeat(1100000)}));assert.equal(c.readJson('ai',{}).value.length,1100000);assert.equal(c.readJson.histories?.has('ai') || false,false);
});
test('AI exact hits never enumerate history; legacy misses and matches reuse an index',()=>{
 let enumerations=0;const raw={},entries=new Proxy(raw,{ownKeys(target){enumerations++;return Reflect.ownKeys(target);}});
 const c=vm.createContext({STORAGE:{aiResults:'ai'},remoteSync:{enabled:false},readJson:()=>entries,aiResultStorageKey:()=> 'v2-key',messageId:()=> 'id',currentConversation:()=>({key:'new'}),writeAiMessageResult(){}});
 vm.runInContext(fn('readAiMessageResult'),c);
 raw['v2-key']={result:{translated:'exact'}};for(let i=0;i<120;i++)assert.equal(c.readAiMessageResult({},'body').translated,'exact');assert.equal(enumerations,0);
 delete raw['v2-key'];raw['local|old|id|body']={result:{translated:'legacy'}};
 for(let i=0;i<8;i++)assert.equal(c.readAiMessageResult({},'body').translated,'legacy');assert.equal(enumerations,1);
 for(let i=0;i<8;i++)assert.equal(c.readAiMessageResult({},'missing'),null);assert.equal(enumerations,1);
 raw['new|id|local only']={result:{translated:'unscoped'}};assert.equal(c.readAiMessageResult({},'local only').translated,'unscoped');
 c.remoteSync.enabled=true;c.remoteSync.accountId='account';assert.equal(c.readAiMessageResult({},'local only'),null,'never share a local result into another account');
});
test('already mounted AI result avoids storage access and remains the same node',()=>{
 const dom=new JSDOM('<div id="msg"><section class="shardx-ai-result" data-result-key="same"></section></div>');
 try{const c=vm.createContext({messageText:()=> 'text',aiResultStorageKey:()=> 'same',readAiMessageResult:()=>{throw Error('unexpected storage read');}});vm.runInContext(fn('restoreAiMessageResult'),c);assert.equal(c.restoreAiMessageResult(dom.window.document.querySelector('#msg')),true);}finally{dom.window.close();}
});
test('idle voice rescans produce no DOM writes; direction/language changes still apply',()=>{
 const dom=new JSDOM('<div id="msg"><div id="player"><div class="shardx-voice-actions"><button class="shardx-voice-action"></button></div></div></div>');
 try{const w=dom.window,root=w.document.querySelector('#msg');let direction='in';
 const c=vm.createContext({HTMLElement:w.HTMLElement,aiConfig:{voiceEnabled:true,targetLanguage:'zh'},voiceMessageRoot:()=>root,messageDirection:()=>direction,languageLabel:x=>x,voicePlayerContainer:()=>root.querySelector('#player')});
 vm.runInContext(fn('updateVoiceDirectionStyle')+'\n'+fn('addVoiceAction'),c);c.addVoiceAction(root);
 const observer=new w.MutationObserver(()=>{});observer.observe(root,{attributes:true,childList:true,subtree:true});
 for(let i=0;i<20;i++)c.addVoiceAction(root);assert.equal(observer.takeRecords().length,0);
 direction='out';c.aiConfig.targetLanguage='en';c.addVoiceAction(root);
 assert.ok(root.classList.contains('shardx-voice-message-outgoing'));assert.equal(root.querySelector('button').title,'翻译语音为en');assert.ok(observer.takeRecords().length>0);observer.disconnect();
 }finally{dom.window.close();}
});
test('unchanged remote snapshots update metrics without rebuilding UI; changed records/settings/owner/readiness reapply',()=>{
 let applications=0,scans=0,personal={};
 const c=vm.createContext({remoteSync:{accountId:'account',url:'service',ready:false,dirty:{}},canonicalSyncJid:x=>x,personalSettings:()=>personal,
 normalizeContactDisplayConfig:x=>x,normalizeContactProfiles:x=>{applications++;return x;},normalizeDeletedTagIds:x=>x,normalizeTagCatalog:x=>x,
 migrateCustomerTagOwnership:()=>false,customerQuickController:null,customerSearchController:null,activateTranslationSource(){},refreshConnectionLights(){},scanContactList(){scans++;},scheduleScan(){},queueRemoteChanges(){},panel:{classList:{contains:()=>true}},shadow:{},
 normalizeTranslationConfig:x=>x,remoteTranslationServiceConfig:{},aiConfig:{},DEFAULT_AI_CONFIG:{},aiPersonalOverrides:()=>({}),normalizeAiConfig:x=>x,chatExporter:{applySettings(){}},document:{querySelector(){}}});
 vm.runInContext(fn('applyRemoteSnapshot'),c);
 const snapshot={accountId:'account',initialized:true,records:{'contact:customer':{tagIds:[],note:'A'}},effective:{version:'1',config:{customer:{}},managed:{},configured:{}}};
 c.applyRemoteSnapshot(snapshot);assert.equal(applications,1);
 for(let i=0;i<8;i++)c.applyRemoteSnapshot({...snapshot,pending:i,lastSyncedAt:i,effective:{...snapshot.effective,checkedAt:i}});
 assert.equal(applications,1);assert.equal(scans,1);assert.equal(c.remoteSync.metrics.pending,7);
 c.remoteSync.dirty={'contact:customer':{value:{tagIds:[],note:'B'}}};c.applyRemoteSnapshot(snapshot);assert.equal(applications,2);
 personal={ai:{rolePrompt:'changed'}};c.applyRemoteSnapshot(snapshot);assert.equal(applications,3);
 c.remoteSync.ready=false;c.applyRemoteSnapshot(snapshot);assert.equal(applications,4);
 snapshot.effective.config.customer={visible:false};c.applyRemoteSnapshot(snapshot);assert.equal(applications,5);
 c.remoteSync.accountId='other';c.applyRemoteSnapshot({...snapshot,accountId:'other'});assert.equal(applications,6);
 c.applyRemoteSnapshot(snapshot);assert.equal(applications,6,'foreign snapshots remain ignored');
});
test('repeated export settings avoid storage events; actual changes remain durable',async()=>{
 const dom=new JSDOM('<body></body>',{runScripts:'outside-only',url:'https://web.whatsapp.com/'});
 try{const w=dom.window;let writes=0;w.chrome={storage:{local:{get:async x=>x,set:async()=>{writes++;}}}};w.eval(read('chat-export.js'));
 const exporter=w.ShardXChatExporter.create({shadow:w.document.body,currentConversation:()=>({key:'sample',name:'SAMPLE'})});await tick();
 exporter.applySettings({backup:{intervalSeconds:15}});assert.equal(writes,1);
 for(let i=0;i<8;i++)exporter.applySettings({backup:{intervalSeconds:15}});assert.equal(writes,1);
 exporter.applySettings({backup:{intervalSeconds:20}});assert.equal(writes,2);
 }finally{dom.window.close();}
});
test('unchanged backups skip writes, changed data persists, failed save leaves durable state intact',async()=>{
 const {BackupQueue}=require(path.join(root,'sync-client.js'));let writes=0,fail=false,saved;const uploaded=[];
 const queue=new BackupQueue({save:async state=>{writes++;if(fail)throw Error('quota');saved=JSON.parse(JSON.stringify(state));},request:async(_,body)=>{uploaded.push(...body.messages.map(message=>message.text));},fingerprint:async x=>x});
 const sample={id:'native',text:'A'};await queue.stage('chat','SAMPLE',[sample],1);const original=queue.state;
 for(let i=0;i<8;i++)await queue.stage('chat','SAMPLE',[sample],2);assert.equal(writes,1);assert.equal(queue.state,original);
 fail=true;await assert.rejects(queue.stage('chat','SAMPLE',[{...sample,text:'B'}],3),/quota/);assert.equal(queue.state,original);
 fail=false;await queue.stage('chat','SAMPLE',[{...sample,text:'B'}],3);
 assert.deepEqual(Object.values(queue.state.pending).map(item=>item.value.text),['A','B']);
 assert.deepEqual(saved,queue.state,'both unacknowledged versions must be durable');
 await queue.flush();assert.deepEqual(uploaded,['A','B']);assert.equal(queue.snapshot().pending,0);
 const before=writes;await queue.stage('chat','SAMPLE',[{...sample,text:'B'}],4);assert.equal(writes,before);
});
test('export visibility coalesces native changes, ignores owned changes and cancels pending work on destroy',async()=>{
 const dom=new JSDOM('<body><div id="main"><div data-testid="msg-container"><span id="text">SAMPLE</span><section class="shardx-translation">translation</section></div></div></body>',{runScripts:'outside-only',url:'https://web.whatsapp.com/'});
 try{const w=dom.window,frames=new Map();let seq=0,queries=0;
 w.requestAnimationFrame=fn=>{frames.set(++seq,fn);return seq;};w.cancelAnimationFrame=id=>frames.delete(id);
 w.chrome={storage:{local:{get:async x=>x,set:async()=>{}},onChanged:{addListener(){},removeListener(){}}}};
 const query=w.document.querySelector.bind(w.document);w.document.querySelector=selector=>{if(selector==='#main [data-testid=msg-container]')queries++;return query(selector);};
 w.ShardXChatExporter={};w.eval(read('chat-export-floating.js'));const controller=w.ShardXChatExporter.startFloating(async()=>({}));await tick();
 // Flush the initial root insertion/visibility pass, then measure separate mutation deliveries.
 for(const [id,callback]of frames){frames.delete(id);callback();}await tick();queries=0;
 for(let i=0;i<8;i++){query('#text').textContent='SAMPLE '+i;await tick();}
 assert.equal(queries,0,'native changes should wait for one frame');assert.equal(frames.size,1);
 for(const [id,callback]of frames){frames.delete(id);callback();}await tick();assert.equal(queries,1);
 query('.shardx-translation').textContent='new cached text';await tick();assert.equal(frames.size,0);
 query('#main').remove();await tick();for(const [id,callback]of frames){frames.delete(id);callback();}await tick();assert.equal(w.document.getElementById('shardx-chat-exporter-float').hidden,true);
 const main=w.document.createElement('div');main.id='main';main.innerHTML='<div data-testid="msg-container">SAMPLE</div>';w.document.body.append(main);await tick();for(const [id,callback]of frames){frames.delete(id);callback();}await tick();assert.equal(w.document.getElementById('shardx-chat-exporter-float').hidden,false);
 main.append(w.document.createElement('span'));await tick();assert.equal(frames.size,1);controller.destroy();assert.equal(frames.size,0);
 }finally{dom.window.close();}
});
test('default export settings persist on first apply and failed settings writes can retry unchanged data',async()=>{
 const dom=new JSDOM('<body></body>',{runScripts:'outside-only',url:'https://web.whatsapp.com/'});
 try{const w=dom.window;let writes=0,fail=true;
 w.chrome={storage:{local:{get:async x=>x,set:async()=>{writes++;if(fail)throw Error('quota');}}}};w.eval(read('chat-export.js'));
 const exporter=w.ShardXChatExporter.create({shadow:w.document.body,currentConversation:()=>({key:'sample',name:'SAMPLE'})});await tick();
 exporter.applySettings({});assert.equal(writes,1);await tick();fail=false;exporter.applySettings({});await tick();assert.equal(writes,2);
 exporter.applySettings({});assert.equal(writes,2);
 }finally{dom.window.close();}
});
