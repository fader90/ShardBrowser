// Real Chromium network emulation; synthetic chat DOM and extension IPC.
// This is not a live WhatsApp or Windows hardware acceptance test.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:http";

const [sourceFile, outputFile] = process.argv.slice(2);
assert(sourceFile && outputFile, "Usage: node scripts/tests/offline-page-browser.mjs CONTENT_JS OUTPUT_JSON");
const base = new URL("../../src-tauri/browser-extension/shardx-web-assistant/", import.meta.url);
const manifest = JSON.parse(await fs.readFile(new URL("manifest.json", base), "utf8"));
let source = await fs.readFile(sourceFile, "utf8");
for (const [name, key] of [["scanMessages", "scans"], ["refreshSyncIdentity", "identities"]]) {
  const prefix = name === "refreshSyncIdentity" ? "async function" : "function";
  source = source.replace(new RegExp(`${prefix} ${name}\\([^\\n]*\\) \\{`), match => `${match} fixture.${key}++;`);
}
const helpers = await Promise.all(manifest.content_scripts.flatMap(entry => entry.js)
  .filter(name => !["content.js", "deployment-settings.js"].includes(name))
  .map(name => fs.readFile(new URL(name, base), "utf8")));
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "offline-page-"));
const sockets = [];
const server = createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end("<!doctype html><title>Offline fixture</title>");
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const chrome = spawn(process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
  "--headless=new", `--user-data-dir=${directory}`, "--remote-debugging-port=0",
  "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
  "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "about:blank",
], { stdio: "ignore" });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function connect(url) {
  const socket = new WebSocket(url);
  sockets.push(socket);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0;
  const pending = new Map();
  socket.onmessage = event => {
    const message = JSON.parse(event.data), entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error) entry.reject(Error(JSON.stringify(message.error)));
    else entry.resolve(message.result);
  };
  return (method, params = {}) => new Promise((resolve, reject) => {
    const current = ++id;
    const timer = setTimeout(() => { pending.delete(current); reject(Error(`Timeout: ${method}`)); }, 15000);
    pending.set(current, { resolve, reject, timer });
    socket.send(JSON.stringify({ id: current, method, params }));
  });
}
async function evaluate(cdp, expression) {
  const result = await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
}
try {
  let port;
  for (let attempt = 0; attempt < 150 && !port; attempt++) {
    try { port = Number((await fs.readFile(path.join(directory, "DevToolsActivePort"), "utf8")).split("\n")[0]); }
    catch { await pause(100); }
  }
  assert(port, "Chromium started");
  const pages = [];
  for (let index = 0; index < Number(process.env.FIXTURE_TABS || 15); index++) {
    const target = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(origin + "/" + index)}`, { method: "PUT" }).then(r => r.json());
    const cdp = await connect(target.webSocketDebuggerUrl);
    await cdp("Page.enable");
    await cdp("Network.enable");
    await cdp("Emulation.setCPUThrottlingRate", { rate: 4 });
    await cdp("Page.navigate", { url: origin + "/" + index });
    let ready = false;
    for (let attempt = 0; attempt < 100 && !ready; attempt++) {
      ready = await evaluate(cdp, `location.origin === ${JSON.stringify(origin)} && document.readyState === 'complete'`);
      if (!ready) await pause(50);
    }
    assert(ready, "fixture page finished navigating before script injection");
    await evaluate(cdp, `document.open();document.write('<!doctype html><title>Offline fixture</title>');document.close();
      document.body.innerHTML='<div id="pane-side"><div data-testid="chat-list"></div></div><div id="main"><header></header><section id="messages" style="height:400px;overflow:auto" data-testid="conversation-panel-messages"></section><footer><div contenteditable="true" role="textbox"></div></footer></div>';
      globalThis.fixture={scans:0,identities:0,requests:0,errors:[],events:0};
      addEventListener('error',e=>fixture.errors.push(e.message));
      addEventListener('unhandledrejection',e=>fixture.errors.push(String(e.reason)));
      addEventListener('offline',()=>fixture.events++);addEventListener('online',()=>fixture.events++);
      globalThis.fixtureHidden=${index > 0};Object.defineProperty(document,'hidden',{configurable:true,get:()=>fixtureHidden});
      Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>fixtureHidden?'hidden':'visible'});
      for(let n=0;n<120;n++){const el=document.createElement('div');el.dataset.testid='msg-container';el.style.height='35px';el.innerHTML='<span class="selectable-text">Stored chat message '+n+'</span>';document.getElementById('messages').append(el)}
      globalThis.NIUNIU_DEPLOYMENT={aiUrl:'https://fixture.invalid',syncUrl:'https://fixture.invalid',token:''};
      localStorage.setItem('shardx.webAssistant.translationConfig',JSON.stringify({schemaVersion:3,autoIncoming:false,translateOnSend:false}));
      globalThis.chrome={runtime:{id:'fixture',getURL:p=>p,onMessage:{addListener(){}},sendMessage:(message,callback)=>{
        const network=['shardx-sync-run','shardx-connection-status','shardx-ai','shardx-translate'].includes(message.type);
        if(network)fixture.requests++;
        const reply={ok:!network||navigator.onLine,error:network&&!navigator.onLine?'offline':undefined,version:${JSON.stringify(manifest.version)},scriptVersion:${JSON.stringify(manifest.version)},data:{},enabled:false,configured:false,connections:[]};
        if(callback)queueMicrotask(()=>callback(reply));return Promise.resolve(reply);
      }},storage:{onChanged:{addListener(){}},local:{get:async()=>({}),set:async()=>{}}}};
    `);
    for (const helper of helpers) await evaluate(cdp, helper);
    await evaluate(cdp, source);
    assert(await evaluate(cdp, 'Boolean(document.querySelector("#shardx-web-assistant"))'));
    pages.push(cdp);
  }
  await Promise.all(pages.map(cdp => cdp("Network.emulateNetworkConditions", {
    offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
  })));
  await pause(600);
  await Promise.all(pages.map(cdp => evaluate(cdp, "fixture.scans=0;fixture.requests=0;true")));
  await pause(4200);
  const idle = await Promise.all(pages.map(cdp => evaluate(cdp, "({...fixture,online:navigator.onLine})")));
  await pages[0]("Page.bringToFront");
  const input = await evaluate(pages[0], `new Promise(resolve=>{
    const start=performance.now(),editor=document.querySelector('[contenteditable]');
    editor.textContent='offline draft preserved';editor.dispatchEvent(new InputEvent('input',{bubbles:true}));
    // First input intentionally reveals the composer panel and moves to the
    // conversation bottom. Let that transition finish before testing scrolling.
    requestAnimationFrame(()=>requestAnimationFrame(()=>resolve({latency:performance.now()-start,draft:editor.textContent})));
  })`);
  const scroll = await evaluate(pages[0], `new Promise(resolve=>{
    const start=performance.now(),pane=document.querySelector('#messages');
    pane.scrollTop=350;pane.dispatchEvent(new Event('scroll',{bubbles:true}));
    requestAnimationFrame(()=>resolve({latency:performance.now()-start,scrollTop:pane.scrollTop}));
  })`);
  await Promise.all(pages.map(cdp => cdp("Network.emulateNetworkConditions", {
    offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
  })));
  await pause(1600);
  const restored = await Promise.all(pages.map(cdp => evaluate(cdp, "({...fixture,online:navigator.onLine})")));
  await pages[0]("Network.emulateNetworkConditions", {
    offline: false, latency: 800, downloadThroughput: 32768, uploadThroughput: 16384,
  });
  const weakNetwork = await evaluate(pages[0], `(async()=>{
    const start=performance.now();
    const network=fetch(${JSON.stringify(origin + "/weak-network-probe")}).then(async response=>{
      await response.text();return {ok:response.ok,elapsed:performance.now()-start};
    });
    const editor=document.querySelector('[contenteditable]'),pane=document.querySelector('#messages');
    const inputStart=performance.now();
    editor.textContent='weak network draft preserved';editor.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:'weak network draft preserved'}));
    pane.scrollTop=700;pane.dispatchEvent(new Event('scroll',{bubbles:true}));
    await new Promise(resolve=>requestAnimationFrame(resolve));
    const uiLatency=performance.now()-inputStart;
    return {network:await network,uiLatency,draft:editor.textContent,scrollTop:pane.scrollTop};
  })()`);
  await pages[0]("Network.emulateNetworkConditions", {
    offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
  });
  const report = {
    environment: `${pages.length} Chromium fixture tabs, CPU 4x throttling, 1 visible + simulated hidden; real CDP offline/online events; synthetic chat DOM/extension IPC; not Windows or live WhatsApp`,
    source: path.resolve(sourceFile), idleMilliseconds: 4200, idle, input, scroll, restored, weakNetwork,
    passed: idle.every(item => !item.online && item.scans <= 2 && item.requests === 0 && item.errors.length === 0)
      && scroll.scrollTop === 350 && scroll.latency < 1000 && input.draft === "offline draft preserved" && input.latency < 1000
      && restored.every(item => item.online && item.events === 2 && item.errors.length === 0)
      && weakNetwork.network.ok && weakNetwork.network.elapsed >= 500 && weakNetwork.uiLatency < 1000
      && weakNetwork.draft === "weak network draft preserved" && weakNetwork.scrollTop === 700,
  };
  await fs.writeFile(outputFile, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report));
  assert(report.passed, "offline idle scan budget, responsive input/scroll and online restoration");
} finally {
  server.close();
  for (const socket of sockets) socket.close();
  if (chrome.exitCode === null) {
    const exited = new Promise(resolve => chrome.once("exit", resolve));
    chrome.kill("SIGTERM");
    await exited;
  }
  await fs.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
