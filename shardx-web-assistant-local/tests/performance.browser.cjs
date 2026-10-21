// Same SAMPLE workload for old/current production scripts; never opens a real chat.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');
const out = process.env.PERFORMANCE_ARTIFACTS || '/tmp/niuniu-performance';
const files = ['sync-client.js','sync-background.js','background.js','connection-status.js','floating-tools.js','chat-export.js','chat-export-floating.js','voice-manager.js','content.js'];
const version = JSON.parse(fs.readFileSync(path.join(root,'manifest.json'))).version;
const current = fs.readFileSync(path.join(root,'content.js'),'utf8');
const baseline = process.env.PERFORMANCE_BASELINE && fs.readFileSync(process.env.PERFORMANCE_BASELINE,'utf8');
const messageCount = 120, cacheEntries = 2000, rounds = 8;
const messages = Array.from({length:messageCount},(_,i)=>`<div class="message-in" data-testid="msg-container" data-id="false_20001@c.us_SAMPLE${i}"><div data-pre-plain-text="[08:00, 01/01/2026] SAMPLE: "><span data-testid="selectable-text">SAMPLE message ${i} with ordinary text.</span></div></div>`).join('');
const html = `<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><title>SAMPLE performance</title>
<style>body{font:14px sans-serif}#pane-side{width:320px}#main header{height:60px}.message-in{padding:4px}</style>
<div id="pane-side" data-testid="chat-list"><div class="shardx-contact-row-has-meta" data-testid="cell-frame-container"><div class="avatar">SAMPLE</div><div class="shardx-contact-content-column"><div data-testid="cell-frame-title"><span title="SAMPLE contact">SAMPLE contact</span></div><span id="latest">SAMPLE latest</span></div></div></div>
<div id="main"><header><span data-testid="conversation-info-header-chat-title">SAMPLE contact</span></header><div id="messages">${messages}</div><footer><div><div contenteditable="true" role="textbox" data-testid="conversation-compose-box-input"></div></div></footer></div>
<script>
window.fixtureCounts={fullScans:0,contactScans:0,composerScans:0,clones:0,reads:0};
const getItem=Storage.prototype.getItem;Storage.prototype.getItem=function(key){window.fixtureCounts.reads++;return getItem.call(this,key);};
const clone=Node.prototype.cloneNode;Node.prototype.cloneNode=function(deep){if(this.matches?.('[data-testid="selectable-text"]'))window.fixtureCounts.clones++;return clone.call(this,deep);};
localStorage.setItem('shardx.webAssistant.translationConfig',JSON.stringify({schemaVersion:3,autoIncoming:false,translateOnSend:false,floatingShowTime:true}));
localStorage.setItem('shardx.webAssistant.contactProfiles','{}');
for(const name of ['translationCache.v2','aiResults.v1'])localStorage.setItem('shardx.webAssistant.'+name,JSON.stringify(Object.fromEntries(Array.from({length:${cacheEntries}},(_,i)=>['SAMPLE-unused-'+i,{createdAt:1,persistent:true,value:'SAMPLE cached result '.repeat(8)}]))));
window.fixtureValues={'shardx.sync.connection.v1':{enabled:false,url:'http://127.0.0.1',token:''},aiConfig:{requestMode:'direct',dockerDefaultsVersion:2,showMessageButtons:true,autoTranslateIncoming:false,autoTranslateOutgoing:false},'shardx.webAssistant.translationServiceConfig.v1':{requestMode:'local'},'shardx.webAssistant.aiCacheReset.v1':{completed:true}};
let handler;const storage={get(keys,cb){const v=window.fixtureValues;const r=typeof keys==='string'?{[keys]:v[keys]}:Array.isArray(keys)?Object.fromEntries(keys.map(k=>[k,v[k]])):{...keys,...v};cb?.(r);return Promise.resolve(r);},set(change,cb){Object.assign(window.fixtureValues,change);cb?.();return Promise.resolve();}};
window.chrome={runtime:{id:'sample-perf',getManifest:()=>({version:'${version}'}),getURL:p=>p,onMessage:{addListener(fn){handler=fn;}},sendMessage(m,cb){return new Promise((resolve,reject)=>{try{handler(m,{url:'https://web.whatsapp.com/'},r=>{cb?.(r);resolve(r);});}catch(e){reject(e);}});}},storage:{local:storage,sync:storage,onChanged:{addListener(){},removeListener(){}}}};
window.fetch=async()=>{throw Error('SAMPLE provider requests disabled');};
</script>${files.map(f=>'<script src="/'+f+'"></script>').join('')}`;
let activeSource = current;
const server=http.createServer((req,res)=>{
  if(req.url==='/'){res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html);return;}
  const name=(req.url||'').slice(1);if(!files.includes(name)){res.writeHead(404);res.end();return;}
  let source=name==='content.js'?activeSource:fs.readFileSync(path.join(root,name),'utf8');
  if(name==='content.js'){
    for(const [fn,counter] of [['scanMessages','fullScans'],['scanContactList','contactScans'],['scanComposerInputControls','composerScans']])source=source.replace('function '+fn+'() {','function '+fn+'() { window.fixtureCounts.'+counter+'++;');
    source=source.replace(/\}\)\(\);\s*$/,`window.fixtureApi={scanMessages,released:()=>!readJson.scanCache&&!messageText.scanCache};\n})();`);
  }
  res.setHeader('Content-Type','text/javascript; charset=utf-8');res.end(source);
});
async function measure(browser,label,source){
  activeSource=source;
  const page=await browser.newPage({viewport:{width:1200,height:900}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:'+server.address().port);
  await page.waitForFunction(()=>window.fixtureApi&&window.fixtureCounts.fullScans>0);
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('HeapProfiler.startSampling',{samplingInterval:16384,includeObjectsCollectedByMajorGC:true,includeObjectsCollectedByMinorGC:true});
  const result=await page.evaluate(({rounds,messageCount})=>{
    fixtureApi.scanMessages();
    fixtureCounts={fullScans:0,contactScans:0,composerScans:0,clones:0,reads:0};
    const start=performance.now();for(let i=0;i<rounds;i++)fixtureApi.scanMessages();
    return {rounds,messageCount,elapsedMs:Math.round((performance.now()-start)*10)/10,...fixtureCounts,released:fixtureApi.released()};
  },{rounds,messageCount});
  const allocation=(await cdp.send('HeapProfiler.stopSampling')).profile;
  const allocated=node=>node.selfSize+node.children.reduce((sum,child)=>sum+allocated(child),0);
  result.sampledAllocationMiB=Math.round(allocated(allocation.head)/1048576*100)/100;
  await cdp.send('HeapProfiler.collectGarbage');
  const metrics=(await cdp.send('Performance.getMetrics')).metrics;
  result.retainedJsHeapMiB=Math.round(metrics.find(m=>m.name==='JSHeapUsedSize').value/1048576*100)/100;
  await page.evaluate(()=>{fixtureCounts.fullScans=0;fixtureCounts.contactScans=0;fixtureCounts.composerScans=0;document.querySelector('#latest').textContent='SAMPLE changed latest';});
  await page.waitForFunction(()=>fixtureCounts.fullScans+fixtureCounts.contactScans>0);
  result.listChangeFullScans=await page.evaluate(()=>fixtureCounts.fullScans);
  await page.evaluate(()=>{fixtureCounts.fullScans=0;fixtureCounts.composerScans=0;document.querySelector('[contenteditable]').textContent='SAMPLE draft';});
  await page.waitForFunction(()=>fixtureCounts.fullScans+fixtureCounts.composerScans>0);
  result.draftChangeFullScans=await page.evaluate(()=>fixtureCounts.fullScans);
  assert.deepEqual(errors,[],label+' page errors');
  if(label==='optimized'){
    assert.ok(result.reads<rounds*15,'storage must be decoded once per scan, not once per message');
    assert.equal(result.clones,rounds*messageCount,'one text clone per message per scan');
    assert.equal(result.released,true,'scan caches must release large decoded histories');
    assert.equal(result.listChangeFullScans,0,'contact mutations must avoid full message scan');
    assert.equal(result.draftChangeFullScans,0,'draft mutations must avoid full message scan');
  }
  await page.close();return {label,...result};
}
(async()=>{
  fs.mkdirSync(out,{recursive:true});await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser;
  try{
    browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
    const results=[];if(baseline)results.push(await measure(browser,'baseline',baseline));results.push(await measure(browser,'optimized',current));
    fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({messageCount,cacheEntries,results},null,2)+'\n');
    console.log(JSON.stringify(results,null,2));
  }finally{await browser?.close();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;});
