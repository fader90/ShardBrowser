// Real local preview acceptance test. Uses only the explicitly marked DEMO workspace.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');
const url=process.env.ADMIN_PREVIEW_URL || 'http://127.0.0.1:18787';
const plugin='local-preview-plugin-token-20261030',admin='local-preview-admin-token-20261030';
const accountId='900000000001@c.us',chatId='5215500010001@c.us';
const out=path.resolve(__dirname,'../../artifacts/admin-private-preview');
async function post(route,body,token=admin){
  const response=await fetch(url+route,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
  const data=await response.json();assert.equal(response.ok,true,JSON.stringify(data));return data;
}
(async()=>{
  const keepAlive=setInterval(()=>{},1000);let browser;
  try{
    assert.equal((await post('/admin/api/overview',{})).workspace,'DEMO','preview must use isolated demo data');
    for(const [index,owner] of [accountId,'900000000002@c.us'].entries()){
      await post('/v1/chats/backup',{accountId:owner,chatId,name:'演示客户 · Sofía',capturedAt:Date.now(),messages:[{id:'demo-1',direction:'incoming',text:'Hola, quisiera conocer los detalles.',time:'10:30'},{id:'demo-2',direction:'outgoing',text:'您好，请问您想了解哪些信息？',time:'10:31'}]},plugin);
      const existing=await post('/v1/sync/pull',{accountId:owner},plugin);
      if(!existing.records.some(r=>r.key==='contact:'+chatId))await post('/v1/sync/push',{accountId:owner,changes:[{key:'contact:'+chatId,baseRevision:0,value:{name:'演示客户 · Sofía',note:'插件同步备注：咨询产品详情',stage:'跟进中',intent:'待确认',source:'WhatsApp',tagIds:[]}}]},plugin);
    }
    browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
    const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(url+'/admin/');await page.getByLabel('访问令牌',{exact:true}).fill(admin);await page.locator('#login-button').click();
    await page.locator(`[data-account="${accountId}"]`).waitFor();
    async function assertEditInside(){
      const card=page.locator('.account-card').first(),main=await card.locator('.list-button').boundingBox(),edit=await card.locator('.account-note-edit').boundingBox();
      assert.ok(edit.x>=main.x && edit.y>=main.y && edit.x+edit.width<=main.x+main.width && edit.y+edit.height<=main.y+main.height,'edit button must stay inside account card');
      assert.ok(edit.x>main.x+main.width/2 && edit.y<main.y+12,'edit button belongs in the top right');
      assert.equal(await card.locator('.account-note-edit button').count(),0);
    }
    await assertEditInside();
    await page.screenshot({path:path.join(out,'account-edit-inside-desktop.png'),fullPage:true});
    await page.locator('.account-card').nth(1).getByRole('button',{name:/编辑备注/}).click();
    assert.match(await page.locator('#private-editor-scope').textContent(),/900000000002/);
    assert.equal(await page.locator(`[data-account="${accountId}"]`).getAttribute('aria-current'),'true','editing another account must not switch current account');
    await page.locator('#private-editor-cancel').click();
    await page.locator('.account-card').first().getByRole('button',{name:/编辑备注/}).click();
    await page.locator('#private-editor').getByLabel('后台账号备注',{exact:true}).fill('演示账号 · 墨西哥团队 / 负责人小林');
    await page.screenshot({path:path.join(out,'account-note-desktop.png'),fullPage:true});
    await page.locator('#private-editor-save').click();await page.locator('#private-editor').waitFor({state:'hidden'});
    await page.locator(`[data-chat="${chatId}"]`).click();await page.locator('#edit-customer-private').click();
    await page.locator('#private-editor').getByLabel('客户姓名',{exact:true}).fill('Sofía · 后台内部称呼');
    await page.locator('#private-editor').getByLabel('联系电话',{exact:true}).fill('+52 155 0001 0001');
    await page.locator('#private-editor').getByLabel('阶段',{exact:true}).fill('主管复核');
    await page.locator('#private-editor').getByLabel('意向',{exact:true}).fill('重点跟进');
    await page.locator('#private-editor').getByLabel('来源',{exact:true}).fill('内部转交');
    await page.locator('#private-editor').getByLabel('标签（用顿号分隔）',{exact:true}).fill('重点、需回访');
    await page.locator('#private-editor').getByLabel('后台客户备注',{exact:true}).fill('仅供管理团队查看：下次联系前先确认配送安排。');
    await page.locator('#private-editor').getByLabel('重点客户',{exact:true}).check();
    await page.screenshot({path:path.join(out,'customer-private-editor-desktop.png'),fullPage:true});
    await page.locator('#private-editor-save').click();await page.locator('#private-editor').waitFor({state:'hidden'});
    assert.match(await page.locator('.private-profile').textContent(),/主管复核/);
    await page.reload();await page.locator(`[data-chat="${chatId}"]`).waitFor();await page.locator(`[data-chat="${chatId}"]`).click();
    await page.waitForFunction(()=>document.querySelector('.private-profile')?.textContent.includes('主管复核'));
    assert.match(await page.locator('#accounts').textContent(),/负责人小林/);
    assert.match(await page.locator('#customer-profile').textContent(),/插件同步备注：咨询产品详情/);
    await page.screenshot({path:path.join(out,'customer-private-desktop.png'),fullPage:true});
    await page.locator('#edit-customer-private').click();await page.locator('#private-editor').getByLabel('客户姓名',{exact:true}).fill('不保存的草稿');await page.keyboard.press('Escape');
    assert.equal(await page.locator('#private-editor').isVisible(),false);
    assert.equal(await page.locator('#reader').isVisible(),true,'Escape in private dialog must not close customer details');
    await page.setViewportSize({width:390,height:844});await page.locator('#edit-customer-private').click();
    assert.equal(await page.locator('#private-editor').getByLabel('客户姓名',{exact:true}).inputValue(),'Sofía · 后台内部称呼');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await page.screenshot({path:path.join(out,'customer-private-editor-mobile.png'),fullPage:true});
    await page.locator('#private-editor-cancel').click();
    await page.locator('#close-detail').click();await page.locator('#account-toggle').click();
    await assertEditInside();
    await page.screenshot({path:path.join(out,'account-edit-inside-mobile.png'),fullPage:true});
    for(const [route,body] of [['/v1/sync/pull',{accountId}],['/v1/chats/messages',{accountId,chatId}]])assert.doesNotMatch(JSON.stringify(await post(route,body,plugin)),/负责人小林|主管复核|仅供管理团队/);
    assert.deepEqual(errors,[]);
    console.log('PASS: account note + private customer edit/save/reload/cancel; plugin data unchanged; desktop 1440x1000 and mobile 390x844; no browser errors.');
  }finally{if(browser)await browser.close();clearInterval(keepAlive);}
})().catch(error=>{console.error(error);process.exitCode=1;});
