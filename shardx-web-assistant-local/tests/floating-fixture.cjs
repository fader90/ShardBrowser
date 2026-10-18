// Local UI fixture: real extension scripts, SAMPLE data, no external requests.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const base = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(base, 'manifest.json'), 'utf8'));
const scripts = ['floating-tools.js', 'chat-export.js', 'chat-export-floating.js', 'voice-manager.js', 'content.js'];
const syncFixture = process.env.NIUNIU_SYNC_FIXTURE === '1';
// A local silent MP3 verifies media decoding; the fixture never calls a TTS service.
const sampleAudio = execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','anullsrc=r=24000:cl=mono','-t','0.3','-f','mp3','pipe:1']).toString('base64');
const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>niuniu 悬浮工具本地验证</title>
<link rel="stylesheet" href="/chat-export-floating.css"><style>
body{margin:0;font:15px/1.6 system-ui;color:#264637;background:#f4faf7}aside{width:300px;min-height:100vh;background:#fff;border-right:1px solid #ddd;padding:24px;box-sizing:border-box}h1{font-size:22px;color:#168c68}#main{position:absolute;left:310px;right:0;top:0;padding:25px}#main header{height:56px}article{background:white;border-radius:12px;padding:22px;width:min(520px,60vw);box-shadow:0 1px 5px #1231}.fixture-banner{color:#647b70;font-size:12px}footer{margin-top:20px}#pane-side [data-testid="cell-frame-container"]{display:flex;gap:12px;padding:12px}button,input,textarea{font:inherit}
</style><aside><h1>niuniu SAMPLE</h1><p class="fixture-banner">本地界面测试 · 无真实客户资料</p><div id="pane-side" data-testid="chat-list"></div></aside>
<main id="main"><header><span data-testid="conversation-info-header-chat-title">SAMPLE</span></header><article data-testid="msg-container"><span>验证悬浮按钮默认位置、面板拖动、语音快捷输入与工作区切换。</span></article><footer></footer></main>
<script>
var fixtureRequests=[];
var values=JSON.parse(localStorage.getItem('fixture.extensionStorage')||'{}');
var listeners=[];
// Opt-in SAMPLE sync responses verify the real UI without contacting Docker.
function sampleSyncResponse(message){
  if(!${syncFixture})return null;
  if(message.type==='shardx-sync-status'||message.type==='shardx-sync-connect')return {ok:true,enabled:true,configured:true,url:'https://example.test'};
  if(message.type==='shardx-sync-bootstrap'||message.type==='shardx-sync-run')return {ok:true,enabled:true,accountId:'10001@c.us',initialized:true,records:{'contact:20001@c.us':{name:'SAMPLE',note:'本地测试客户',tagIds:[]}},confirmed:{customers:3,tags:6,settings:4},uploaded:2,pending:1,backup:{uploaded:8,pending:5},lastSyncedAt:Date.now(),conflicts:[],effective:{version:'SAMPLE',config:{},managed:{}}};
  return null;
}
var storage={get(keys,callback){var result=typeof keys==='string'?{[keys]:values[keys]}:Array.isArray(keys)?Object.fromEntries(keys.map(k=>[k,values[k]])):{...keys,...values};if(callback)callback(result);return Promise.resolve(result)},set(data,callback){var changes=Object.fromEntries(Object.entries(data).map(([key,value])=>[key,{oldValue:values[key],newValue:value}]));Object.assign(values,data);localStorage.setItem('fixture.extensionStorage',JSON.stringify(values));for(var listener of listeners)listener(changes,'local');if(callback)callback();return Promise.resolve()}};
window.chrome={runtime:{id:'sample-extension',getURL:path=>path,sendMessage(message,callback){fixtureRequests.push(message);var response=sampleSyncResponse(message)||(message.type==='shardx-health'?{ok:true,version:'${manifest.version}',scriptVersion:'${manifest.version}'}:message.type==='shardx-sync-status'?{ok:true,enabled:false}:message.type==='shardx-tts-generate'?{ok:true,mime:'audio/mpeg',base64:'${sampleAudio}',voice:'SAMPLE'}:{ok:true,config:{requestMode:'local',provider:'gemini',voice:'Kore',model:'gemini-3.8-flash-tts'}});if(callback)callback(response);return Promise.resolve(response)}},storage:{local:storage,sync:storage,onChanged:{addListener(fn){listeners.push(fn)},removeListener(fn){listeners=listeners.filter(f=>f!==fn)}}}};
addEventListener('message',event=>{var data=event.data;if(data?.type==='request'&&data.channel==='shardx-web-assistant-compose-v1')window.postMessage({...data,type:'response',ok:true,result:{accountId:'10001@c.us',active:{id:'20001@c.us',name:'SAMPLE'},chats:[]}},'*')});
</script>${scripts.map(src => `<script src="/${src}"></script>`).join('')}</html>`;
const server = http.createServer((req,res) => {
  const file = (req.url || '').slice(1);
  res.setHeader('Cache-Control','no-store');
  if(req.url === '/') {res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html);return;}
  if(![...scripts,'chat-export-floating.css'].includes(file)){res.writeHead(404);res.end();return;}
  res.setHeader('Content-Type',file.endsWith('.css')?'text/css':'text/javascript');
  let source=fs.readFileSync(path.join(base,file),'utf8');
  // Allow only the fixture's loopback hostname through the exporter's website guard.
  if(file==='chat-export-floating.js')source=source.replace('location.hostname === "web.whatsapp.com"','location.hostname === "127.0.0.1"');
  res.end(source);
});
server.listen(0,'127.0.0.1',()=>console.log('http://127.0.0.1:'+server.address().port+'/'));
