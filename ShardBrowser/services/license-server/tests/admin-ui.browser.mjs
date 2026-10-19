import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import { generateKeyPairSync } from 'node:crypto';
import { createLicenseServer } from '../server.mjs';

// Run separately from the dependency-free service suite. Install Playwright
// locally, or point NIUNIU_PLAYWRIGHT_MODULE at an existing playwright module.
const { chromium } = await import(process.env.NIUNIU_PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.NIUNIU_PLAYWRIGHT_MODULE).href : 'playwright');
let browser;
before(async () => { browser = await chromium.launch({ headless:true, ...(process.env.NIUNIU_BROWSER_CHANNEL ? {channel:process.env.NIUNIU_BROWSER_CHANNEL} : {}) }); });
after(async () => { await browser?.close(); });
const token = 'browser-regression-' + 'x'.repeat(40);
async function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'niuniu-admin-ui-'));
  const key=generateKeyPairSync('ed25519').privateKey.export({format:'pem',type:'pkcs8'});
  const server=createLicenseServer({dataDir:dir, privateKey:key, adminToken:token});
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const page=await browser.newPage(); const errors=[];
  page.on('pageerror', e=>errors.push(e.message));
  await page.addInitScript(value=>sessionStorage.setItem('niuniu-license-admin-token',value),token);
  t.after(async()=>{await page.close();await new Promise(resolve=>server.close(resolve));rmSync(dir,{recursive:true,force:true});assert.deepEqual(errors,[]);});
  return { page, base, async start(){await page.goto(base+'/admin');await page.locator('#workspace').waitFor({state:'visible'});await page.waitForFunction(()=>!document.querySelector('#network-config-summary').textContent.includes('读取中'));} };
}
const field=(page,index,key)=>page.locator('#network-proxy-list > section').nth(index).locator(`[data-network-field="${key}"]`);
const waitFor=async(page,selector,text)=>page.waitForFunction(({selector,text})=>document.querySelector(selector).textContent.includes(text),{selector,text});

test('bulk import, fixed primary, rotation switch, pre node and isolated license routing work end to end', async t => {
  const f = await fixture(t), { page, base } = f;
  const issued = await fetch(base + '/v1/admin/licenses', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify({ label: '独立代理客户', days: 30 }) }).then(response => response.json());
  await f.start();
  await page.locator('#network-config-edit').click(); await page.locator('#network-config-dialog').waitFor({ state: 'visible' });
  await page.locator('.network-import summary').click();
  await page.locator('#network-import-text').fill('user:pass@proxy.example:1080 # country=JP\nother.example:8080:agent:secret\nhttps://tls.example:8443\nhy2://hy-auth@hy.example:443?sni=cdn.example');
  await page.locator('#network-import-apply').click();
  assert.equal(await page.locator('#network-proxy-list > section').count(), 4);
  assert.equal(await field(page, 0, 'username').inputValue(), 'user');
  assert.equal(await field(page, 1, 'password').inputValue(), 'secret');
  assert.match(await field(page, 3, 'endpoint').inputValue(), /^hysteria2:/);
  await page.locator('#network-enabled').check();
  await page.locator('#network-selected-proxy').selectOption({ label: 'tls.example' });
  await page.locator('#network-pre-proxy-enabled').check();
  await page.locator('#network-pre-proxy').selectOption({ label: 'JP' });
  await page.locator('#network-config-save').click(); await page.locator('#network-config-dialog').waitFor({ state: 'hidden' });
  let saved = await fetch(base + '/v1/admin/network-config', { headers: { authorization: 'Bearer ' + token } }).then(response => response.json());
  assert.equal(saved.rotation_enabled, false);
  assert.equal(saved.pre_proxy_id, saved.proxies[0].id);
  assert.equal(saved.selected_proxy_id, saved.proxies[2].id);
  assert.doesNotMatch(JSON.stringify(saved), /hy-auth|secret|"username":|"password":/);
  if (process.env.NIUNIU_NETWORK_SCREENSHOT) {
    await page.setViewportSize({ width: 1440, height: 1100 });
    await page.locator('#network-config-edit').click();
    await page.locator('#network-config-dialog').waitFor({ state: 'visible' });
    await page.screenshot({ path: process.env.NIUNIU_NETWORK_SCREENSHOT, fullPage: true });
    await page.locator('[data-close="network-config-dialog"]').first().click();
  }
  await page.locator('#licenses tr').getByRole('button', { name: '网络出口', exact: true }).click();
  await page.locator('#network-config-dialog').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#network-scope').inputValue(), 'license');
  assert.equal(await page.locator('#network-inherit-global').isChecked(), true);
  await page.locator('#network-inherit-global').uncheck();
  await page.locator('#network-enabled').uncheck();
  await page.locator('#network-config-save').click(); await page.locator('#network-config-dialog').waitFor({ state: 'hidden' });
  const isolated = await fetch(base + '/v1/admin/network-config?license_id=' + issued.id, { headers: { authorization: 'Bearer ' + token } }).then(response => response.json());
  assert.equal(isolated.enabled, false); assert.equal(isolated.inherit_global, false);
  saved = await fetch(base + '/v1/admin/network-config', { headers: { authorization: 'Bearer ' + token } }).then(response => response.json());
  assert.equal(saved.enabled, true, 'license override must not change the global route');
  await page.locator('#network-config-edit').click(); await page.locator('#network-config-dialog').waitFor({ state: 'visible' });
  await page.locator('#network-rotation-enabled').check();
  assert.equal(await page.locator('#network-selected-proxy').isDisabled(), true);
  await page.locator('#network-config-save').click(); await page.locator('#network-config-dialog').waitFor({ state: 'hidden' });
  await page.locator('#licenses tr').getByRole('button', { name: '网络出口', exact: true }).click();
  await page.locator('#network-config-dialog').waitFor({ state: 'visible' });
  await page.locator('#network-inherit-global').check();
  await page.waitForFunction(() => document.querySelector('#network-enabled').checked && document.querySelector('#network-enabled').disabled);
  await page.locator('#network-config-save').click(); await page.locator('#network-config-dialog').waitFor({ state: 'hidden' });
  saved = await fetch(base + '/v1/admin/network-config?license_id=' + issued.id, { headers: { authorization: 'Bearer ' + token } }).then(response => response.json());
  assert.equal(saved.inherit_global, true); assert.equal(saved.rotation_enabled, true);
});

test('one network dialog; edits survive add/delete; proxy saves and reloads with secrets redacted',async t=>{
  const f=await fixture(t),{page}=f; await f.start();
  const ids=await page.locator('[id]').evaluateAll(elements=>elements.map(e=>e.id));
  assert.equal(new Set(ids).size,ids.length,'all page IDs must be unique');
  await page.locator('#network-config-edit').click();await page.locator('#network-enabled').check();
  await page.locator('#network-proxy-add').click();
  await field(page,0,'label').fill('日本');await field(page,0,'endpoint').fill('socks5h://proxy.example:1080');
  await field(page,0,'username').fill('proxyuser');await field(page,0,'password').fill('  secret-preserve-spaces  ');
  await page.locator('#network-proxy-add').click();
  await field(page,1,'endpoint').fill('http://other.example:8080');
  await field(page,0,'label').fill('修改后的日本');
  await page.locator('#network-proxy-list > section').nth(1).getByRole('button',{name:'删除'}).click();
  assert.equal(await field(page,0,'label').inputValue(),'修改后的日本');
  assert.equal(await field(page,0,'password').inputValue(),'  secret-preserve-spaces  ');
  await page.locator('#network-selected-proxy').selectOption({ label: '修改后的日本' });
  await page.locator('#network-config-save').click();await page.locator('#network-config-dialog').waitFor({state:'hidden'});
  await page.locator('#network-config-edit').click();assert.equal(await field(page,0,'password').inputValue(),'');
  assert.match(await field(page,0,'password').getAttribute('placeholder'),/已配置/);
  assert.equal(await field(page,0,'label').inputValue(),'修改后的日本');
  await page.locator('#network-config-save').click();await page.locator('#network-config-dialog').waitFor({state:'hidden'});
});

test('interrupted POST keeps the draft, explains uncertain result and never auto-retries a save',async t=>{
  const f=await fixture(t),{page}=f;await f.start();
  let posts=0;
  await page.route('**/v1/admin/network-config',route=>{if(route.request().method()==='POST'){posts++;return route.abort('connectionfailed');}return route.continue();});
  await page.locator('#network-config-edit').click();await page.locator('#network-proxy-add').click();
  await field(page,0,'endpoint').fill('socks5h://proxy.example:1080');await field(page,0,'password').fill('draft-secret');
  await page.locator('#network-config-save').click();await waitFor(page,'#network-config-error','连接中断');
  assert.equal(posts,1);assert.equal(await field(page,0,'password').inputValue(),'draft-secret');
  assert.equal(await page.locator('#network-config-save').isEnabled(),true);
});

test('slow summary does not block the list; cached navigation and detail clicks avoid duplicate reads',async t=>{
  const f=await fixture(t),{page,base}=f;
  const issued=await fetch(base+'/v1/admin/licenses',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({label:'缓存测试客户',days:30})}).then(r=>r.json());
  let release;const held=new Promise(resolve=>{release=resolve;});let summaries=0,details=0,captchas=0,listings=0;
  t.after(()=>release());
  await page.route('**/v1/admin/summary',async route=>{summaries++;await held;await route.continue();});
  page.on('request',req=>{if(new URL(req.url()).pathname==='/v1/admin/licenses')listings++;if(new URL(req.url()).pathname==='/v1/admin/licenses/'+issued.id)details++;if(req.url().includes('/captcha'))captchas++;});
  await f.start();await page.locator('#licenses tr').waitFor({timeout:2000});
  assert.equal(captchas,0,'restoring a session should not request an unused captcha');
  await page.locator('[data-filter="pending"]').first().click();await waitFor(page,'#registry-title','待激活');
  release();await waitFor(page,'#metric-total','1');assert.equal(summaries,1);
  await page.locator('[data-filter="all"]').first().click();await waitFor(page,'#registry-title','授权列表');
  assert.equal(listings,2,'returning to a cached list avoids another request');
  await page.locator('#licenses').getByRole('button',{name:'详情 / 编辑'}).click();await page.locator('#detail-dialog').waitFor({state:'visible'});
  await page.locator('[data-close="detail-dialog"]').click();
  await page.locator('#licenses').getByRole('button',{name:'详情 / 编辑'}).click();await page.locator('#detail-dialog').waitFor({state:'visible'});
  assert.equal(details,1,'repeat detail open within cache lifetime should not hit the server');
  await page.locator('[data-close="detail-dialog"]').click();await page.locator('#logout').click();await waitFor(page,'#captcha-question','+');
});

test('a lost save response forces a server read when reopening, including already committed changes',async t=>{
  const f=await fixture(t),{page}=f;await f.start();
  await page.route('**/v1/admin/network-config',async route=>{
    if(route.request().method()==='POST'){await route.fetch();await route.abort('connectionfailed');return;}
    await route.continue();
  });
  await page.locator('#network-config-edit').click();await page.locator('#network-proxy-add').click();
  await field(page,0,'label').fill('响应丢失但已保存');await field(page,0,'endpoint').fill('socks5h://proxy.example:1080');
  await page.locator('#network-config-save').click();await waitFor(page,'#network-config-error','连接中断');
  await page.locator('[data-close="network-config-dialog"]').first().click();
  await page.locator('#network-config-edit').click();
  assert.equal(await field(page,0,'label').inputValue(),'响应丢失但已保存');
});

test('reverse-proxy HTML errors and server validation have distinct actionable messages',async t=>{
  const f=await fixture(t),{page}=f;await f.start();
  await page.locator('#network-config-edit').click();await page.locator('#network-enabled').check();
  await page.locator('#network-config-save').click();await waitFor(page,'#network-config-error','请选择主节点');
  await page.route('**/v1/admin/network-config',route=>route.request().method()==='POST'
    ? route.fulfill({status:502,contentType:'text/html',body:'<h1>Bad gateway</h1>'}) : route.continue());
  await page.locator('#network-config-save').click();await waitFor(page,'#network-config-error','HTTP 502');
  assert.doesNotMatch(await page.locator('#network-config-error').textContent(),/Unexpected token|Failed to fetch/);
});


test('an interrupted HTTP response body is a connection error even after 200 headers arrive',async t=>{
  const f=await fixture(t),{page,base}=f;
  const upstream=new URL(base);
  const gateway=createHttpServer((req,res)=>{
    if(req.method==='POST' && req.url==='/v1/admin/network-config'){
      req.resume();req.on('end',()=>{res.writeHead(200,{'content-type':'application/json','content-length':'10000'});res.write('{');setTimeout(()=>res.destroy(),20);});return;
    }
    const forward=httpRequest({hostname:upstream.hostname,port:upstream.port,path:req.url,method:req.method,headers:req.headers},reply=>{res.writeHead(reply.statusCode,reply.headers);reply.pipe(res);});
    forward.on('error',()=>res.destroy());req.pipe(forward);
  });
  gateway.listen(0,'127.0.0.1');await once(gateway,'listening');
  t.after(()=>new Promise(resolve=>gateway.close(resolve)));
  await page.goto('http://127.0.0.1:'+gateway.address().port+'/admin');
  await page.locator('#workspace').waitFor({state:'visible'});await page.locator('#network-config-edit').click();
  await page.locator('#network-proxy-add').click();await field(page,0,'endpoint').fill('socks5h://proxy.example:1080');
  await page.locator('#network-config-save').click();await waitFor(page,'#network-config-error','连接中断');
  assert.doesNotMatch(await page.locator('#network-config-error').textContent(),/非 JSON/);
  assert.equal(await page.locator('#network-config-save').isEnabled(),true);
});
