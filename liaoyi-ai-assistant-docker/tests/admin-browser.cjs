// Standalone browser smoke test. Creates and removes its own Docker container and SAMPLE database.
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');
const token='test-only-browser-admin-token-1234567890';
const image=process.env.ADMIN_TEST_IMAGE || 'liaoyi-ai-assistant-docker-liaoyi-cache';
const out=path.resolve(__dirname,'../../artifacts/admin-console');
const command=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
(async()=>{
  fs.mkdirSync(out,{recursive:true});
  const cid=command('run','--rm','-d','-p','127.0.0.1::8787','-e','CACHE_API_TOKEN='+token,'-e','DB_PATH=/tmp/admin-browser.db','-e','WORKSPACE_ID=SAMPLE',image);
  let browser;
  try {
    const address=command('port',cid,'8787/tcp'),url='http://'+address;
    for(let i=0;i<100;i++){try{if((await fetch(url+'/health')).ok)break;}catch{}await new Promise(r=>setTimeout(r,50));}
    assert.equal((await (await fetch(url+'/health')).json()).version,require('../package.json').version);
    assert.equal((await fetch(url+'/',{redirect:'manual'})).headers.get('location'),'/admin/');
    async function post(route,body){const r=await fetch(url+route,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(body)});const value=await r.json();assert.equal(r.ok,true,JSON.stringify(value));return value;}
    const owners=['8613800001001@c.us','8613800001002@c.us','8613800001003@c.us'];
    const chat='5215500010001@c.us';
    for(const [index,accountId] of owners.entries()){
      await post('/v1/chats/backup',{accountId,chatId:chat,name:index===0?'SAMPLE · Sofía García':'SAMPLE · 客户 '+(index+1),capturedAt:Date.now(),messages:[
        {id:'m1',direction:'incoming',sender:'Sofía',time:'2026/10/17 10:32',text:index===0?'Hola, me gustaría conocer los detalles del producto. ¿Tienen envío a México?':'SAMPLE · 账号 '+(index+1)+' 的备份正文',translations:[{label:'中文译文',text:'你好，我想了解产品的详细信息。你们可以发货到墨西哥吗？'}],contextNote:'客户正在询问产品详情与物流范围，可确认需求后回复。'},
        {id:'m2',direction:'outgoing',sender:'我',time:'2026/10/17 10:34',text:'¡Hola, Sofía! Sí, hacemos envíos a México. ¿Qué producto te interesa?',originalText:'你好，Sofía！我们可以寄往墨西哥。你对哪款产品感兴趣？'},
        {id:'m3',direction:'incoming',sender:'Sofía',time:'2026/10/17 10:36',text:'Perfecto. Me interesa el catálogo de la nueva colección.',translations:[{label:'中文译文',text:'太好了，我对新系列的产品目录感兴趣。'}]},
      ]});
      await post('/v1/chats/backup',{accountId,chatId:'5215500010002@c.us',name:'SAMPLE · Mateo López',capturedAt:Date.now(),messages:[{id:'other',text:'SAMPLE · 待确认的发货安排',direction:'incoming'}]});
      await post('/v1/sync/push',{accountId,changes:[{key:'contact:'+chat,baseRevision:0,value:{name:index===2?'SAMPLE · 客户资料旧名称':'SAMPLE · Sofía García',note:'SAMPLE 资料：关注新系列产品，询问墨西哥配送。',stage:'跟进中',intent:'高意向',source:'WhatsApp 咨询',tagIds:['priority']}},{key:'tag:priority',baseRevision:0,value:{name:'重点跟进',color:'#168c68'}}]});
      if(index===0)await post('/v1/sync/push',{accountId,changes:[{key:'contact:5215500010009@c.us',baseRevision:0,value:{name:'SAMPLE · 只有客户资料',note:'该客户尚未备份聊天。'}}]});
    }
    browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
    const context=await browser.newContext({viewport:{width:1480,height:1000},acceptDownloads:true,reducedMotion:'reduce'});
    const page=await context.newPage(),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
    await page.goto(url+'/admin/');
    await page.screenshot({path:path.join(out,'login-desktop.png'),fullPage:true});
    await page.getByLabel('访问令牌',{exact:true}).fill(token);
    await page.locator('#login-button').click();
    await page.waitForFunction(()=>document.getElementById('read-count').textContent==='3 / 3 条');
    assert.equal(await page.title(),'niuniu · 客户资料中心');
    assert.match(await page.locator('.brand').textContent(),/niuniu/);
    // 1.6.8 uses actual views: directory first, profile on explicit selection.
    assert.equal(await page.locator('.section-nav a').count(),3);
    assert.equal(await page.locator('#workbench').getAttribute('data-view'),'customers');
    assert.equal(await page.locator('#reader').isVisible(),false);
    await page.locator('#chats button').first().click();
    assert.equal(await page.locator('#profile-panel').isVisible(),true);
    assert.equal(await page.locator('#messages-panel').isVisible(),false);
    assert.equal(await page.locator('#reader-title').textContent(),'SAMPLE · Sofía García');
    assert.equal(await page.locator('#conversation-title').textContent(),'聊天记录');
    assert.equal(await page.locator('#accounts button').count(),3);
    assert.equal(await page.locator('#owner-id').textContent(),owners[0]);
    assert.match(await page.locator('#association-summary').textContent(),/仅资料 1/);
    assert.match(await page.locator('#chats').textContent(),/资料与聊天已对应/);
    await page.locator('#close-detail').click();
    await page.locator('#customer-kind').selectOption('profile-only');
    await page.waitForFunction(()=>document.getElementById('chats').textContent.includes('只有客户资料'));
    await page.locator('#chats button').first().click();
    await page.waitForFunction(()=>document.getElementById('messages').textContent.includes('尚无聊天备份'));
    await page.locator('#close-detail').click();
    await page.locator('#customer-kind').selectOption('all');
    await page.waitForFunction(()=>document.querySelectorAll('#chats button').length===3);
    await page.locator('#chats button').first().click();
    await page.waitForFunction(()=>document.getElementById('read-count').textContent==='3 / 3 条');
    await page.screenshot({path:path.join(out,'console-desktop.png'),fullPage:true});
    await page.locator('#open-export').click();
    assert.equal(await page.locator('#export-panel').isVisible(),true);
    const pendingDownload=page.waitForEvent('download');await page.locator('#export-json').click();
    const download=await pendingDownload;const saved=path.join(out,'SAMPLE-export.json');await download.saveAs(saved);
    const data=JSON.parse(fs.readFileSync(saved,'utf8'));assert.equal(data.ownerAccountId,owners[0]);assert.equal(data.messageCount,3);
    await page.locator(`[data-account="${owners[2]}"]`).click();
    await page.waitForFunction(()=>document.getElementById('chats').textContent.includes('名称有差异'));
    await page.locator('#chats button').first().click();
    await page.waitForFunction(()=>document.getElementById('association-status').textContent.includes('已按相同账号和客户 JID 对应'));
    await page.locator(`[data-account="${owners[1]}"]`).click();
    await page.waitForFunction(owner=>document.getElementById('owner-id').textContent===owner && document.getElementById('messages').textContent.includes('账号 2'),owners[1]);
    await page.locator(`[data-account="${owners[0]}"]`).click();
    await page.waitForFunction(()=>document.getElementById('messages').textContent.includes('Hola, me gustaría'));
    await page.setViewportSize({width:390,height:844});
    await page.screenshot({path:path.join(out,'console-mobile.png'),fullPage:true});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'手机布局不应横向溢出');
    await page.locator('#logout').click();await page.waitForSelector('#login',{state:'visible'});
    assert.equal(await page.locator('#token').inputValue(),'');
    assert.deepEqual(errors,[]);
    console.log('Browser smoke passed: login, all accounts, customer profile, message viewing, JSON download, account switching, mobile layout, logout.');
    console.log('SAMPLE screenshots and export: '+out);
  }finally{if(browser)await browser.close();command('stop',cid);}
})().catch(error=>{console.error(error);process.exitCode=1;});
