// Public, standalone acceptance: real Docker HTTP service + Chrome; synthetic data only.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const out=process.env.ADMIN_TEST_ARTIFACTS || path.resolve(root,'../artifacts/admin-flow-20261018');
fs.mkdirSync(out,{recursive:true});
const token='test-only-niuniu-flow-token-1234567890';
const owners=['8613800001001@c.us','8613800001002@c.us','8613800001003@c.us'];
const chat='5215500010001@c.us',only='5215500010009@c.us';
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
const passed=[],errors=[];
async function run(baseline,browser){
 const dir=baseline?path.join(out,'baseline'):root;
 const args=['run','--rm','-d','-p','127.0.0.1::8787','-e','CACHE_API_TOKEN='+token,'-e','DB_PATH=/tmp/flow.db','-e','WORKSPACE_ID=SAMPLE'];
 for(const rel of ['admin','server.js','admin-store.js','store.js','runtime-config.js','translation.js','proxy.js'])args.push('-v',path.join(dir,rel)+':/app/'+rel+':ro');
 const cid=docker(...args,process.env.ADMIN_TEST_IMAGE || 'niuniu-admin:'+require('../package.json').version);
 let context;
 try{
  const url='http://'+docker('port',cid,'8787/tcp');
  for(let n=0;n<100;n++){try{if((await fetch(url+'/health')).ok)break;}catch{}await new Promise(r=>setTimeout(r,60));}
  const post=async(route,body,auth=token)=>{const res=await fetch(url+route,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+auth},body:JSON.stringify(body)});const data=await res.json();assert.equal(res.ok,true,JSON.stringify(data));return data;};
  for(const [n,accountId] of owners.entries()){
   const backup={accountId,chatId:chat,name:n===0?'Sofía García':'客户 '+(n+1),capturedAt:Date.now(),messages:Array.from({length:n===0?102:2},(_,i)=>({id:'m'+i,direction:i%2?'outgoing':'incoming',text:(n===0?'Hola, me gustaría conocer los detalles.':'账号 '+(n+1)+' 专属消息')+' '+i,sender:n===0?'Sofía':'客户',time:'2026/10/18 10:30',translations:[{label:'中文译文',text:'我想了解产品详情。'}]}))};
   for(let offset=0;offset<backup.messages.length;offset+=100)await post('/v1/chats/backup',{...backup,messages:backup.messages.slice(offset,offset+100)});
   await post('/v1/chats/backup',{accountId,chatId:'5215500010002@c.us',name:'Mateo López',capturedAt:Date.now(),messages:[{id:'b1',text:'可以安排周五发货吗？',direction:'incoming'}]});
   await post('/v1/sync/push',{accountId,changes:[{key:'contact:'+chat,baseRevision:0,value:{name:n===2?'Sofía 资料名称':'Sofía García',note:'SAMPLE 客户备注：关注新系列产品与墨西哥配送。',stage:'跟进中',intent:'高意向',source:'WhatsApp 咨询',important:true,tagIds:['priority']}},{key:'tag:priority',baseRevision:0,value:{name:'重点跟进'}}]});
  }
  await post('/v1/sync/push',{accountId:owners[0],changes:[{key:'contact:'+only,baseRevision:0,value:{name:'只有客户资料',note:'没有聊天也能查阅和导出。',stage:'新客户'}}]});
  context=await browser.newContext({viewport:{width:1440,height:950},acceptDownloads:true,reducedMotion:'reduce'});
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.goto(url+'/admin/');await page.getByLabel('访问令牌',{exact:true}).fill(token);await page.locator('#login-button').click();
  await page.waitForFunction(()=>document.getElementById('read-count').textContent==='100 / 102 条');
  if(baseline){
   await page.screenshot({path:path.join(out,'before-desktop.png'),fullPage:true});
   await page.locator(`[data-account="${owners[1]}"]`).click();await page.waitForFunction(owner=>document.getElementById('owner-id').textContent===owner,owners[1]);
   await page.locator('#refresh').click();await page.waitForFunction(owner=>document.getElementById('owner-id').textContent===owner,owners[0]);
   passed.push('BASELINE reproduced: refresh changed selected account back to first');
   assert.equal(await page.locator('.section-nav a[href^="#"]').count(),4);
   passed.push('BASELINE reproduced: four navigation items are document anchors');
   await page.route('**/admin/api/messages',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({ok:false,error:'SAMPLE 消息暂不可读'})}));
   await page.locator('#customer-kind').selectOption('profile-only');await page.waitForFunction(()=>document.getElementById('status').textContent.includes('SAMPLE 消息暂不可读'));
   assert.equal(await page.locator('#customer-profile').textContent(),'');
   passed.push('BASELINE reproduced: failed messages request hides otherwise valid profile');return;
  }
  assert.equal((await (await fetch(url+'/health')).json()).version,require('../package.json').version);
  assert.equal(await page.locator('#stat-customers').textContent(),'4');assert.equal(await page.locator('#stat-chats').textContent(),'6');
  assert.equal(await page.locator('#main-nav a').count(),3);assert.equal(await page.locator('#reader').isVisible(),false);
  assert.equal(await page.locator('#workbench').getAttribute('data-view'),'customers');
  await page.screenshot({path:path.join(out,'customers-desktop.png'),fullPage:true});
  passed.push('Correct global customer/conversation counts; actual customers view uses full directory');
  await page.locator(`[data-chat="${chat}"]`).click();await page.waitForFunction(()=>document.getElementById('customer-profile').textContent.includes('SAMPLE 客户备注'));
  assert.equal(await page.locator('#profile-panel').isVisible(),true);assert.equal(await page.locator('#messages-panel').isVisible(),false);
  const profile=await page.locator('#customer-profile').textContent();assert.match(profile,/跟进中/);assert.match(profile,/高意向/);
  assert.ok(await page.locator('.profile-identity').count()>=1);
  assert.equal(await page.locator('.profile-identity[open]').count(),0);
  await page.screenshot({path:path.join(out,'profile-desktop.png'),fullPage:true});
  await page.locator('#open-messages').click();assert.equal(await page.locator('#messages-panel').isVisible(),true);assert.equal(await page.locator('#profile-panel').isVisible(),false);
  assert.equal(await page.locator('#main-nav [aria-current="page"]').getAttribute('href'),'#messages');
  const box=await page.locator('#messages').boundingBox();assert.ok(box.height>180 && box.y+box.height<=950,JSON.stringify(box));
  await page.screenshot({path:path.join(out,'messages-desktop.png'),fullPage:true});
  passed.push('Profile and messages are separate panels; chat reading area stays inside viewport');
  await page.locator('#messages-fullscreen-toggle').click();
  assert.equal(await page.locator('#console>.sidebar').isVisible(),false,'fullscreen hides the account sidebar instead of stacking it above chat data');
  const fullscreenMessages=await page.locator('#messages').boundingBox();
  assert.ok(fullscreenMessages.height>600,JSON.stringify(fullscreenMessages));
  assert.equal(await page.locator('#messages .message').count(),100,'fullscreen keeps every loaded chat record');
  await page.screenshot({path:path.join(out,'messages-fullscreen-desktop.png'),fullPage:true});
  await page.locator('#messages-fullscreen-toggle').click();
  assert.equal(await page.locator('#console>.sidebar').isVisible(),true);
  assert.equal(await page.locator('#messages .message').count(),100);
  passed.push('Fullscreen gives the entire viewport to the chat data area and preserves loaded messages');
  await page.locator('#message-query').fill('101');await page.locator('#message-form button[type="submit"]').click();await page.waitForFunction(()=>document.getElementById('read-count').textContent==='1 / 1 条');
  await page.locator('#refresh').click();await page.waitForFunction(()=>!document.getElementById('refresh').disabled);
  assert.equal(await page.locator('#message-query').inputValue(),'101');assert.equal(await page.locator('#read-count').textContent(),'1 / 1 条');
  passed.push('Refresh preserves applied message keyword and selected customer');
  await page.locator('#chat-export').click();assert.equal(await page.locator('#export-panel').isVisible(),true);assert.match(await page.locator('#export-message-scope').textContent(),/101/);
  const downloadEvent=page.waitForEvent('download');await page.locator('#export-json').click();const download=await downloadEvent;await download.saveAs(path.join(out,'filtered-chat.json'));
  const exported=JSON.parse(fs.readFileSync(path.join(out,'filtered-chat.json'),'utf8'));assert.equal(exported.messageCount,1);assert.equal(exported.filters.query,'101');assert.equal(exported.ownerAccountId,owners[0]);
  await page.screenshot({path:path.join(out,'export-desktop.png'),fullPage:true});passed.push('Export has explicit scope and exports exactly matching messages');
  await page.locator(`[data-account="${owners[1]}"]`).click();await page.waitForFunction(owner=>document.getElementById('owner-id').textContent===owner && document.getElementById('read-count').textContent==='2 / 2 条',owners[1]);
  await page.locator('#refresh').click();await page.waitForFunction(()=>!document.getElementById('refresh').disabled);
  assert.equal(await page.locator('#owner-id').textContent(),owners[1]);assert.equal(await page.locator('#customer-id').textContent(),chat);assert.equal(await page.locator('#workbench').getAttribute('data-view'),'export');passed.push('Refresh retains second account, selected customer, export view');
  await page.locator(`[data-account="${owners[0]}"]`).click();await page.waitForFunction(()=>document.getElementById('read-count').textContent==='100 / 102 条');
  await page.locator('a[data-view="customers"]').click();await page.locator('#customer-kind').selectOption('profile-only');await page.waitForFunction(()=>document.getElementById('read-count').textContent==='0 / 0 条');
  await page.locator(`[data-chat="${only}"]`).click();await page.waitForFunction(()=>document.getElementById('profile-summary').textContent==='仅客户资料');
  await page.locator('#open-export').click();assert.equal(await page.locator('#export-json').isDisabled(),true);
  const profileEvent=page.waitForEvent('download');await page.locator('#export-profile-json').click();const pd=await profileEvent;await pd.saveAs(path.join(out,'profile-only.json'));const pData=JSON.parse(fs.readFileSync(path.join(out,'profile-only.json'),'utf8'));assert.equal(pData.profile.name,'只有客户资料');assert.equal(pData.customerJid,only);
  await page.locator('#refresh').click();await page.waitForFunction(()=>!document.getElementById('refresh').disabled);assert.equal(await page.locator('#customer-kind').inputValue(),'profile-only');assert.equal(await page.locator('#customer-id').textContent(),only);
  passed.push('Profile-only customer export works; empty chat export disabled; refresh preserves customer filter');
  await page.locator('a[data-view="customers"]').click();await page.locator('#clear-customer-filters').click();await page.waitForFunction(()=>document.getElementById('chats').querySelectorAll('button').length===3);
  await page.route('**/admin/api/messages',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({ok:false,error:'SAMPLE 消息暂不可读'})}));
  await page.locator(`[data-chat="${only}"]`).click();await page.waitForFunction(()=>document.getElementById('customer-profile').textContent.includes('没有聊天也能查阅和导出'));
  await page.waitForFunction(()=>!document.getElementById('messages-retry').hidden);assert.equal(await page.locator('#export-profile-json').isDisabled(),false);
  await page.locator('#open-messages').click();await page.waitForFunction(()=>!document.getElementById('messages-retry').hidden);await page.unroute('**/admin/api/messages');await page.locator('#messages-retry').click();await page.waitForFunction(()=>document.getElementById('read-count').textContent==='0 / 0 条');
  passed.push('Message failure does not block independent customer profile/export; retry recovers');
  await page.locator('a[data-view="customers"]').click();
  const changes=Array.from({length:105},(_,i)=>({key:'contact:'+(6215500000000+i)+'@c.us',baseRevision:0,value:{name:'分页客户 '+(i+1),stage:'待联系'}}));
  for(let offset=0;offset<changes.length;offset+=100)await post('/v1/sync/push',{accountId:owners[0],changes:changes.slice(offset,offset+100)});
  await page.locator('#refresh').click();await page.waitForFunction(()=>!document.getElementById('refresh').disabled);await page.locator('#more-chats').click();await page.waitForFunction(()=>document.querySelectorAll('#chats button').length===108);
  await page.locator('[data-chat="6215500000104@c.us"]').click();await page.waitForFunction(()=>document.getElementById('customer-id').textContent==='6215500000104@c.us');
  await page.locator('#refresh').click();await page.waitForFunction(()=>!document.getElementById('refresh').disabled);assert.equal(await page.locator('#customer-id').textContent(),'6215500000104@c.us');passed.push('Refresh retains customer selected on second directory page');
  await page.locator('#close-detail').click();
  for(const width of [1366,1024,768,390,320]){
   await page.setViewportSize({width,height:width<701?844:900});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'page overflow at '+width);
   if(width<701){await page.locator('#account-toggle').click();await page.locator('a[data-view="customers"]').click();}
   await page.locator(`#chats [data-chat="${chat}"]`).click();await page.waitForFunction(()=>document.getElementById('customer-id').textContent==='5215500010001@c.us');
   assert.equal(await page.locator('#profile-panel').isVisible(),true);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'profile overflow at '+width);
   await page.locator('#open-messages').click();assert.equal(await page.locator('#messages-panel').isVisible(),true);
   const mb=await page.locator('#messages').boundingBox();assert.ok(mb.height>=100,'message area at '+width+': '+JSON.stringify(mb));
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'messages overflow at '+width);
   await page.screenshot({path:path.join(out,'messages-'+width+'.png'),fullPage:true});await page.locator('#close-detail').click();
   if(width<701){await page.locator('#account-toggle').click();await page.locator('a[data-view="customers"]').click();}
   else await page.locator('a[data-view="customers"]').click();
  }
  passed.push('1366/1024/768/390/320 widths: profile, chat, return-to-list, no page overflow');
  await page.locator('#account-toggle').click();await page.locator(`[data-account="${owners[1]}"]`).click();await page.waitForFunction(owner=>document.getElementById('owner-id').textContent===owner,owners[1]);assert.equal(await page.locator('#accounts-panel').getAttribute('data-open'),'false');
  passed.push('Mobile account menu closes after switching; current account remains visible');
  await page.locator('#logout').click();assert.equal(await page.locator('#login').isVisible(),true);assert.equal(await page.locator('#token').inputValue(),'');assert.equal(await page.locator('#customer-profile').textContent(),'');
  assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);passed.push('Logout clears data/token; no browser storage persists authentication');
 }finally{if(context)await context.close();docker('stop',cid);}
}
(async()=>{let browser;try{browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});if(fs.existsSync(path.join(out,'baseline/admin/index.html')))await run(true,browser);await run(false,browser);assert.deepEqual(errors,[]);console.log(passed.join('\n'));fs.writeFileSync(path.join(out,'acceptance-results.json'),JSON.stringify({passed,errors},null,2));}finally{if(browser)await browser.close();}})().catch(e=>{console.error(e);fs.writeFileSync(path.join(out,'failure.json'),JSON.stringify({passed,error:e.stack},null,2));process.exitCode=1;});
