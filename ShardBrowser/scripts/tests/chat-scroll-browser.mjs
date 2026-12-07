// Real Chromium integration benchmark of the complete bundled content script.
// Fifteen fixture tabs with simulated foreground/background visibility are not
// fifteen independent Windows processes, live WhatsApp, or an N100 acceptance test.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
const [sourceFile, outputFile] = process.argv.slice(2);
assert(sourceFile && outputFile,'Usage: node scripts/tests/chat-scroll-browser.mjs CONTENT_JS OUTPUT_JSON');
const base = new URL('../../src-tauri/browser-extension/shardx-web-assistant/',import.meta.url);
const manifest=JSON.parse(await fs.readFile(new URL('manifest.json',base),'utf8'));
const source=await fs.readFile(sourceFile,'utf8');
const helpers=await Promise.all(manifest.content_scripts.find(s=>s.js.includes('content.js')).js.filter(n=>!['content.js','deployment-settings.js'].includes(n)).map(n=>fs.readFile(new URL(n,base),'utf8')));
const messageCount=Number(process.env.FIXTURE_MESSAGES||240), contactCount=Number(process.env.FIXTURE_CONTACTS||120), turnsLimit=Number(process.env.FIXTURE_TURNS||40);
const root=await fs.mkdtemp(path.join(os.tmpdir(),'chat-scroll-chromium-'));
const chrome=spawn(process.env.CHROME_BIN||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',['--headless=new',`--user-data-dir=${root}`,'--remote-debugging-port=0','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows','about:blank'],{stdio:'ignore'});
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const server=createServer((req,res)=>{res.writeHead(200,{'Content-Type':'text/html'});res.end('<!doctype html><title>Fixture</title>')});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin=`http://127.0.0.1:${server.address().port}`;
const sockets=[];
async function connect(url){
 const ws=new WebSocket(url);sockets.push(ws);await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject});
 let seq=0;const waiting=new Map();ws.onmessage=e=>{const r=JSON.parse(e.data),p=waiting.get(r.id);if(p){waiting.delete(r.id);clearTimeout(p.timer);r.error?p.reject(Error(p.method+': '+JSON.stringify(r.error))):p.resolve(r.result)}};
 return (method,params={})=>new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{waiting.delete(id);reject(Error(`Timeout: ${method}`))},60000);waiting.set(id,{resolve,reject,timer,method});ws.send(JSON.stringify({id,method,params}))});
}
async function evaluate(cdp,expression){const r=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value}
try {
 let port;for(let i=0;i<150&&!port;i++){try{port=Number((await fs.readFile(path.join(root,'DevToolsActivePort'),'utf8')).split('\n')[0])}catch{await pause(100)}}assert(port,'Chromium startup');
 const pages=[];
 for(let i=0;i<Number(process.env.FIXTURE_TABS||15);i++){
  const target=await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(origin+'/'+i)}`,{method:'PUT'}).then(r=>r.json());
  const cdp=await connect(target.webSocketDebuggerUrl);await cdp('Page.enable');
  let ready=false;
  for(let attempt=0;attempt<150&&!ready;attempt++){
   ready=await evaluate(cdp,`location.origin===${JSON.stringify(origin)} && document.readyState==='complete'`);
   if(!ready)await pause(50);
  }
  assert(ready,'fixture navigation must finish before storage access');
  await cdp('Page.setWebLifecycleState',{state:'active'});
  await cdp('Performance.enable');await cdp('Emulation.setCPUThrottlingRate',{rate:4});
  const setup=`
   document.open();document.write('<!doctype html><title>WhatsApp</title><style>body{margin:0;font:14px sans-serif}#main{margin-left:280px;width:900px}#pane-side{position:absolute;width:260px;height:700px;overflow:auto}#messages{height:600px;overflow-y:auto}.message-in{height:48px}header,footer{height:48px}</style><div id="pane-side"><div data-testid="chat-list"></div></div><div id="main"><header><span title="Fixture">Fixture</span></header><section id="messages" data-testid="conversation-panel-messages"></section><footer><div contenteditable="true" role="textbox"></div></footer></div>');document.close();
   localStorage.setItem('shardx.webAssistant.translationConfig',JSON.stringify({schemaVersion:3,autoIncoming:false,translateOnSend:false}));
   globalThis.fixtureHidden=${i>0};Object.defineProperty(document,'hidden',{configurable:true,get:()=>fixtureHidden});Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>fixtureHidden?'hidden':'visible'});
   globalThis.fixtureCounts={all:0,contacts:0,voice:0};globalThis.fixtureErrors=[];addEventListener('error',e=>fixtureErrors.push(e.message));addEventListener('unhandledrejection',e=>fixtureErrors.push(String(e.reason)));
   globalThis.chrome={runtime:{id:'fixture',getURL:p=>p,onMessage:{addListener(){}},sendMessage:(value,callback)=>{const r={ok:true,version:${JSON.stringify(manifest.version)},scriptVersion:${JSON.stringify(manifest.version)},data:{}};if(callback)queueMicrotask(()=>callback(r));return Promise.resolve(r)}},storage:{onChanged:{addListener(){}},local:{get:async()=>({}),set:async()=>{}}}};
   globalThis.NIUNIU_DEPLOYMENT={aiUrl:'http://fixture.invalid',syncUrl:'http://fixture.invalid',token:''};globalThis.fetch=async()=>({ok:false,status:503,json:async()=>({})});
   globalThis.messageIndex=0;globalThis.addMessage=()=>{const n=document.createElement('div');n.className='message-in';n.dataset.testid='msg-container';n.dataset.id='false_fixture_'+(++messageIndex);n.innerHTML='<span class="selectable-text" data-testid="selectable-text">Chat history message '+messageIndex+' with some longer fixture text for scrolling.</span>';document.getElementById('messages').append(n)};
   for(let n=0;n<${messageCount};n++)addMessage();
   for(let n=0;n<${contactCount};n++){const row=document.createElement('div');row.setAttribute('role','row');row.dataset.testid='cell-frame-container';row.innerHTML='<span title="Contact '+n+'">Contact '+n+'</span>';document.querySelector('[data-testid="chat-list"]').append(row)}
  `;
  await evaluate(cdp,setup);
  for(const helper of helpers)await evaluate(cdp,helper);
  let measured=source;
  for(const [fn,key] of [['scanMessages','all'],['scanContactList','contacts'],['scanVoiceMessages','voice']]) measured=measured.replace(new RegExp(`function ${fn}\\([^\\n]*\\) \\{`), match=>`${match} fixtureCounts.${key}++;`);
  await evaluate(cdp,measured);
  assert(await evaluate(cdp,'Boolean(document.querySelector("#shardx-web-assistant"))'));
  pages.push(cdp);
 }
 await pause(3700);
 console.error('BOOT',JSON.stringify(await Promise.all(pages.map(c=>evaluate(c,'({state:document.querySelector("#shardx-web-assistant")?.dataset.runtime,counts:fixtureCounts,visible:document.visibilityState,url:location.href})')))));
 const before=await Promise.all(pages.map(async c=>Object.fromEntries((await c('Performance.getMetrics')).metrics.map(m=>[m.name,m.value]))));
 await pages[0]('Page.bringToFront');
 await Promise.all(pages.map((c,i)=>evaluate(c,`
   fixtureCounts={all:0,contacts:0,voice:0};globalThis.frameTimes=[];globalThis.longTasks=[];
   globalThis.perfObserver=new PerformanceObserver(list=>longTasks.push(...list.getEntries().map(e=>e.duration)));perfObserver.observe({type:'longtask',buffered:false});
   ${i===0?"globalThis.fixtureMeasuring=true;let last=performance.now();const frame=t=>{frameTimes.push(t-last);last=t;if(globalThis.fixtureMeasuring)requestAnimationFrame(frame)};requestAnimationFrame(frame);":""}
 `)));
 // Drive identical DOM mutations from CDP; hidden-tab timer clamping must not
 // silently turn the workload into an idle-page test.
 const start=Date.now();let turns=0;
 while(turns<turnsLimit){
  await Promise.all(pages.map((c,i)=>evaluate(c,i===0?
   `(()=>{const el=document.getElementById('messages');el.scrollTop=(el.scrollTop+88)%Math.max(1,el.scrollHeight-el.clientHeight);el.dispatchEvent(new Event('scroll'));el.firstElementChild?.remove();addMessage();return true})()`:
   `document.getElementById('messages').lastElementChild.querySelector('span').textContent='Background message '+(++messageIndex);true`)));
  turns++;await pause(40);
 }
 await pause(400);
 await evaluate(pages[0],"globalThis.fixtureMeasuring=false");
 const after=await Promise.all(pages.map(async c=>Object.fromEntries((await c('Performance.getMetrics')).metrics.map(m=>[m.name,m.value]))));
 await Promise.all(pages.map(c=>c('HeapProfiler.collectGarbage')));
 const retained=await Promise.all(pages.map(async c=>Object.fromEntries((await c('Performance.getMetrics')).metrics.map(m=>[m.name,m.value]))));
 const results=await Promise.all(pages.map(c=>evaluate(c,'({counts:fixtureCounts,frames:frameTimes,longTasks,errors:fixtureErrors,heap:performance.memory?.usedJSHeapSize,index:messageIndex,state:document.querySelector("#shardx-web-assistant")?.dataset.runtime})')));
 console.error('RESULTS',JSON.stringify({turns,results:results.map(r=>({counts:r.counts,frames:r.frames.length,state:r.state,errors:r.errors}))}));
 assert(results[0].counts.all>0 && results[0].frames.length>0,'Benchmark must exercise the foreground page');
 assert(results.every(r=>r.errors.length===0),JSON.stringify(results.map(r=>r.errors)));
 const frames=results[0].frames.filter(t=>t>0).sort((a,b)=>a-b);
 const report={environment:`macOS Chromium headless; ${pages.length} fixture tabs (1 visible + ${pages.length-1} simulated hidden); CDP CPU slowdown 4x; NOT N100/Windows/live WhatsApp`,duration_ms:Date.now()-start,mutationTurns:turns,messageCount,contactCount,fixtureTranslation:'automatic translation off to isolate local scrolling; hidden translation routing tested separately',source:path.resolve(sourceFile),counts:results.map(r=>r.counts),totalScans:results.reduce((n,r)=>n+r.counts.all,0),hiddenScans:results.slice(1).reduce((n,r)=>n+r.counts.all,0),foregroundScans:results[0].counts.all,taskSeconds:after.reduce((n,m,i)=>n+m.TaskDuration-before[i].TaskDuration,0),scriptSeconds:after.reduce((n,m,i)=>n+m.ScriptDuration-before[i].ScriptDuration,0),initialJsHeapBytes:before.reduce((n,m)=>n+m.JSHeapUsedSize,0),jsHeapBytes:after.reduce((n,m)=>n+m.JSHeapUsedSize,0),retainedJsHeapBytes:retained.reduce((n,m)=>n+m.JSHeapUsedSize,0),foregroundFrameP95:frames[Math.floor(frames.length*.95)]??null,foregroundFramesOver50ms:frames.filter(t=>t>50).length,longTasks:results.reduce((n,r)=>n+r.longTasks.filter(t=>t>50).length,0),errors:results.flatMap(r=>r.errors)};
 await fs.writeFile(outputFile,JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
} finally {server.close();for(const ws of sockets)ws.close();chrome.kill('SIGTERM');await new Promise(r=>chrome.once('exit',r));await fs.rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:200})}
