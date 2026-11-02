const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process'),{chromium}=require('playwright');
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
const image=process.env.ADMIN_TEST_IMAGE || 'niuniu-backup-retention:1.6.43';
const token='test-only-retention-browser-1234567890',accountId='900000000001@c.us',chatId='5215500010001@c.us';
const out=path.resolve(__dirname,'../../artifacts/backup-retention-20261102');
(async()=>{
 const alive=setInterval(()=>{},1000);let cid,browser;
 try{
  fs.mkdirSync(out,{recursive:true});cid=docker('run','--rm','-d','-p','127.0.0.1::8787','-e','CACHE_API_TOKEN='+token,'-e','WORKSPACE_ID=SAMPLE',image);
  const url='http://'+docker('port',cid,'8787/tcp');let ready=false;
  for(let i=0;i<100;i++){try{if((await fetch(url+'/health',{signal:AbortSignal.timeout(1000)})).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,50));}assert.equal(ready,true);
  const post=async(route,body)=>{const r=await fetch(url+route,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});assert.equal(r.ok,true);return r.json();};
  const now=Date.now();
  for(const [i,message] of [
   {id:'old',direction:'incoming',text:'SAMPLE · 封号前首次正文',translations:[{text:'Hola original',label:'旧译文'}],sender:'客户',time:'12:00'},
   {id:'old',direction:'incoming',text:'SAMPLE · 修改后正文',sender:'客户',time:'12:00'},
   {id:'old',direction:'unknown',text:'',attachments:[],sender:'',time:''},
   {id:'old',direction:'incoming',text:'[已撤回消息]',isRevoked:true},
   {id:'new',direction:'incoming',text:'SAMPLE · 仅新加载的消息'}
  ].entries())await post('/v1/chats/backup',{accountId,chatId,name:'SAMPLE · 封号前旧账号',capturedAt:now+i,messages:[message]});
  await post('/v1/chats/backup',{accountId:'900000000002@c.us',chatId,name:'SAMPLE · 新账号',capturedAt:now,messages:[{id:'old',direction:'incoming',text:'SAMPLE · 另一个账号的新消息'}]});
  const original=await post('/admin/api/message-history',{accountId,chatId,messageId:'old'});assert.equal(original.total,2);
  browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(url+'/admin/');await page.getByLabel('访问令牌',{exact:true}).fill(token);await page.locator('#login-button').click();
  await page.locator(`[data-chat="${chatId}"]`).click();await page.locator('#open-messages').click();
  await page.waitForFunction(()=>document.querySelector('#messages')?.textContent.includes('已备份正文仍保留'));
  assert.match(await page.locator('#messages').textContent(),/SAMPLE · 修改后正文/);
  await page.locator('.message-history summary').click();
  await page.waitForFunction(()=>document.querySelector('.message-history')?.textContent.includes('Hola original'));
  assert.match(await page.locator('.message-history').textContent(),/封号前首次正文/);
  assert.equal(await page.locator('#messages>.message').count(),2);
  assert.equal(await page.locator('#accounts [data-account]').count(),2);
  await page.locator('#messages-fullscreen-toggle').click();
  await page.screenshot({path:path.join(out,'retained-history-desktop.png'),fullPage:true});
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.screenshot({path:path.join(out,'retained-history-mobile.png'),fullPage:true});
  await page.locator('#messages-fullscreen-toggle').click();await page.setViewportSize({width:1440,height:1000});
  await page.locator('[data-account="900000000002@c.us"]').click();await page.locator(`[data-chat="${chatId}"]`).click();await page.locator('#open-messages').click();
  await page.waitForFunction(()=>document.querySelector('#messages')?.textContent.includes('另一个账号的新消息'));
  assert.doesNotMatch(await page.locator('#messages').textContent(),/封号前首次正文|修改后正文/);
  assert.equal(await page.locator('.message-history').count(),0);assert.deepEqual(errors,[]);
  console.log('PASS: old account retained; blank/revoked content preserved; pre-edit versions visible; two accounts isolated; desktop/mobile screenshots; no browser errors.');
 }finally{if(browser)await browser.close();if(cid)docker('stop',cid);clearInterval(alive);}
})().catch(e=>{console.error(e);process.exitCode=1;});
