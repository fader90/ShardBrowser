// End-to-end near-real-time check: isolated Docker, production debounce/worker/exporter, synthetic DOM, Chrome admin.
const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert/strict');
const {execFileSync}=require('child_process');const {JSDOM}=require('jsdom');const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..'),ext=process.env.EXTENSION_TEST_PATH || path.resolve(root,'../shardx-web-assistant-local');
const {SyncClient,BackupQueue}=require(path.join(ext,'sync-client.js'));
const token='test-only-realtime-token-1234567890',accountId='10001@c.us',chatId='20001@c.us';
const out=path.resolve(root,'../artifacts/realtime-20261018');fs.mkdirSync(out,{recursive:true});
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
const plain=x=>JSON.parse(JSON.stringify(x));
const source=fs.readFileSync(path.join(ext,'content.js'),'utf8');
function production(name){const s=source.indexOf('  function '+name+'(');assert.ok(s>=0);return source.slice(s,source.indexOf('\n  }',s)+4);}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,timeout=10000){const start=Date.now();while(Date.now()-start<timeout){if(await fn())return;await sleep(50);}throw Error('realtime check timeout');}
(async()=>{
 const cid=docker('run','--rm','-d','-p','127.0.0.1::8787','-e','CACHE_API_TOKEN='+token,'-e','WORKSPACE_ID=REALTIME-TEST','-e','DB_PATH=/tmp/realtime.db',process.env.ADMIN_TEST_IMAGE || 'niuniu-admin:1.6.13');
 let browser,dom,timer;
 try{
  const url='http://'+docker('port',cid,'8787/tcp');await until(async()=>{try{return (await fetch(url+'/health')).ok;}catch{return false;}});
  const post=async(route,body)=>{const r=await fetch(url+route,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(body)});const data=await r.json();assert.equal(r.ok,true,JSON.stringify(data));return data;};
  const values={'shardx.sync.connection.v1':{enabled:true,url,token}};const events=[];
  const worker=vm.createContext({crypto:require('crypto').webcrypto,TextEncoder,URL,AbortSignal,ShardXSync:{SyncClient,BackupQueue},chrome:{runtime:{},storage:{local:{get(key,cb){cb({[key]:values[key]});},set(data,cb){Object.assign(values,plain(data));cb();}}}},fetch:async(address,opts)=>{assert.equal(new URL(address).origin,url);const r=await fetch(address,opts);events.push({route:new URL(address).pathname,at:Date.now()});return r;}});
  vm.runInContext(fs.readFileSync(path.join(ext,'sync-background.js'),'utf8'),worker);
  let queued;const c=vm.createContext({remoteSync:{enabled:true,ready:true,accountId,url,records:{},dirty:{},managed:{}},contactProfiles:{['wa:'+chatId]:{name:'SAMPLE 自动更新客户',note:'初始备注',tagIds:[],updatedAt:1}},contactDisplayConfig:{},tagCatalog:[],deletedTagIds:[],setTimeout,clearTimeout,
   extensionRequest:async message=>({ok:true,...await worker.handleSyncMessage(message)}),runRemoteSync:()=>{c.remoteSync.dirty={};queued=worker.handleSyncMessage({type:'shardx-sync-run',accountId});return queued;}});
  for(const name of ['canonicalSyncJid','queueRemoteChanges'])vm.runInContext(production(name),c);
  const first=Date.now();c.queueRemoteChanges();await until(async()=>{const r=await post('/admin/api/customer',{accountId,chatId});return r.customer.profile.note==='初始备注';});const firstMs=Date.now()-first;
  browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});const page=await browser.newPage({viewport:{width:1366,height:950},acceptDownloads:true,reducedMotion:'reduce'});
  await page.goto(url+'/admin/');await page.locator('#token').fill(token);await page.locator('#login-button').click();await page.waitForFunction(()=>document.getElementById('chats').textContent.includes('初始备注'));await page.locator('#chats button').click();
  const changed=Date.now();c.contactProfiles['wa:'+chatId].note='保存后自动上传且8787自动显示';c.contactProfiles['wa:'+chatId].updatedAt=Date.now();c.queueRemoteChanges();
  await until(async()=>{const r=await post('/admin/api/customer',{accountId,chatId});return r.customer.profile.note.includes('自动上传');});const uploadMs=Date.now()-changed;
  await page.waitForFunction(()=>document.getElementById('customer-profile').textContent.includes('保存后自动上传且8787自动显示'),{},{timeout:12000});const visibleMs=Date.now()-changed;
  dom=new JSDOM('<body><div id="main"><header><span data-testid="conversation-info-header-chat-title">SAMPLE</span></header><div class="message-in" data-id="native-1"><div data-testid="msg-container"><span data-testid="selectable-text">第一条已加载消息</span></div></div></div><div id="host"></div></body>',{url:'https://web.whatsapp.com/',runScripts:'outside-only'});
  const w=dom.window;w.chrome={storage:{local:{get:async defaults=>defaults,set:async()=>{}}}};w.eval(fs.readFileSync(path.join(ext,'chat-export.js'),'utf8'));const shadow=w.document.getElementById('host').attachShadow({mode:'open'});
  const exporter=w.ShardXChatExporter.create({shadow,currentConversation:()=>({key:'wa:'+chatId,name:'SAMPLE'}),remoteReady:()=>true,remoteIdentity:async()=>({accountId,chatId,name:'SAMPLE'}),remoteAccount:()=>accountId,remoteRequest:async message=>({ok:true,...await worker.handleSyncMessage(message)})});
  assert.equal(exporter.settings().backup.intervalSeconds,5);assert.equal(exporter.settings().backup.autoBackup,true);
  const autoErrors=[];timer=setInterval(()=>exporter.autoBackup().catch(e=>autoErrors.push(e.message)),1000);
  await until(async()=>(await post('/admin/api/messages',{accountId,chatId})).total===1);
  const newMessageAt=Date.now();w.document.getElementById('main').insertAdjacentHTML('beforeend','<div class="message-in" data-id="native-2"><div data-testid="msg-container"><span data-testid="selectable-text">第二条自动备份消息</span></div></div>');
  await until(async()=>(await post('/admin/api/messages',{accountId,chatId})).total===2,9000);const newMessageMs=Date.now()-newMessageAt;
  await page.waitForFunction(()=>document.getElementById('customer-profile').textContent.includes('Docker已备份消息数2 条'),{},{timeout:12000});const messageVisibleMs=Date.now()-newMessageAt;
  assert.deepEqual(autoErrors,[]);assert.ok(firstMs>=190 && firstMs<3000);assert.ok(uploadMs<3000);assert.ok(visibleMs<12000);assert.ok(newMessageMs>=4000 && newMessageMs<9000);
  await page.screenshot({path:path.join(out,'automatic-update.png'),fullPage:true});
  const result={environment:'isolated localhost Docker + synthetic WhatsApp DOM + production extension modules',version:(await (await fetch(url+'/health')).json()).version,firstProfileMs:firstMs,changedProfileUploadMs:uploadMs,changedProfileVisibleMs:visibleMs,newLoadedMessageUploadMs:newMessageMs,newLoadedMessageVisibleMs:messageVisibleMs,autoErrors,events};
  fs.writeFileSync(path.join(out,'latency-results.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({...result,events:events.length},null,2));
 }finally{clearInterval(timer);if(dom)dom.window.close();if(browser)await browser.close();docker('stop',cid);}
})().catch(error=>{console.error(error);process.exitCode=1;});
