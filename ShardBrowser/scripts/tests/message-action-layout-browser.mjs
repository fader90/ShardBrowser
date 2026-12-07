// Real browser layout/hit testing using production CSS and action functions.
// Native message markup is a regression fixture, not a live WhatsApp account.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { productionSource } from './helpers/chat-scroll-source.mjs';

const [sourceFile, outputFile] = process.argv.slice(2);
assert(sourceFile && outputFile, 'Usage: node message-action-layout-browser.mjs CONTENT_JS OUTPUT_JSON');
const code = await productionSource(sourceFile);
const css = code.source.match(/hostStyle\.textContent = `([\s\S]*?)`;/)[1];
const functions = ['messageTextElement', 'messageContentMount', 'mountMessageAction', 'addMessageAction']
  .filter(name => code.functions.has(name)).map(name => code.functions.get(name)).join('\n');
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'message-action-layout-'));
const chrome = spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ['--headless=new', `--user-data-dir=${temp}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', 'about:blank'],
  { stdio: 'ignore' });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let ws;
try {
  let port;
  for (let i = 0; i < 100 && !port; i++) {
    try { port = Number((await fs.readFile(path.join(temp, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); }
    catch { await sleep(100); }
  }
  assert(port, 'Chromium starts');
  const page = (await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json())).find(p => p.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = event => {
    const data = JSON.parse(event.data), item = pending.get(data.id);
    if (item) { pending.delete(data.id); clearTimeout(item.timer); data.error ? item.reject(Error(JSON.stringify(data.error))) : item.resolve(data.result); }
  };
  const cdp = (method, params = {}) => new Promise((resolve, reject) => {
    const number = ++id;
    const timer = setTimeout(() => { pending.delete(number); reject(Error(`Timed out: ${method}`)); }, 30000);
    pending.set(number, { resolve, reject, timer });
    ws.send(JSON.stringify({ id: number, method, params }));
  });
  const evaluate = async expression => {
    const result = await cdp('Runtime.evaluate', { expression, returnByValue: true });
    if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1144, height: 849, deviceScaleFactor: 1, mobile: false });
  await evaluate(`
    document.head.innerHTML = '<meta charset="utf-8">';
    const style = document.createElement('style'); style.textContent = ${JSON.stringify(css)}; document.head.append(style);
    const nativeStyle = document.createElement('style');
    nativeStyle.textContent = 'body{font:16px/24px Arial;margin:20px;background:#eee}#cases{display:flex;flex-wrap:wrap;align-items:flex-start;gap:20px}.case{background:white;border:1px solid #ccc;border-radius:8px;padding:8px;box-sizing:content-box}.native-body{position:relative}.selectable-text{overflow-wrap:anywhere}.native-menu{position:absolute;inset-inline-end:0;top:0;width:40px;height:40px;border:0;background:white;z-index:2}.meta{display:block;text-align:end;font-size:12px;color:#666}.translation{margin-top:8px;border-top:1px solid;padding-top:8px}';
    document.head.append(nativeStyle); document.body.innerHTML = '<main id="cases"></main>';
    const aiConfig={showMessageButtons:true,outgoingSelector:'[data-testid="msg-container"]',sourceLanguage:'auto',targetLanguage:'zh',outgoingTargetLanguage:'es'};
    const DEFAULT_AI_CONFIG=aiConfig,copy={translateOne:'按方向翻译'};
    const isOutgoingMessage=node=>node.dataset.direction==='outgoing';
    const findOutgoingOriginal=()=>'',messageText=()=>'fixture text',restoreAiMessageResult=()=>{},languageLabel=x=>x,renderLocalOriginal=()=>{};
    const translateAiMessage=(node,button)=>{node.dataset.clicks=String(Number(node.dataset.clicks||0)+1)};
    ${functions}
    globalThis.caseNodes=[];
    for(const width of [160,190,220,260,440])for(const direction of ['ltr','rtl'])for(const long of [false,true]){
      const node=document.createElement('article');node.className='case';node.style.width=width+'px';node.dir=direction;
      node.dataset.testid='msg-container';node.dataset.direction=direction==='rtl'?'outgoing':'incoming';
      node.innerHTML='<div class="copyable-text" data-pre-plain-text="fixture"><div class="native-body"><span class="selectable-text">'+(long?'Mensaje de prueba largo '.repeat(8):'Hola, cómo estás hoy')+'</span><span class="meta" data-testid="msg-meta">23:23</span><button class="native-menu" aria-label="Message menu">⌄</button></div><div class="translation shardx-translation">这是测试译文。</div></div>';
      document.querySelector('#cases').append(node);addMessageAction(node);
      node.querySelector('.native-menu').addEventListener('click',()=>{node.dataset.menuClicks='1'});
      caseNodes.push({node,width,direction,long});
    }
  `);
  const results = await evaluate(`caseNodes.map(({node,width,direction,long})=>{
    const button=node.querySelector('.shardx-message-action'),menu=node.querySelector('.native-menu');
    const b=button.getBoundingClientRect(),m=menu.getBoundingClientRect();
    const overlap=Math.max(0,Math.min(b.right,m.right)-Math.max(b.left,m.left))*Math.max(0,Math.min(b.bottom,m.bottom)-Math.max(b.top,m.top));
    button.scrollIntoView({block:'center'});const r=button.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
    if(hit)hit.click();
    const menuRect=menu.getBoundingClientRect(),menuHit=document.elementFromPoint(menuRect.x+menuRect.width/2,menuRect.y+menuRect.height/2);
    menuHit?.click();
    return {width,direction,long,overlap,hit:hit===button,clicks:Number(node.dataset.clicks||0),menuHit:menuHit===menu,menuClicks:Number(node.dataset.menuClicks||0),button:{width:r.width,height:r.height},row:button.parentElement.className};
  })`);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1144, height: 849, deviceScaleFactor: 2, mobile: false });
  const scaled = await evaluate(`caseNodes.map(({node,width,direction,long})=>{
    const b=node.querySelector('.shardx-message-action'),m=node.querySelector('.native-menu');b.scrollIntoView({block:'center'});
    const r=b.getBoundingClientRect(),s=m.getBoundingClientRect();
    return {width,direction,long,hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===b,overlap:Math.max(0,Math.min(r.right,s.right)-Math.max(r.left,s.left))*Math.max(0,Math.min(r.bottom,s.bottom)-Math.max(r.top,s.top))};
  })`);
  const keyboard = [];
  await cdp('Page.bringToFront');
  for (let i = 0; i < results.length; i++) {
    await evaluate(`caseNodes[${i}].node.querySelector('.shardx-message-action').focus()`);
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    keyboard.push(await evaluate(`Number(caseNodes[${i}].node.dataset.clicks||0)`));
  }
  const report = { environment: 'macOS headless Chromium; production CSS/functions; synthetic native markup, not live WhatsApp', results, deviceScaleFactor2: scaled, clicksAfterKeyboard: keyboard };
  await fs.writeFile(outputFile, JSON.stringify(report, null, 2) + '\n');
  await evaluate('scrollTo(0,0)');
  const image = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await fs.writeFile(outputFile.replace(/\.json$/, '.png'), Buffer.from(image.data, 'base64'));
  assert(results.every(r => r.overlap === 0 && r.hit && r.clicks === 1 && r.menuHit && r.menuClicks === 1), JSON.stringify(results));
  assert(scaled.every(r => r.overlap === 0 && r.hit), JSON.stringify(scaled));
  assert(keyboard.every(count => count === 2), JSON.stringify(keyboard));
  console.log('BROWSER_LAYOUT_OK cases=20 scales=1,2 overlap=0 hit_targets=40 click_handlers=20 keyboard=20 native_menus=20');
} finally {
  ws?.close();
  chrome.kill('SIGTERM');
  if (chrome.exitCode === null) await new Promise(resolve => chrome.once('exit', resolve));
  await fs.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
