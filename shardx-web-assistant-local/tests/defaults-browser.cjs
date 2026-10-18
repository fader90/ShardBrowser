// Runs production content + background scripts against local SAMPLE storage, without WhatsApp or provider requests.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..'),version=JSON.parse(fs.readFileSync(path.join(root,'manifest.json'),'utf8')).version;
const scripts=['sync-client.js','sync-background.js','background.js','floating-tools.js','chat-export.js','chat-export-floating.js','voice-manager.js','content.js'];
const out=path.resolve(root,'../artifacts/defaults');
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>默认配置 SAMPLE 验证</title><link rel="icon" href="data:,"><style>body{margin:0;background:#f4f7f5;font:15px sans-serif;color:#234536}#main{margin:40px;padding:24px;background:white;border-radius:12px}header{min-height:50px}h1{font-size:20px}</style><div id="main"><header><span data-testid="conversation-info-header-chat-title">SAMPLE 客户</span></header><h1>默认配置本地验收</h1><p>无真实客户数据，不连接 WhatsApp 或上游服务。</p><footer></footer></div><div id="pane-side" data-testid="chat-list"></div>
<script>
// Explicitly incomplete loopback connection: production now pre-fills a
// configured Docker service by default. This case exercises the pending UI
// without contacting that service; the real default is covered by unit tests.
window.fixtureValues=JSON.parse(localStorage.getItem('sample-storage') || JSON.stringify({'shardx.sync.connection.v1':{enabled:true,url:'http://127.0.0.1',token:''},'shardx.webAssistant.aiCache.v1':{old:{createdAt:Date.now(),value:'旧请求结果'}},'shardx.webAssistant.aiResults.v1':{'sample-message':{translated:'已保存译文'}}}));
window.fixtureWrites=[];var handler;
const storage={get(keys,cb){const v=window.fixtureValues;const result=typeof keys==='string'?{[keys]:v[keys]}:Array.isArray(keys)?Object.fromEntries(keys.map(k=>[k,v[k]])):{...keys,...v};cb?.(result);return Promise.resolve(result)},set(change,cb){Object.assign(window.fixtureValues,change);window.fixtureWrites.push(Object.keys(change));localStorage.setItem('sample-storage',JSON.stringify(window.fixtureValues));cb?.();return Promise.resolve()}};
window.chrome={runtime:{id:'sample-defaults',getManifest:()=>({version:'${version}'}),getURL:p=>p,onMessage:{addListener(fn){handler=fn}},sendMessage(message,cb){return new Promise((resolve,reject)=>{try{handler(message,{url:'https://web.whatsapp.com/'},response=>{cb?.(response);resolve(response)})}catch(e){reject(e)}})}},storage:{local:storage,sync:storage,onChanged:{addListener(){},removeListener(){}}}};
</script>${scripts.map(s=>'<script src="/'+s+'"></script>').join('')}</html>`;
(async()=>{
  fs.mkdirSync(out,{recursive:true});
  const server=http.createServer((req,res)=>{
    const name=(req.url || '').slice(1);res.setHeader('Cache-Control','no-store');
    if(req.url==='/'){res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html);return;}
    if(!scripts.includes(name)){res.writeHead(404);res.end();return;}
    let script=fs.readFileSync(path.join(root,name),'utf8');
    if(name==='chat-export-floating.js')script=script.replace('location.hostname === "web.whatsapp.com"','location.hostname === "127.0.0.1"');
    res.setHeader('Content-Type','text/javascript; charset=utf-8');res.end(script);
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser;
  try{
    browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
    const context=await browser.newContext({viewport:{width:1440,height:1080},reducedMotion:'reduce'}),page=await context.newPage(),errors=[],external=[];
    page.on('pageerror',error=>errors.push(error.message));
    await context.route('**/*',route=>{const url=new URL(route.request().url());if(url.hostname!=='127.0.0.1'){external.push(url.origin);return route.abort();}return route.continue();});
    const address='http://127.0.0.1:'+server.address().port+'/';
    await page.goto(address);assert.deepEqual(errors,[]);
    await page.waitForFunction(()=>window.fixtureValues['shardx.webAssistant.aiCacheReset.v1']?.completed);
    const host=page.locator('#shardx-web-assistant');
    await host.locator('.trigger').click();await host.locator('[data-tab="customer"]').click();
    await host.locator('[data-customer-section="connection"]').evaluate(el=>{el.open=true;});
    assert.equal(await host.locator('[data-sync-enabled]').isChecked(),true);
    assert.match(await host.locator('[data-sync-status]').textContent(),/请填写 Docker 服务地址和访问令牌/);
    await host.locator('.panel').screenshot({path:path.join(out,'sync-pending.png')});
    await host.locator('[data-tab="ai"]').click();
    for(const key of ['ai-generation','ai-cache'])await host.locator('[data-settings-section="'+key+'"]').evaluate(el=>{el.open=true;});
    assert.equal(await host.locator('[data-ai-field="contextMessageCount"]').inputValue(),'all');
    assert.equal(await host.locator('[data-ai-field="cacheEnabled"]').isChecked(),true);
    assert.equal(await host.locator('[data-ai-field="remoteCacheEnabled"]').isChecked(),true);
    await host.locator('.panel').screenshot({path:path.join(out,'ai-defaults.png')});
    await page.evaluate(()=>{
      if(Object.keys(window.fixtureValues['shardx.webAssistant.aiCache.v1']).length)throw Error('旧请求缓存未清理');
      if(!window.fixtureValues['shardx.webAssistant.aiResults.v1']['sample-message'])throw Error('已保存译文被删除');
      return window.chrome.storage.local.set({'shardx.webAssistant.aiCache.v1':{fresh:{createdAt:Date.now(),value:'升级后新缓存'}}});
    });
    await page.reload();await page.waitForSelector('#shardx-web-assistant');
    await page.waitForFunction(()=>window.fixtureValues['shardx.webAssistant.aiCache.v1']?.fresh);
    assert.equal(await page.evaluate(()=>window.fixtureValues['shardx.webAssistant.aiCache.v1'].fresh.value),'升级后新缓存');
    assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
    console.log('Chrome SAMPLE验证通过：生产前后台脚本通信、显式未完成连接的启用/待配置状态、all上下文、缓存开关、首次清理、刷新保留新缓存。');
    console.log('截图：'+out);
  }finally{if(browser)await browser.close();await new Promise(r=>server.close(r));}
})().catch(error=>{console.error(error);process.exitCode=1;});
