// Real content/worker code against an isolated SAMPLE service and durable test storage.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const sourceFile=process.env.PROFILE_SAVE_SOURCE || path.join(root,'content.js');
const out=process.env.PROFILE_SAVE_ARTIFACTS || '/tmp/shardx-profile-save-browser';
const scripts=['sync-client.js','sync-background.js','background.js','connection-status.js','floating-tools.js','chat-export.js','chat-export-floating.js','voice-manager.js','content.js'];
const version=fs.readFileSync(sourceFile,'utf8').match(/const ASSISTANT_VERSION = "([^"]+)"/)[1];
const html=`<!doctype html><meta charset="utf-8"><style>body{font:14px sans-serif;background:#eef6f2}#main{position:absolute;left:320px;right:0;top:0;height:90vh}header{height:80px}#pane-side{width:280px;height:90vh}[data-testid="cell-frame-container"]{display:flex;height:80px;padding:10px}footer{position:absolute;bottom:0}button{font:inherit}</style>
<div id="pane-side"><div data-testid="cell-frame-container" data-id="120363411905460760@g.us"><div><span data-testid="cell-frame-title"><span dir="auto">SAMPLE group</span></span></div></div></div>
<div id="main"><header><span data-testid="conversation-info-header-chat-title" dir="auto">SAMPLE group</span></header><footer><textarea></textarea></footer></div><script>
window.fixtureCalls=[];window.stageFailure=false;window.stageDelay=0;let handler;
window.fixtureValues=JSON.parse(localStorage.getItem('fixture-storage')||'{}');
const connection={enabled:true,url:'https://sample.test',token:'SAMPLE-test-only-token-1234567890'};
fixtureValues['shardx.sync.connection.v1']=connection;
const profile={name:'SAMPLE group',note:'旧备注',stage:'新客户',intent:'未评估',source:'',important:false,tagIds:[],messageCount:0,lastContactAt:1,updatedAt:1};
window.fixtureRecords=JSON.parse(localStorage.getItem('fixture-records')||JSON.stringify({'contact:120363411905460760@g.us':{key:'contact:120363411905460760@g.us',revision:1,value:profile,deleted:false}}));
window.fetch=async(url,options)=>{
 const body=JSON.parse(options?.body||'{}');fixtureCalls.push({url,body});let data={ok:true};
 if(url.endsWith('/v1/config'))data={ok:true,version:'sample',config:{backup:{enabled:false,autoBackup:false},translation:{autoIncoming:false,translateOnSend:false},ai:{autoTranslateIncoming:false,autoTranslateOutgoing:false}},managed:{}};
 else if(url.endsWith('/v1/sync/pull'))data={ok:true,records:Object.values(fixtureRecords),cursor:Math.max(...Object.values(fixtureRecords).map(r=>r.revision)),hasMore:false};
 else if(url.endsWith('/v1/sync/push')){data={ok:true,results:body.changes.map(change=>{const record={key:change.key,value:change.value,deleted:change.deleted,revision:(fixtureRecords[change.key]?.revision||0)+1};fixtureRecords[change.key]=record;return {key:change.key,record};})};localStorage.setItem('fixture-records',JSON.stringify(fixtureRecords));}
 else if(url.endsWith('/v1/chats/lookup'))data={ok:true,matches:[]};
 return {ok:true,status:200,json:async()=>data};
};
const storage={get(keys,cb){const values=fixtureValues;const result=typeof keys==='string'?{[keys]:values[keys]}:Array.isArray(keys)?Object.fromEntries(keys.map(key=>[key,values[key]])):{...keys,...values};cb?.(result);return Promise.resolve(result);},set(change,cb){Object.assign(fixtureValues,JSON.parse(JSON.stringify(change)));localStorage.setItem('fixture-storage',JSON.stringify(fixtureValues));cb?.();return Promise.resolve();}};
window.chrome={runtime:{id:'sample-fixture',getManifest:()=>({version:'${version}',host_permissions:['https://sample.test/*']}),getURL:path=>path,onMessage:{addListener(fn){handler=fn;}},sendMessage(message,cb){return new Promise((resolve,reject)=>{const deliver=()=>{if(message.type==='shardx-sync-stage'&&stageFailure){const r={ok:false,error:'SAMPLE disk full'};cb?.(r);resolve(r);return;}try{handler(message,{url:'https://web.whatsapp.com/'},result=>{cb?.(result);resolve(result);});}catch(error){reject(error);}};if(message.type==='shardx-sync-stage'&&stageDelay)setTimeout(deliver,stageDelay);else deliver();});}},storage:{local:storage,sync:storage,onChanged:{addListener(){},removeListener(){}}}};
addEventListener('message',event=>{const data=event.data;if(data?.type==='request'&&data.channel==='shardx-web-assistant-compose-v1')postMessage({...data,type:'response',ok:true,result:{accountId:'10001@c.us',active:{id:'120363411905460760@g.us',name:'SAMPLE group'},chats:[{id:'120363411905460760@g.us',name:'SAMPLE group'}]}},'*');});
</script>${scripts.map(name=>'<script src="/'+name+'"></script>').join('')}`;
(async()=>{
 fs.mkdirSync(out,{recursive:true});
 const server=http.createServer((req,res)=>{
  if(req.url==='/'){res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html);return;}
  const name=req.url.slice(1);if(!scripts.includes(name)){res.writeHead(404);res.end();return;}
  let source=fs.readFileSync(name==='content.js'?sourceFile:path.join(root,name),'utf8');
  if(name==='background.js')source=source.replace(/const BACKGROUND_VERSION = "[^"]+"/,`const BACKGROUND_VERSION = "${version}"`);
  if(name==='content.js')source=source.replace(/\}\)\(\);\s*$/,`window.fixtureContent={remoteSync,applyRemoteSnapshot,renderCustomerManagement,getProfiles:()=>contactProfiles};\n})();`);
  res.setHeader('Content-Type','text/javascript; charset=utf-8');res.end(source);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let browser;
 try{
  browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const page=await browser.newPage({viewport:{width:1454,height:1000}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:'+server.address().port);
  await page.waitForFunction(()=>window.fixtureContent?.remoteSync.ready);
  const host=page.locator('#shardx-web-assistant');
  await host.locator('.trigger').click();
  await host.locator('[data-customer-section="profile"]').evaluate(el=>el.open=true);
  const note=host.locator('[data-profile-field="note"]');
  const phone=host.locator('[data-profile-field="phone"]');
  const save=host.locator('.save-contact-profile');
  await note.fill('SAMPLE 保存备注3');
  await phone.fill('+52 (55) 1234-5678');
  // Deliver a changed remote snapshot in the textarea->button focus window.
  await save.evaluate(button=>button.addEventListener('focus',()=>{
   const f=window.fixtureContent;
   f.applyRemoteSnapshot({accountId:f.remoteSync.accountId,initialized:true,records:{...f.remoteSync.records,'contact:120363411905460760@g.us':{...f.remoteSync.records['contact:120363411905460760@g.us'],messageCount:17}}});
  },{once:true}));
  await save.click();
  await page.waitForTimeout(350);
  const state=await page.evaluate(()=>({note:fixtureContent.getProfiles()['wa:120363411905460760@g.us']?.note,phone:fixtureContent.getProfiles()['wa:120363411905460760@g.us']?.phone,stageKeys:Object.keys(fixtureValues).filter(k=>k.startsWith('shardx.sync.state.v1:'))}));
  assert.equal(state.note,'SAMPLE 保存备注3','同步返回恰逢点击保存时，不能替换按钮吞掉点击');
  assert.equal(state.phone,'525512345678','手机号应保存为规范化的稳定标识');
  await page.waitForFunction(()=>fixtureRecords['contact:120363411905460760@g.us'].value.note==='SAMPLE 保存备注3'&&fixtureRecords['contact:120363411905460760@g.us'].value.phone==='525512345678');
  assert.match(await page.locator('#main header').innerText(),/^SAMPLE 保存备注3(?:\s|$)/);
  assert.match(await page.locator('#pane-side').innerText(),/SAMPLE 保存备注3/);
  await page.reload();await page.waitForFunction(()=>window.fixtureContent?.remoteSync.ready);
  await host.locator('.trigger').click();await host.locator('[data-customer-section="profile"]').evaluate(el=>el.open=true);
  assert.equal(await note.inputValue(),'SAMPLE 保存备注3','刷新后从扩展/服务端重新读取保存的备注');
  assert.equal(await phone.inputValue(),'+525512345678','刷新后恢复已保存的手机号');
  console.log('PASS: 点击保存遇到同步重绘仍提交，群组备注持久化并恢复左侧/顶部显示');
  // Durable staging failure must keep editable input and present the real error.
  await page.evaluate(()=>{window.stageFailure=true;window.stageDelay=150;});
  await note.fill('SAMPLE 等待重试');await save.click();
  await page.waitForTimeout(50);assert.equal(await save.isDisabled(),true);
  await page.waitForTimeout(200);
  assert.match(await host.locator('[data-status="profile"]').innerText(),/保存失败.*SAMPLE disk full/);
  assert.equal(await note.inputValue(),'SAMPLE 等待重试');assert.equal(await save.isEnabled(),true);
  await page.screenshot({path:path.join(out,'profile-save-failure-retains-draft.png')});
  await page.evaluate(()=>{window.stageFailure=false;window.stageDelay=0;});await save.click();
  await page.waitForFunction(()=>fixtureRecords['contact:120363411905460760@g.us'].value.note==='SAMPLE 等待重试');
  assert.equal(await note.inputValue(),'SAMPLE 等待重试');
  await page.screenshot({path:path.join(out,'profile-save-success.png')});
  assert.deepEqual(errors,[]);
  console.log('PASS: 队列失败显示实际错误并保留草稿；重试成功；页面脚本错误 0');
 }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
