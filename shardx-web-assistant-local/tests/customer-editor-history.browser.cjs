// Production page bridge, content and worker against an isolated SAMPLE module/service fixture.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const sourceDir=process.env.CUSTOMER_IDENTITY_SOURCE_DIR || root;
const sourceFile=path.join(sourceDir,'content.js');
const out=process.env.CUSTOMER_IDENTITY_ARTIFACTS || '/tmp/shardx-editor-history-browser';
const scripts=['page-bridge.js','sync-client.js','sync-background.js','background.js','connection-status.js','floating-tools.js','chat-export.js','chat-export-floating.js','voice-manager.js','content.js'];
const version=fs.readFileSync(sourceFile,'utf8').match(/const ASSISTANT_VERSION = "([^"]+)"/)[1];
const html=`<!doctype html><meta charset="utf-8"><style>body{font:14px sans-serif;background:#eef6f2}#main{position:absolute;left:320px;right:0;top:0;height:90vh}header{height:80px}#pane-side{width:280px;height:90vh}[data-testid="cell-frame-container"]{display:flex;height:80px;padding:10px}footer{position:absolute;bottom:0}button{font:inherit}</style>
<div id="pane-side"><div data-testid="cell-frame-container" data-id="525512345678@c.us"><div><span data-testid="cell-frame-title"><span dir="auto">SAMPLE customer</span></span></div></div></div>
<div id="main"><header><div data-testid="conversation-info-header-chat-title"><span dir="auto" title="SAMPLE 联系人提示">SAMPLE customer</span></div></header><div data-testid="conversation-panel-messages" style="height:300px;overflow-y:auto"><div data-testid="msg-container" data-id="false_525512345678@c.us_NATIVE"><span class="selectable-text copyable-text">SAMPLE native message</span></div></div><footer><textarea></textarea></footer></div><script>
window.fixtureCalls=[];window.stageFailure=false;window.stageDelay=0;window.fixtureOffline=localStorage.getItem('fixture-offline')==='1';let handler;
window.fixtureValues=JSON.parse(localStorage.getItem('fixture-storage')||'{}');
const connection={enabled:true,url:'https://sample.test',token:'SAMPLE-test-only-token-1234567890'};
fixtureValues['shardx.sync.connection.v1']=connection;
const profile={name:'SAMPLE customer',note:'旧备注',stage:'新客户',intent:'未评估',source:'',important:false,tagIds:[],messageCount:0,lastContactAt:1,updatedAt:1};
window.fixtureRecords=JSON.parse(localStorage.getItem('fixture-records')||JSON.stringify({'contact:525512345678@c.us':{key:'contact:525512345678@c.us',revision:1,value:profile,deleted:false}}));
window.fetch=async(url,options)=>{
 const body=JSON.parse(options?.body||'{}');fixtureCalls.push({url,body});if(fixtureOffline)throw Error('SAMPLE network offline');let data={ok:true};
 if(url.endsWith('/v1/config'))data={ok:true,version:'sample',config:{backup:{enabled:false,autoBackup:false},translation:{autoIncoming:false,translateOnSend:false},ai:{autoTranslateIncoming:false,autoTranslateOutgoing:false}},managed:{}};
 else if(url.endsWith('/v1/sync/pull'))data={ok:true,records:Object.values(fixtureRecords),cursor:Math.max(...Object.values(fixtureRecords).map(r=>r.revision)),hasMore:false};
 else if(url.endsWith('/v1/sync/push')){data={ok:true,results:body.changes.map(change=>{const record={key:change.key,value:change.value,deleted:change.deleted,revision:(fixtureRecords[change.key]?.revision||0)+1};fixtureRecords[change.key]=record;return {key:change.key,record};})};localStorage.setItem('fixture-records',JSON.stringify(fixtureRecords));}
 else if(url.endsWith('/v1/chats/lookup'))data={ok:true,matches:body.query==='525512345678'?[{accountId:'10002@c.us',chatId:'525512345678@c.us',phone:'525512345678',name:'SAMPLE customer',messageCount:3}]:[]};
 else if(url.endsWith('/v1/chats/messages'))data={ok:true,messages:body.after?[{id:'h1',direction:'incoming',text:'SAMPLE 更早消息',time:'11:59'}]:[{id:'h2',direction:'incoming',text:'SAMPLE 旧账号客户消息',time:'12:00'},{id:'h3',direction:'outgoing',text:'SAMPLE 旧账号我方回复',time:'12:01'}],cursor:body.after?1:2,hasMore:!body.after,total:3};
 return {ok:true,status:200,json:async()=>data};
};
const storage={get(keys,cb){const values=fixtureValues;const result=typeof keys==='string'?{[keys]:values[keys]}:Array.isArray(keys)?Object.fromEntries(keys.map(key=>[key,values[key]])):{...keys,...values};cb?.(result);return Promise.resolve(result);},set(change,cb){Object.assign(fixtureValues,JSON.parse(JSON.stringify(change)));localStorage.setItem('fixture-storage',JSON.stringify(fixtureValues));cb?.();return Promise.resolve();}};
window.chrome={runtime:{id:'sample-fixture',getManifest:()=>({version:'${version}',host_permissions:['https://sample.test/*']}),getURL:path=>path,onMessage:{addListener(fn){handler=fn;}},sendMessage(message,cb){return new Promise((resolve,reject)=>{const deliver=()=>{if(message.type==='shardx-sync-stage'&&stageFailure){const r={ok:false,error:'SAMPLE disk full'};cb?.(r);resolve(r);return;}try{handler(message,{url:'https://web.whatsapp.com/'},result=>{cb?.(result);resolve(result);});}catch(error){reject(error);}};if(message.type==='shardx-sync-stage'&&stageDelay)setTimeout(deliver,stageDelay);else deliver();});}},storage:{local:storage,sync:storage,onChanged:{addListener(){},removeListener(){}}}};
window.identityReady=true;window.collectionReady=true;window.fixtureAccount='10001';window.fixtureChat='525512345678@c.us';window.fixtureName='SAMPLE customer';
window.require=name=>{
 if(name==='WAWebUserPrefsMeUser')return {getMaybeMePnUser:()=>identityReady?fixtureAccount+'@c.us':null};
 if(name==='WAWebCollections'){
  if(!collectionReady)throw Error('SAMPLE collection loading');
  const chat={id:fixtureChat,name:fixtureName,active:true};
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
  if(name==='content.js')source=source.replace(/\}\)\(\);\s*$/,`window.fixtureContent={remoteSync,applyRemoteSnapshot,renderCustomerManagement,currentConversation,getHistory:()=>({archivedHistory,archivedHistoryError,archivedHistoryBusy}),getProfiles:()=>contactProfiles};\n})();`);
  res.setHeader('Content-Type','text/javascript; charset=utf-8');res.end(source);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let browser;
 try{
  browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const page=await browser.newPage({viewport:{width:1454,height:1000}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:'+server.address().port);
  await page.waitForFunction(()=>window.fixtureContent?.remoteSync.ready,{},{timeout:15000});
  const history=page.locator('.shardx-archived-history');
  await page.waitForFunction(()=>document.querySelectorAll('.shardx-archived-message').length===2,{},{timeout:15000}).catch(async error=>{console.error(await page.evaluate(()=>({conversation:fixtureContent.currentConversation(),remote:fixtureContent.remoteSync,history:fixtureContent.getHistory(),calls:fixtureCalls,scroller:!!document.querySelector('[data-testid=conversation-panel-messages]')})));throw error;});
  const toggle=page.locator('.shardx-archived-history-toggle');
  assert.equal(await toggle.getAttribute('aria-expanded'),'false');
  await page.locator('[data-testid="conversation-panel-messages"]').evaluate(el=>{
    for(let i=0;i<150;i++){const row=document.createElement('div');row.style.height='60px';row.textContent='SAMPLE current message '+i;el.append(row);}
    el.scrollTop=el.scrollHeight;
  });
  const nativeTop=await page.locator('[data-testid="conversation-panel-messages"]').evaluate(el=>el.scrollTop);
  assert.ok(nativeTop>1000);
  await toggle.click();
  assert.equal(await page.locator('[data-testid="conversation-panel-messages"]').evaluate(el=>el.scrollTop),nativeTop);
  const dockBox=await page.locator('#shardx-archived-history-dock').boundingBox();
  const footerBox=await page.locator('#main footer').boundingBox();
  assert.ok(dockBox.y>=0 && dockBox.y+dockBox.height<=footerBox.y,'dock stays above composer at latest native messages');
  assert.equal(await page.locator('[data-testid="conversation-panel-messages"] #shardx-archived-history-dock').count(),0);
  assert.match(await history.innerText(),/SAMPLE 旧账号客户消息/);assert.match(await history.innerText(),/SAMPLE 旧账号我方回复/);
  assert.equal(await history.locator('[data-direction="incoming"]').count(),1);assert.equal(await history.locator('[data-direction="outgoing"]').count(),1);
  assert.equal(await page.locator('[data-testid="msg-container"]').count(),1);
  assert.equal(await page.locator('[data-testid="msg-container"] .selectable-text').textContent(),'SAMPLE native message');
  const reads=await page.evaluate(()=>fixtureCalls.filter(c=>c.url.endsWith('/v1/chats/messages')));
  assert.equal(reads[0].body.accountId,'10002@c.us');assert.equal(reads[0].body.latest,true);
  console.log('PASS: 新增网页历史按完整手机号匹配旧账号，双向消息只读显示，原生消息保留');
  await history.getByRole('button',{name:'加载更早对话'}).click();
  await page.waitForFunction(()=>document.querySelectorAll('.shardx-archived-message').length===3);
  assert.match(await history.locator('.shardx-archived-message').first().innerText(),/SAMPLE 更早消息/);
  await page.screenshot({path:path.join(out,'history-dock-expanded.png')});
  await toggle.click();assert.equal(await toggle.getAttribute('aria-expanded'),'false');
  await page.screenshot({path:path.join(out,'history-dock-collapsed.png')});
  assert.equal(await page.locator('[data-testid="conversation-panel-messages"]').evaluate(el=>el.scrollTop),nativeTop);
  await toggle.click();
  console.log('PASS: 150条当前消息滚到底部仍可展开/收起历史；原生滚动位置不变，入口位于输入框上方');
  await history.evaluate(el=>el.dataset.fixtureMarker='same-dom');
  const host=page.locator('#shardx-web-assistant');await host.locator('.trigger').click();
  await host.locator('[data-customer-section="profile"]').evaluate(el=>el.open=true);
  const note=host.locator('[data-profile-field="note"]');
  assert.equal(await note.isEnabled(),true);assert.equal(await host.locator('[data-profile-field="phone"]').count(),0,'恢复1.7.70原版表单，不保留后续新增手机号编辑入口');
  await note.fill('SAMPLE 原版主资料备注');
  await host.locator('[data-profile-field="stage"]').selectOption('跟进中');
  await host.locator('[data-profile-field="intent"]').selectOption('高意向');
  await host.locator('[data-profile-field="source"]').fill('SAMPLE 网站');
  await host.locator('[data-profile-field="important"]').check();
  await host.locator('.save-contact-profile').click();
  await page.waitForFunction(()=>fixtureRecords['contact:525512345678@c.us'].value.note==='SAMPLE 原版主资料备注');
  assert.equal(await history.getAttribute('data-fixture-marker'),'same-dom');
  assert.equal(await history.locator('.shardx-archived-message').count(),3);
  const quick=host.locator('[aria-controls="shardx-customer-quick-panel"]');await quick.click();
  await host.locator('[data-quick-stage]').selectOption('已联系');await host.locator('[data-quick-important]').click();
  await host.locator('[data-quick-section="profile"]').evaluate(el=>el.open=true);
  await host.locator('[data-quick-field="note"]').fill('SAMPLE 原版快捷备注');
  await host.locator('[data-quick-field="source"]').fill('SAMPLE 快捷来源');
  await host.locator('[data-quick-field="intent"]').selectOption('中意向');
  await host.locator('[data-quick-save]').click();
  await page.waitForFunction(()=>fixtureRecords['contact:525512345678@c.us'].value.note==='SAMPLE 原版快捷备注');
  const saved=await page.evaluate(()=>fixtureRecords['contact:525512345678@c.us'].value);
  assert.equal(saved.phone,'525512345678');assert.equal(saved.stage,'已联系');assert.equal(saved.intent,'中意向');assert.equal(saved.source,'SAMPLE 快捷来源');assert.equal(saved.important,false);
  await host.locator('[data-quick-close]').click();
  assert.equal(await history.getAttribute('data-fixture-marker'),'same-dom');
  console.log('PASS: 原1.7.70主资料与悬浮资料全部原有字段编辑保存，保留手机号；历史翻页和DOM不受影响');
  await page.screenshot({path:path.join(out,'original-editor-with-new-history.png')});
  await page.reload();await page.waitForFunction(()=>window.fixtureContent?.remoteSync.ready,{},{timeout:15000});
  await page.waitForFunction(()=>document.querySelectorAll('.shardx-archived-message').length===2,{},{timeout:15000});
  const historyToggle=page.locator('.shardx-archived-history-toggle');
  await historyToggle.click();
  await host.locator('.trigger').click();await host.locator('[data-customer-section="profile"]').evaluate(el=>el.open=true);
  assert.equal(await note.inputValue(),'SAMPLE 原版快捷备注');
  assert.equal(await host.locator('[data-profile-field="intent"]').inputValue(),'中意向');
  await page.evaluate(()=>{
   fixtureChat='525599999999@c.us';fixtureName='SAMPLE other';
   const title=document.querySelector('[data-testid="conversation-info-header-chat-title"]');title.textContent=fixtureName;title.removeAttribute('data-shardx-native-title');title.removeAttribute('data-shardx-display-title');
   document.querySelector('[data-testid="msg-container"]').setAttribute('data-id','false_525599999999@c.us_NATIVE');
  });
  await page.waitForFunction(()=>fixtureContent.currentConversation().key==='wa:525599999999@c.us',{},{timeout:15000});
  await page.waitForFunction(()=>!document.querySelector('.shardx-archived-history'),{},{timeout:15000});
  assert.deepEqual(errors,[]);
  console.log('PASS: 刷新恢复客户资料与网页历史；切换客户移除旧历史，不串会话；页面脚本错误0');
 }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
