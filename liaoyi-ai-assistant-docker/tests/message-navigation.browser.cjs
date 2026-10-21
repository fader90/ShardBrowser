// Real HTTP + Chrome regression for hidden preloads, exact message jumps and pagination.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const net=require('node:net');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const token='sample-message-navigation-token-1234567890';
const accountId='5215500000001@c.us',chatId='5215500000002@c.us',shortChat='5215500000003@c.us';

test('打开记录定位最新消息，上下10/20/30条精确跳转、跨页和移动布局',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'niuniu-message-navigation-'));
  fs.writeFileSync(path.join(dir,'runtime.json'),'{}');
  const listener=net.createServer();await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve));
  const port=listener.address().port;await new Promise(resolve=>listener.close(resolve));
  const url='http://127.0.0.1:'+port;
  const child=spawn(process.execPath,['server.js'],{cwd:root,env:{...process.env,PORT:String(port),DB_PATH:path.join(dir,'db.sqlite'),RUNTIME_CONFIG_PATH:path.join(dir,'runtime.json'),RUNTIME_MODEL_CONFIG_PATH:path.join(dir,'.env'),CACHE_API_TOKEN:token,BACKUP_ADMIN_TOKEN:token,WORKSPACE_ID:'SAMPLE'},stdio:'ignore'});
  t.after(async()=>{if(child.exitCode===null){const ended=once(child,'exit');child.kill('SIGTERM');await ended;}fs.rmSync(dir,{recursive:true,force:true});});
  for(let i=0;i<100;i++){try{if((await fetch(url+'/health')).ok)break;}catch{}await new Promise(r=>setTimeout(r,30));}
  const post=async(route,body)=>{const res=await fetch(url+route,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(body)});assert.equal(res.ok,true,await res.text());};
  for(const [id,count] of [[chatId,235],[shortChat,32]]){
    const messages=Array.from({length:count},(_,i)=>({id:'m'+i,text:'SAMPLE 消息 '+i+'：'+('不同高度的测试正文。'.repeat(i%5+1)),direction:i%2?'outgoing':'incoming',time:'2026/10/20 10:30',originalText:i%3?'':'SAMPLE 输入原文',translations:i%4?[]:[{label:'译文',text:'SAMPLE 翻译内容'}]}));
    for(let offset=0;offset<count;offset+=100)await post('/v1/chats/backup',{accountId,chatId:id,name:id===chatId?'SAMPLE 长会话':'SAMPLE 短会话',capturedAt:Date.now(),messages:messages.slice(offset,offset+100)});
  }
  const browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:'reduce'}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(url+'/admin/');await page.locator('#token').fill(token);await page.locator('#login-button').click();
  await page.waitForFunction(()=>document.querySelector('#read-count').textContent.includes(' / '));
  await page.locator(`[data-chat="${chatId}"]`).click();
  await page.waitForFunction(()=>document.querySelector('#read-count').textContent==='100 / 235 条');
  assert.equal(await page.locator('#messages .message').last().getAttribute('data-message-id'),'m99','客户页预读的是旧页');
  const latest=async expected=>{
    await page.waitForFunction(id=>{const box=document.querySelector('#messages');return box.lastElementChild?.dataset.messageId===id && box.scrollHeight-box.clientHeight-box.scrollTop<2 && !document.querySelector('[data-message-jump="-10"]').disabled;},expected);
  };
  await page.locator('#open-messages').click();await latest('m234');
  assert.equal(await page.locator('#messages .message').first().getAttribute('data-message-id'),'m135');
  const firstVisible=()=>page.evaluate(()=>{const box=document.querySelector('#messages'),top=box.getBoundingClientRect().top+box.clientTop;return [...box.querySelectorAll('.message')].find(item=>item.getBoundingClientRect().bottom>top+1)?.dataset.messageId;});
  const align=async id=>page.evaluate(id=>{const box=document.querySelector('#messages'),item=[...box.children].find(item=>item.dataset.messageId===id);box.scrollTop+=item.getBoundingClientRect().top-box.getBoundingClientRect().top-box.clientTop;box.dispatchEvent(new Event('scroll'));},id);
  const jump=async(delta,expected)=>{await page.locator(`[data-message-jump="${delta}"]`).click();await page.waitForFunction(id=>{const box=document.querySelector('#messages'),top=box.getBoundingClientRect().top+box.clientTop;return [...box.querySelectorAll('.message')].find(item=>item.getBoundingClientRect().bottom>top+1)?.dataset.messageId===id && !document.querySelector('[data-message-jump="-10"]').disabled;},expected);};
  await align('m185');
  for(const count of [10,20,30]){await jump(-count,'m'+(185-count));await jump(count,'m185');}
  await align('m140');await jump(-30,'m110');
  assert.equal(await page.locator('#read-count').textContent(),'200 / 235 条');
  await align('m40');await jump(-30,'m10');
  assert.equal(await page.locator('#read-count').textContent(),'235 / 235 条');
  await jump(-30,'m0');await jump(30,'m30');
  // A page refresh preserving >100 loaded messages must keep chronological order.
  await page.locator('#refresh').click();await latest('m234');
  assert.deepEqual(await page.locator('#messages .message').evaluateAll(items=>items.map(item=>item.dataset.messageId)),Array.from({length:235},(_,i)=>'m'+i));
  await page.locator('#messages-scroll-toggle').click();await page.waitForFunction(()=>document.querySelector('#messages').scrollTop<2);
  await page.locator('#messages-scroll-toggle').click();await latest('m234');
  await align('m150');await page.locator('#chat-profile').click();await page.locator('#open-messages').click();await latest('m234');
  await page.locator('#quick-customer').selectOption(shortChat);await latest('m31');
  await jump(-30,'m0');await page.locator('#messages-scroll-toggle').click();await latest('m31');
  for(const width of [1440,768,390,320]){
    await page.setViewportSize({width,height:width<701?900:1000});
    // Reopening also checks positioning after a hidden panel becomes visible.
    await page.locator('#chat-export').click();await page.locator('.top-nav [data-view="messages"]').click();await latest('m31');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'页面不能横向溢出 '+width);
    const box=await page.locator('#messages').boundingBox();assert.ok(box.height>=100,JSON.stringify(box));
    for(const delta of [-10,-20,-30,10,20,30])await page.locator(`[data-message-jump="${delta}"]`).scrollIntoViewIfNeeded();
    if(process.env.ADMIN_TEST_ARTIFACTS){fs.mkdirSync(process.env.ADMIN_TEST_ARTIFACTS,{recursive:true});await page.screenshot({path:path.join(process.env.ADMIN_TEST_ARTIFACTS,'message-navigation-'+width+'.png'),fullPage:true});}
  }
  assert.deepEqual(errors,[]);
});
