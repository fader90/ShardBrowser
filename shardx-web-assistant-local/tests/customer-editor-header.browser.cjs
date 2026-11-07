// Production page bridge, content and worker against an isolated SAMPLE module/service fixture.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const sourceDir=process.env.CUSTOMER_IDENTITY_SOURCE_DIR || root;
const sourceFile=path.join(sourceDir,'content.js');
const out=process.env.CUSTOMER_IDENTITY_ARTIFACTS || '/tmp/shardx-editor-header-browser';
const scripts=['page-bridge.js','sync-client.js','sync-background.js','background.js','connection-status.js','floating-tools.js','chat-export.js','chat-export-floating.js','voice-manager.js','content.js'];
const version=fs.readFileSync(sourceFile,'utf8').match(/const ASSISTANT_VERSION = "([^"]+)"/)[1];
const html=`<!doctype html><meta charset="utf-8"><style>body{font:14px sans-serif;background:#eef6f2}#main{position:absolute;left:320px;right:0;top:0;height:90vh}header{height:80px}#pane-side{width:280px;height:90vh}[data-testid="cell-frame-container"]{display:flex;height:80px;padding:10px}footer{position:absolute;bottom:0}button{font:inherit}</style>
<div id="pane-side"><div data-testid="cell-frame-container" data-id="120363411905460760@g.us"><div><span data-testid="cell-frame-title"><span dir="auto">SAMPLE group</span></span></div></div></div>
<div id="main"><header><div data-testid="conversation-info-header-chat-title"><span dir="auto" title="SAMPLE 联系人提示">SAMPLE group</span></div></header><footer><textarea></textarea></footer></div><script>
window.fixtureCalls=[];window.stageFailure=false;window.stageDelay=0;window.fixtureOffline=localStorage.getItem('fixture-offline')==='1';let handler;
window.fixtureValues=JSON.parse(localStorage.getItem('fixture-storage')||'{}');
const connection={enabled:true,url:'https://sample.test',token:'SAMPLE-test-only-token-1234567890'};
fixtureValues['shardx.sync.connection.v1']=connection;
const profile={name:'SAMPLE group',note:'旧备注',stage:'新客户',intent:'未评估',source:'',important:false,tagIds:[],messageCount:0,lastContactAt:1,updatedAt:1};
window.fixtureRecords=JSON.parse(localStorage.getItem('fixture-records')||JSON.stringify({'contact:120363411905460760@g.us':{key:'contact:120363411905460760@g.us',revision:1,value:profile,deleted:false}}));
window.fetch=async(url,options)=>{
 const body=JSON.parse(options?.body||'{}');fixtureCalls.push({url,body});if(fixtureOffline)throw Error('SAMPLE network offline');let data={ok:true};
 if(url.endsWith('/v1/config'))data={ok:true,version:'sample',config:{backup:{enabled:false,autoBackup:false},translation:{autoIncoming:false,translateOnSend:false},ai:{autoTranslateIncoming:false,autoTranslateOutgoing:false}},managed:{}};
 else if(url.endsWith('/v1/sync/pull'))data={ok:true,records:Object.values(fixtureRecords),cursor:Math.max(...Object.values(fixtureRecords).map(r=>r.revision)),hasMore:false};
 else if(url.endsWith('/v1/sync/push')){data={ok:true,results:body.changes.map(change=>{const record={key:change.key,value:change.value,deleted:change.deleted,revision:(fixtureRecords[change.key]?.revision||0)+1};fixtureRecords[change.key]=record;return {key:change.key,record};})};localStorage.setItem('fixture-records',JSON.stringify(fixtureRecords));}
 else if(url.endsWith('/v1/chats/lookup'))data={ok:true,matches:[]};
 return {ok:true,status:200,json:async()=>data};
};
const storage={get(keys,cb){const values=fixtureValues;const result=typeof keys==='string'?{[keys]:values[keys]}:Array.isArray(keys)?Object.fromEntries(keys.map(key=>[key,values[key]])):{...keys,...values};cb?.(result);return Promise.resolve(result);},set(change,cb){Object.assign(fixtureValues,JSON.parse(JSON.stringify(change)));localStorage.setItem('fixture-storage',JSON.stringify(fixtureValues));cb?.();return Promise.resolve();}};
window.chrome={runtime:{id:'sample-fixture',getManifest:()=>({version:'${version}',host_permissions:['https://sample.test/*']}),getURL:path=>path,onMessage:{addListener(fn){handler=fn;}},sendMessage(message,cb){return new Promise((resolve,reject)=>{const deliver=()=>{if(message.type==='shardx-sync-stage'&&stageFailure){const r={ok:false,error:'SAMPLE disk full'};cb?.(r);resolve(r);return;}try{handler(message,{url:'https://web.whatsapp.com/'},result=>{cb?.(result);resolve(result);});}catch(error){reject(error);}};if(message.type==='shardx-sync-stage'&&stageDelay)setTimeout(deliver,stageDelay);else deliver();});}},storage:{local:storage,sync:storage,onChanged:{addListener(){},removeListener(){}}}};
window.identityReady=true;window.collectionReady=true;window.fixtureAccount='10001';window.fixtureChat='120363411905460760@g.us';
window.require=name=>{
 if(name==='WAWebUserPrefsMeUser')return {getMaybeMePnUser:()=>identityReady?fixtureAccount+'@c.us':null};
 if(name==='WAWebCollections'){
  if(!collectionReady)throw Error('SAMPLE collection loading');
  const chat={id:fixtureChat,name:'SAMPLE group',active:true};
  return {Chat:{toArray:()=>[chat],getActive:()=>chat}};
 }
 throw Error('SAMPLE unsupported module '+name);
};
</script>${scripts.map(name=>'<script src="/'+name+'"></script>').join('')}`;
(async()=>{
 fs.mkdirSync(out,{recursive:true});
 const server=http.createServer((req,res)=>{
  if(req.url==='/'){res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html);return;}
  const name=req.url.slice(1);if(!scripts.includes(name)){res.writeHead(404);res.end();return;}
  let source=fs.readFileSync(name==='content.js'?sourceFile:path.join(sourceDir,name),'utf8');
  if(name==='background.js')source=source.replace(/const BACKGROUND_VERSION = "[^"]+"/,`const BACKGROUND_VERSION = "${version}"`);
  if(name==='content.js')source=source.replace(/\}\)\(\);\s*$/,`window.fixtureContent={remoteSync,applyRemoteSnapshot,renderCustomerManagement,getProfiles:()=>contactProfiles};\n})();`);
  res.setHeader('Content-Type','text/javascript; charset=utf-8');res.end(source);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let browser;
 try{
  browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const page=await browser.newPage({viewport:{width:1454,height:1000}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:'+server.address().port);
  await page.waitForFunction(()=>window.fixtureContent?.remoteSync.ready,{},{timeout:15000});
  const host=page.locator('#shardx-web-assistant');
  await host.locator('.trigger').click();
  await host.locator('[data-customer-section="profile"]').evaluate(el=>el.open=true);
  const note=host.locator('[data-profile-field="note"]');
  const quick=host.locator('[aria-controls="shardx-customer-quick-panel"]');
  // The structural title is the customer's name; a nested tooltip is not an identity.
  assert.equal(await note.isEnabled(),true,'嵌套标题的 tooltip 不得导致主客户资料锁定');
  await note.fill('SAMPLE 主资料备注');
  await host.locator('[data-profile-field="stage"]').selectOption('跟进中');
  await host.locator('[data-profile-field="intent"]').selectOption('高意向');
  await host.locator('[data-profile-field="source"]').fill('SAMPLE 主资料来源');
  await host.locator('[data-profile-field="important"]').check();
  await host.locator('.save-contact-profile').click();
  await page.waitForFunction(()=>fixtureRecords['contact:120363411905460760@g.us'].value.note==='SAMPLE 主资料备注');
  await quick.click();
  await host.locator('[data-quick-section="profile"]').evaluate(el=>el.open=true);
  assert.equal(await host.locator('[data-quick-field="note"]').isEnabled(),true,'嵌套标题不得导致悬浮客户资料锁定');
  await host.locator('[data-quick-field="note"]').fill('SAMPLE 快捷资料备注');
  await host.locator('[data-quick-field="source"]').fill('SAMPLE 快捷资料来源');
  await host.locator('[data-quick-field="intent"]').selectOption('中意向');
  await host.locator('[data-quick-save]').click();
  await page.waitForFunction(()=>fixtureRecords['contact:120363411905460760@g.us'].value.note==='SAMPLE 快捷资料备注');
  await page.reload();await page.waitForFunction(()=>window.fixtureContent?.remoteSync.ready,{},{timeout:15000});
  await host.locator('.trigger').click();await host.locator('[data-customer-section="profile"]').evaluate(el=>el.open=true);
  assert.equal(await note.isEnabled(),true);assert.equal(await note.inputValue(),'SAMPLE 快捷资料备注');
  assert.equal(await host.locator('[data-profile-field="intent"]').inputValue(),'中意向');
  assert.equal(await host.locator('[data-profile-field="source"]').inputValue(),'SAMPLE 快捷资料来源');
  // A previously synchronized account remains editable from its durable cache
  // during a network outage. Saving stages changes, then retries on reconnect.
  await page.evaluate(()=>localStorage.setItem('fixture-offline','1'));
  await page.reload();await page.waitForFunction(()=>window.fixtureContent?.remoteSync.ready,{},{timeout:15000});
  await host.locator('.trigger').click();await host.locator('[data-customer-section="profile"]').evaluate(el=>el.open=true);
  assert.equal(await note.isEnabled(),true);assert.equal(await note.inputValue(),'SAMPLE 快捷资料备注');
  await host.locator('[data-profile-field="source"]').fill('SAMPLE 离线来源');
  await host.locator('.save-contact-profile').click();
  await page.waitForFunction(()=>fixtureContent.getProfiles()['wa:120363411905460760@g.us'].source==='SAMPLE 离线来源');
  await page.waitForFunction(()=>!document.querySelector('#shardx-web-assistant').shadowRoot.querySelector('.save-contact-profile').disabled);
  await quick.click();await host.locator('[data-quick-section="profile"]').evaluate(el=>el.open=true);
  assert.equal(await host.locator('[data-quick-field="note"]').isEnabled(),true);
  await host.locator('[data-quick-close]').click();
  await page.evaluate(()=>{fixtureOffline=false;localStorage.removeItem('fixture-offline');});
  await page.waitForFunction(()=>fixtureRecords['contact:120363411905460760@g.us'].value.source==='SAMPLE 离线来源',{},{timeout:15000});
  console.log('PASS: cached account remains editable offline; save stages durably and synchronizes on reconnect');
  await page.screenshot({path:path.join(out,'nested-header-editors.png')});
  if(process.argv.includes('--diagnostics')){
   await page.evaluate(()=>{
    for(const key of Object.keys(fixtureValues))if(key.startsWith('shardx.sync.state.v1:'))delete fixtureValues[key];
    localStorage.setItem('fixture-storage',JSON.stringify(fixtureValues));localStorage.setItem('fixture-offline','1');
   });
   await page.reload();await page.waitForFunction(()=>window.fixtureContent && !fixtureContent.remoteSync.busy,{},{timeout:15000});
   await host.locator('.trigger').click();await host.locator('[data-customer-section="profile"]').evaluate(el=>el.open=true);
   assert.equal(await note.isDisabled(),true,'无缓存且同步失败时保留客户绑定保护');
   assert.match(await host.locator('[data-profile-unavailable-reason]').innerText(),/SAMPLE network offline/);
   await host.locator('[data-profile-availability] [data-open-customer-section="connection"]').click();
   assert.equal(await host.locator('[data-customer-section="connection"]').evaluate(el=>el.open),true);
   await page.screenshot({path:path.join(out,'offline-unavailable-reason.png')});
   await page.evaluate(()=>{fixtureOffline=false;localStorage.removeItem('fixture-offline');});
   await page.waitForFunction(()=>fixtureContent.remoteSync.ready,{},{timeout:15000});
   await host.locator('[data-customer-section="profile"]').evaluate(el=>el.open=true);
   await page.waitForFunction(()=>!document.querySelector('#shardx-web-assistant').shadowRoot.querySelector('[data-profile-field="note"]').disabled,{},{timeout:15000});
   assert.equal(await note.inputValue(),'SAMPLE 快捷资料备注');
   console.log('PASS: cold offline start shows actual connection error; settings reachable; reconnect unlocks automatically');
  }
  assert.deepEqual(errors,[]);
  console.log('PASS: nested header preserves customer identity; main/quick fields edit and save; reload restores; script errors=0');
 }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
