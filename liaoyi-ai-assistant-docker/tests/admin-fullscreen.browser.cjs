const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');

const root=__dirname.replace(/\/tests$/,'');
const image=process.env.ADMIN_TEST_IMAGE || 'liaoyi-ai-assistant-docker-liaoyi-cache';
const token='test-only-fullscreen-token-1234567890';
const accountId='8613800001001@c.us';
const chatId='5215500010001@c.us';
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();

(async()=>{
  const keepAlive=setInterval(()=>{},1000);
  let container,browser;
  try{
    const args=['run','--rm','-d','-p','127.0.0.1::8787','-e','CACHE_API_TOKEN='+token,'-e','DB_PATH=/tmp/fullscreen.db','-e','WORKSPACE_ID=SAMPLE','-v',root+'/admin:/app/admin:ro'];
    container=docker(...args,image);
    const url='http://'+docker('port',container,'8787/tcp');
    let healthy=false;
    for(let i=0;i<100;i++){
      try{if((await fetch(url+'/health',{signal:AbortSignal.timeout(1000)})).ok){healthy=true;break;}}catch{}
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    assert.equal(healthy,true,'test service health check timed out');
    const messages=Array.from({length:102},(_,i)=>({id:'m'+i,direction:i%2?'outgoing':'incoming',text:'SAMPLE 聊天正文 '+i,time:'2026/10/21 10:30'}));
    for(let offset=0;offset<messages.length;offset+=100){
      const response=await fetch(url+'/v1/chats/backup',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({accountId,chatId,name:'SAMPLE 聊天记录',capturedAt:Date.now(),messages:messages.slice(offset,offset+100)}),signal:AbortSignal.timeout(5000)});
      assert.equal(response.ok,true,await response.text());
    }

    browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
    const page=await browser.newPage({viewport:{width:1440,height:950}});
    page.setDefaultTimeout(5000);
    await page.goto(url+'/admin/');
    await page.getByLabel('访问令牌',{exact:true}).fill(token);
    await page.locator('#login-button').click();
    await page.waitForFunction(()=>document.getElementById('read-count').textContent==='100 / 102 条');
    await page.locator(`[data-chat="${chatId}"]`).click();
    await page.waitForFunction(()=>!document.getElementById('profile-panel').hidden);
    await page.locator('#open-messages').click();

    const toggle=page.locator('#messages-fullscreen-toggle');
    await toggle.click();
    assert.equal(await page.locator('#console>.sidebar').isVisible(),false);
    let box=await page.locator('#messages').boundingBox();
    assert.ok(box.height>600 && box.y+box.height<=950,JSON.stringify(box));
    assert.equal(await page.locator('#messages .message').count(),100);
    await page.screenshot({path:'/tmp/niuniu-chat-fullscreen-desktop.png',fullPage:true});
    await toggle.click();
    assert.equal(await page.locator('#console>.sidebar').isVisible(),true);
    assert.equal(await page.locator('#messages .message').count(),100);

    await page.setViewportSize({width:390,height:844});
    await toggle.click();
    assert.equal(await page.locator('#console>.sidebar').isVisible(),false);
    box=await page.locator('#messages').boundingBox();
    assert.ok(box.height>300 && box.y+box.height<=844,JSON.stringify(box));
    assert.equal(await page.locator('#messages .message').count(),100);
    await page.screenshot({path:'/tmp/niuniu-chat-fullscreen-mobile.png',fullPage:true});
    await toggle.click();

    console.log('Fullscreen chat view passed at 1440x950 and 390x844; all 100 loaded messages remained present.');
  }finally{
    if(browser)await browser.close();
    if(container)docker('stop',container);
    clearInterval(keepAlive);
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
