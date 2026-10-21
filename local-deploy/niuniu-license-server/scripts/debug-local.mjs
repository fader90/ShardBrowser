import assert from 'node:assert/strict';
import { createServer as httpServer, request as httpRequest } from 'node:http';
import { generateKeyPairSync, randomBytes, createHash, createDecipheriv } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { createLicenseServer } from '../server.mjs';
import { LicenseStore } from '../store.mjs';
const {chromium} = await import(process.env.NIUNIU_PLAYWRIGHT_MODULE ? pathToFileURL(process.env.NIUNIU_PLAYWRIGHT_MODULE).href : 'playwright');
if (!process.argv[2]) throw new Error('Specify a report directory: node scripts/debug-local.mjs /path/to/test-report');
const root=mkdtempSync(join(tmpdir(),'niuniu-local-million-'));
const docs=resolve(process.argv[2]);mkdirSync(docs,{recursive:true});
const report={date:new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'}),service_version:JSON.parse(readFileSync(new URL('../package.json',import.meta.url))).version,rows:1000000,environment:`${process.platform} ${process.arch} / Node ${process.version} / headless Chromium; isolated temporary database`,measurements:{},checks:[],limitations:['Synthetic local data and local gateway do not reproduce the production ESA/CDN or verify an external proxy account.']};
const token=randomBytes(32).toString('hex');const {privateKey}=generateKeyPairSync('ed25519');
const privatePem=privateKey.export({format:'pem',type:'pkcs8'});let server,gateway,browser;
let dropNextSave=false,saveCount=0,preserveHost=false;const delayMs=80;
const round=x=>Math.round(x*100)/100;
const summary=values=>{const a=[...values].sort((a,b)=>a-b);return {samples:a.length,min_ms:round(a[0]),p50_ms:round(a[Math.floor((a.length-1)*.5)]),p95_ms:round(a[Math.ceil((a.length-1)*.95)]),max_ms:round(a.at(-1))};};
try {
 const store=new LicenseStore(join(root,'licenses.sqlite'),privateKey);
 const stmt=store.db.prepare('INSERT INTO licenses(id,code_hash,hint,label,days,max_devices,created_at,activated_at,expires_at,disabled) VALUES(?,?,?,?,?,?,?,?,?,?)');
 const now=Math.floor(Date.now()/1000);let start=performance.now();
 store.transaction(()=>{for(let i=0;i<report.rows;i++){const hex=i.toString(16).padStart(32,'0'),id=[hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');stmt.run(id,'local-hash-'+i,'NN-'+String(i).padStart(10,'0'),'Local customer '+String(i).padStart(10,'0'),30,3,now-i,i%3?now:null,now+(i%40+1)*86400,i%17===0?1:0);}});
 report.measurements.seed_ms=round(performance.now()-start);store.close();console.log('SEEDED',report.rows,report.measurements.seed_ms);
 start=performance.now();server=createLicenseServer({dataDir:root,privateKey:privatePem,adminToken:token});server.listen(0,'127.0.0.1');await once(server,'listening');
 report.measurements.index_and_startup_ms=round(performance.now()-start);
 const direct='http://127.0.0.1:'+server.address().port;
 async function api(path,body,base=direct){const t=performance.now();const res=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{authorization:'Bearer '+token,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});const value=await res.json();assert(res.ok,`API ${path} returned ${res.status}: ${value.error}`);return {value,ms:performance.now()-t,timing:res.headers.get('server-timing')};}
 for(const [name,path] of Object.entries({first_page:'/v1/admin/licenses?paged=1&limit=50',indexed_search:'/v1/admin/licenses?paged=1&limit=50&query=0000999999',expiry_page:'/v1/admin/licenses?paged=1&limit=50&sort=expiry'})){
  const samples=[];for(let i=0;i<10;i++){const r=await api(path);assert(r.value.licenses.length===(name==='indexed_search'?1:50));samples.push(r.ms);}report.measurements[name]=summary(samples);
 }
 let cold=await api('/v1/admin/summary');assert.equal(cold.value.all,report.rows);report.measurements.summary_cold_ms=round(cold.ms);
 const samples=[];for(let i=0;i<10;i++)samples.push((await api('/v1/admin/summary')).ms);report.measurements.summary_warm=summary(samples);
 const first=await api('/v1/admin/licenses?paged=1&limit=50');let cursor=first.value.next_cursor;
  const next=await api('/v1/admin/licenses?paged=1&limit=50&cursor='+encodeURIComponent(cursor));assert.equal(next.value.licenses.length,50);assert.equal(new Set([...first.value.licenses,...next.value.licenses].map(x=>x.id)).size,100);report.checks.push('million-row list/search/expiry sorting/cursor pagination');
 gateway=httpServer((req,res)=>{
  setTimeout(()=>{
   const options={hostname:'127.0.0.1',port:server.address().port,path:req.url,method:req.method,headers:{...req.headers,...(preserveHost?{}:{host:'127.0.0.1:'+server.address().port})}};
   const drop=dropNextSave && req.method==='POST' && req.url.startsWith('/v1/admin/network-config');if(drop){dropNextSave=false;saveCount++;}
   const upstream=httpRequest(options,reply=>{if(drop){reply.resume();reply.once('end',()=>{res.writeHead(200,{'content-type':'application/json','content-length':'10000'});res.write('{');setTimeout(()=>res.destroy(),20);});return;}res.writeHead(reply.statusCode,reply.headers);reply.pipe(res);});
   upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end();});req.pipe(upstream);
  },delayMs);
 });gateway.listen(0,'127.0.0.1');await once(gateway,'listening');const base='http://127.0.0.1:'+gateway.address().port;
 const denied=await fetch(base+'/v1/admin/network-config',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json',origin:base},body:JSON.stringify({enabled:false,rotation:'round_robin',geo_provider:'ipwho.is',proxies:[]})});assert.equal(denied.status,403);assert.equal((await denied.json()).error,'origin_denied');preserveHost=true;report.checks.push('negative control: rewritten public Host rejects browser-origin POST with origin_denied; preserving Host permits requests');
 browser=await chromium.launch({headless:true,...(process.env.NIUNIU_BROWSER_CHANNEL?{channel:process.env.NIUNIU_BROWSER_CHANNEL}:{})});const page=await browser.newPage({viewport:{width:1440,height:1050}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
 const mark=()=>performance.now();let t=mark();await page.goto(base+'/');await page.locator('#login').waitFor({state:'visible'});await page.waitForFunction(()=>document.querySelector('#captcha-question').textContent.includes('+'));
 report.measurements.browser_login_page_ms=round(mark()-t);
 const challenge=await page.locator('#captcha-question').textContent();const nums=challenge.match(/\d+/g).map(Number);
 await page.locator('#admin-token').fill(token);await page.locator('#captcha-answer').fill(String(nums[0]+nums[1]));t=mark();await page.locator('#login-form button[type="submit"]').click();await page.locator('#workspace').waitFor({state:'visible'});await page.waitForFunction(()=>!document.querySelector('#network-config-summary').textContent.includes('读取中'));
 report.measurements.browser_login_and_workspace_ms=round(mark()-t);report.checks.push('real captcha and login through a local reverse proxy');
 const field=(i,key)=>page.locator('#network-proxy-list > section').nth(i).locator(`[data-network-field="${key}"]`);
 await page.locator('#network-config-edit').click();await page.locator('#network-enabled').check();await page.locator('#network-proxy-add').click();
 await field(0,'label').fill('日本 · 本地调试');await field(0,'endpoint').fill('socks5h://proxy.example:1080');await field(0,'username').fill('proxyuser');await field(0,'password').fill('local-dummy-password');
 await page.locator('#network-selected-proxy').selectOption({label:'日本 · 本地调试'});
 t=mark();await page.locator('#network-config-save').click();await page.locator('#network-config-dialog').waitFor({state:'hidden'});report.measurements.browser_proxy_save_ms=round(mark()-t);
 await page.locator('#network-config-edit').click();assert.equal(await field(0,'password').inputValue(),'');assert.match(await field(0,'password').getAttribute('placeholder'),/已配置/);
 await page.screenshot({path:join(docs,'LICENSE-SERVER-LOCAL-PROXY.png')});await page.getByRole('button',{name:'关闭网络配置',exact:true}).click();report.checks.push('SOCKS5H settings save/readback and credential redaction');
 t=mark();await page.locator('[data-filter="pending"]').first().click();await page.waitForFunction(()=>document.querySelector('#registry-title').textContent.includes('待激活'));report.measurements.browser_filter_uncached_ms=round(mark()-t);
 t=mark();await page.locator('[data-filter="all"]').first().click();await page.waitForFunction(()=>document.querySelector('#registry-title').textContent.includes('授权列表'));report.measurements.browser_return_to_all_ms=round(mark()-t);
 t=mark();await page.locator('#licenses').getByRole('button',{name:'详情 / 编辑'}).first().click();await page.locator('#detail-dialog').waitFor({state:'visible'});report.measurements.browser_detail_uncached_ms=round(mark()-t);await page.locator('[data-close="detail-dialog"]').click();
 t=mark();await page.locator('#licenses').getByRole('button',{name:'详情 / 编辑'}).first().click();await page.locator('#detail-dialog').waitFor({state:'visible'});report.measurements.browser_detail_cached_ms=round(mark()-t);await page.locator('[data-close="detail-dialog"]').click();report.checks.push('page filters and detail reopen on a million-row database');
 await page.screenshot({path:join(docs,'LICENSE-SERVER-LOCAL-LIST.png')});
 // Real socket disconnect after upstream commits, rather than intercepting fetch in the browser.
 await page.locator('#network-config-edit').click();await field(0,'label').fill('已保存但网关断开响应');dropNextSave=true;await page.locator('#network-config-save').click();await page.waitForFunction(()=>document.querySelector('#network-config-error').textContent.includes('连接中断'));assert.equal(saveCount,1);
 await page.getByRole('button',{name:'关闭网络配置',exact:true}).click();await page.locator('#network-config-edit').click();assert.equal(await field(0,'label').inputValue(),'已保存但网关断开响应');await page.getByRole('button',{name:'关闭网络配置',exact:true}).click();report.checks.push('gateway drops response after commit; error is clear and reopening reads the committed state');
 // Max supported proxy pool and per-device encrypted delivery.
 const proxies=Array.from({length:20},(_,i)=>({id:'local-'+i,label:'test '+i,endpoint:`socks5h://proxy-${i}.example:1080`,username:'proxyuser',password:'local-dummy-password'}));
 await api('/v1/admin/network-config',{enabled:true,rotation:'round_robin',geo_provider:'ipwho.is',proxies});
 const created=(await api('/v1/admin/licenses',{label:'Local encryption validation',days:30})).value;
 const activated=(await api('/v1/activate',{code:created.code,device_id:'a'.repeat(64),device_name:'Local test',nonce:randomBytes(32).toString('hex')})).value;
 const claims=JSON.parse(Buffer.from(activated.certificate.split('.')[1],'base64url'));const [iv,tag,ciphertext]=claims.network_config_encrypted.split('.').map(x=>Buffer.from(x,'base64url'));
 const key=createHash('sha256').update('niuniu-network-config-v1:'+activated.activation_token).digest();const cipher=createDecipheriv('aes-256-gcm',key,iv);cipher.setAuthTag(tag);const net=JSON.parse(Buffer.concat([cipher.update(ciphertext),cipher.final()]));assert.equal(net.proxies.length,20);
 report.measurements.twenty_proxy_certificate_bytes=Buffer.byteLength(activated.certificate);report.checks.push('20-proxy configuration saved and recovered from an encrypted activation certificate');
 assert.deepEqual(errors,[]);report.page_errors=errors;report.local_reverse_proxy_delay_ms=delayMs;report.result='pass';
 writeFileSync(join(docs,'LICENSE-SERVER-LOCAL-TEST.json'),JSON.stringify(report,null,2)+'\n');console.log('REPORT',JSON.stringify(report));
} catch(error){report.result='failed';report.error=error.message;writeFileSync(join(docs,'LICENSE-SERVER-LOCAL-TEST.json'),JSON.stringify(report,null,2)+'\n');throw error;}
finally {await browser?.close();await new Promise(resolve=>gateway?gateway.close(resolve):resolve());await new Promise(resolve=>server?server.close(resolve):resolve());rmSync(root,{recursive:true,force:true});}
