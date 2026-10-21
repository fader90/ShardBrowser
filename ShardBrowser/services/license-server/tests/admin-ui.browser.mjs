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
async function fixture(t, options = {}) {
  const dir=mkdtempSync(join(tmpdir(),'niuniu-admin-ui-'));
  const key=generateKeyPairSync('ed25519').privateKey.export({format:'pem',type:'pkcs8'});
  const server=createLicenseServer({dataDir:dir, privateKey:key, adminToken:token, ...options});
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

const adminRequest = (base, path, body) => fetch(base + path, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });

async function routeFixture(t) {
  const f = await fixture(t);
  const config = { enabled: true, rotation_enabled: false, selected_proxy_id: 'chain-main', pre_proxy_id: 'chain-pre', geo_provider: 'ipwho.is', proxies: [
    { id: 'chain-main', label: '日本 · 东京', endpoint: 'socks5://main.example:1080' },
    { id: 'chain-pre', label: 'Hysteria2 · 入口', endpoint: 'hysteria2://pre.example:443?insecure=1', password: 'test-only-secret' },
    { id: 'chain-other', label: '香港 · 备用', endpoint: 'https://other.example:443' },
  ] };
  assert.equal((await adminRequest(f.base, '/v1/admin/network-config', config)).status, 200);
  await f.start(); await f.page.locator('#network-nav').click(); await f.page.locator('#network-config-edit').click();
  await f.page.locator('#network-config-dialog').waitFor({ state: 'visible' });
  return f;
}

test('route flow shows ordered pre and main, measured lights, node and end-to-end latency, and responsive layout', async t => {
  const { page } = await routeFixture(t);
  const preview = page.locator('#route-chain-preview');
  assert.deepEqual(await preview.locator('.route-flow strong').allTextContents(), ['客户端', 'Hysteria2 · 入口', '日本 · 东京', '目标网站']);
  assert.equal(await preview.locator('.route-flow-arrow').count(), 3);
  assert.equal(await preview.locator('.route-chain-result .node-state').getAttribute('data-state'), 'idle');
  let chainBody;
  await page.route('**/v1/admin/network-routes/test', async route => {
    chainBody = route.request().postDataJSON(); await new Promise(resolve => setTimeout(resolve, 250));
    await route.fulfill({ json: { status: 'available', latency_ms: 128, exit_ip: '203.0.113.19', checked_at: new Date().toISOString() } });
  });
  await preview.locator('#route-chain-test').click();
  await preview.locator('.route-chain-result .node-state[data-state="checking"]').waitFor();
  await waitFor(page, '#route-chain-preview .route-chain-result', '128 ms');
  assert.deepEqual(chainBody, { selected_proxy_id: 'chain-main', pre_proxy_id: 'chain-pre' });
  assert.equal(await preview.locator('.route-chain-result .node-state').getAttribute('data-state'), 'available');
  assert.equal(await preview.locator('.route-node-health .node-state[data-state="available"]').count(), 0);
  await page.route('**/v1/admin/network-config/test', route => route.fulfill({ json: { status: 'available', latency_ms: 42, exit_ip: '203.0.113.18', checked_at: new Date().toISOString() } }));
  await preview.locator('[data-role="pre"]').getByRole('button', { name: '验证节点' }).click();
  await waitFor(page, '#route-chain-preview [data-role="pre"]', '42 ms');
  await page.setViewportSize({ width: 1440, height: 1050 });
  if (process.env.NIUNIU_ROUTE_SCREENSHOT) await page.locator('#network-config-dialog').screenshot({ path: process.env.NIUNIU_ROUTE_SCREENSHOT });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => { const el = document.querySelector('.route-flow'); return el.scrollWidth <= el.clientWidth; }), true);
  if (process.env.NIUNIU_ROUTE_SCREENSHOT) await page.locator('#network-config-dialog').screenshot({ path: process.env.NIUNIU_ROUTE_SCREENSHOT + '.mobile.png' });
  await page.locator('#network-pre-proxy').selectOption('');
  await waitFor(page, '#route-chain-preview', '请先选择具体节点');
  assert.equal(await preview.locator('#route-chain-test').isDisabled(), true);
  assert.equal(await preview.locator('.route-chain-result .node-state').getAttribute('data-state'), 'idle');
  await page.locator('#network-config-save').click(); await waitFor(page, '#network-config-error', '请先选择具体节点');
});

test('rotation tests each candidate once and clears stale results when the route changes', async t => {
  const { page } = await routeFixture(t), preview = page.locator('#route-chain-preview');
  await page.locator('#network-rotation-enabled').check();
  assert.equal(await preview.locator('.route-chain-entry').count(), 2, 'pre node excluded from rotation');
  const seen = [];
  await page.route('**/v1/admin/network-routes/test', async route => {
    seen.push(route.request().postDataJSON());
    await route.fulfill({ json: { status: seen.length === 1 ? 'available' : 'timeout', latency_ms: seen.length === 1 ? 90 : null, exit_ip: seen.length === 1 ? '203.0.113.19' : null, error: seen.length === 1 ? null : '验证超时' } });
  });
  await preview.locator('#route-chain-test').click();
  await waitFor(page, '#route-chain-preview', '验证超时');
  assert.equal(seen.length, 2); assert.ok(seen.every(body => body.pre_proxy_id === 'chain-pre' && body.selected_proxy_id !== 'chain-pre'));
  assert.equal(await preview.locator('.route-chain-result .node-state[data-state="available"]').count(), 1);
  assert.equal(await preview.locator('.route-chain-result .node-state[data-state="timeout"]').count(), 1);
  await page.locator('#network-pre-proxy-enabled').uncheck();
  assert.equal(await preview.locator('.route-chain-entry').count(), 3);
  assert.equal(await preview.locator('.route-chain-result .node-state[data-state="idle"]').count(), 3);
  assert.equal(await preview.locator('[data-role="pre"]').count(), 0);
});

test('changing and closing a route cancels pending probes and ignores late responses', async t => {
  const { page } = await routeFixture(t), preview = page.locator('#route-chain-preview');
  let requests = 0;
  await page.route('**/v1/admin/network-routes/test', async route => {
    requests++; await new Promise(resolve => setTimeout(resolve, 450));
    await route.fulfill({ json: { status: 'available', latency_ms: 777, exit_ip: '203.0.113.19' } }).catch(() => {});
  });
  await preview.locator('#route-chain-test').click();
  await preview.locator('.route-chain-result .node-state[data-state="checking"]').waitFor();
  await page.locator('#network-selected-proxy').selectOption('chain-other');
  await page.waitForTimeout(550);
  assert.equal(await preview.locator('.route-chain-result .node-state').getAttribute('data-state'), 'idle');
  assert.doesNotMatch(await preview.innerText(), /777/);
  await preview.locator('#route-chain-test').click();
  await preview.getByRole('button', { name: '取消验证' }).click();
  await preview.locator('.route-chain-result .node-state[data-state="cancelled"]').waitFor();
  await preview.locator('#route-chain-test').click();
  await page.locator('[data-close="network-config-dialog"]').first().click();
  await page.waitForTimeout(550);
  assert.equal(await preview.locator('.route-chain-entry').count(), 0);
  assert.ok(requests >= 2);
});

test('thousand-node library filters, paginates and keeps the authorization homepage compact', async t => {
  const f = await fixture(t), { page, base } = f;
  const proxies = Array.from({ length: 1000 }, (_, i) => ({ id: 'ui-node-' + i, label: `${i % 2 ? '日本' : '香港'}-${String(i).padStart(4,'0')}`, endpoint: `socks5://proxy${i}.example:1080`, password: 'private-test-pass' }));
  assert.equal((await adminRequest(base, '/v1/admin/network-nodes', { action: 'import', proxies })).status, 200);
  await f.start();
  assert.equal(await page.locator('.page-heading').count(), 0);
  assert.equal(await page.locator('.network-config-card').count(), 0);
  assert.equal(await page.locator('.topbar #new-license').count(), 1);
  await page.locator('#network-nav').click(); await waitFor(page, '#node-stat-total', '1,000');
  assert.equal(await page.locator('#node-rows tr').count(), 25);
  const first = await page.locator('#node-rows tr').first().getAttribute('data-node-id');
  await page.locator('#node-next').click(); await waitFor(page, '#node-page-number', '2 / 40');
  assert.notEqual(await page.locator('#node-rows tr').first().getAttribute('data-node-id'), first);
  await page.locator('#node-search').fill('日本'); await waitFor(page, '#node-page-summary', '共 500 条');
  assert.equal(await page.locator('#node-rows tr').count(), 25);
  await page.locator('#node-protocol').selectOption('http'); await page.locator('#node-empty').waitFor({ state: 'visible' });
  await page.locator('#node-protocol').selectOption('all'); await page.locator('#node-rows tr').first().waitFor();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() => window.scrollTo(0, 0));
  if (process.env.NIUNIU_NETWORK_SCREENSHOT) await page.screenshot({ path: process.env.NIUNIU_NETWORK_SCREENSHOT, fullPage: false });
  await page.locator('.nav-item[data-filter="all"]').click(); await page.locator('#license-page').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#network-page').isVisible(), false);
});

test('node import, persisted verification, editing, selection-only customer rules and safe deletion', async t => {
  const f = await fixture(t, { probeOptions: { enginePath: '/missing/test-engine' } }), { page, base } = f;
  await adminRequest(base, '/v1/admin/licenses', { label: '网络客户', days: 30 });
  await f.start(); await page.locator('#network-nav').click(); await page.locator('#node-add').click();
  await page.locator('#node-label').fill('日本 · 东京'); await page.locator('#node-endpoint').fill('socks5://user:private-pass@proxy.example:1080');
  await page.locator('#node-save').click(); await page.locator('#node-editor').waitFor({ state: 'hidden' });
  await waitFor(page, '#node-stat-total', '1');
  const row = page.locator('#node-rows tr').first();
  await row.getByRole('button', { name: '验证', exact: true }).click(); await waitFor(page, '#node-rows', '验证失败');
  await page.locator('#node-reload').click(); await waitFor(page, '#node-rows', '验证失败');
  await row.getByRole('button', { name: '编辑', exact: true }).click();
  assert.equal(await page.locator('#node-password').inputValue(), ''); assert.match(await page.locator('#node-password').getAttribute('placeholder'), /已配置/);
  await page.locator('#node-label').fill('日本 · 东京更新'); await page.locator('#node-save').click(); await page.locator('#node-editor').waitFor({ state: 'hidden' });
  await waitFor(page, '#node-rows', '东京更新');
  await page.locator('#node-import-open').click();
  await page.locator('#network-import-text').fill('hysteria2://test-auth@hy.example:443?peer=www.bing.com&insecure=1&fastopen=1&upmbps=55#日本HY\nproxy.example:1080:user:private-pass');
  await page.locator('#network-import-apply').click(); await page.locator('#node-import-dialog').waitFor({ state: 'hidden' });
  await waitFor(page, '#message', '跳过 1'); await waitFor(page, '#node-stat-total', '2');
  const nodes = await adminRequest(base, '/v1/admin/network-nodes').then(r => r.json());
  assert.equal(new URL(nodes.nodes.find(n => n.protocol === 'hysteria2').endpoint).searchParams.get('sni'), 'www.bing.com');
  await page.locator('.nav-item[data-filter="all"]').click();
  await page.locator('#licenses').getByRole('button', { name: '网络出口', exact: true }).click();
  await page.locator('#network-config-dialog').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#network-config-dialog [data-network-field]').count(), 0);
  assert.equal(await page.locator('#network-inherit-global').isChecked(), true);
  await page.locator('#network-inherit-global').uncheck();
  await page.locator('#route-node-search').fill('东京更新'); await waitFor(page, '#route-node-results', '东京更新');
  await page.locator('#route-node-results .route-result-row').filter({ hasText: '东京更新' }).getByRole('button', { name: '选择', exact: true }).click();
  await waitFor(page, '#route-pool-count', '1 / 20');
  await page.locator('#network-enabled').check();
  if (process.env.NIUNIU_NETWORK_SCREENSHOT) await page.screenshot({ path: process.env.NIUNIU_NETWORK_SCREENSHOT + '.customer.png' });
  await page.locator('#network-config-save').click(); await page.locator('#network-config-dialog').waitFor({ state: 'hidden' });
  await waitFor(page, '#licenses', '东京更新'); assert.match(await page.locator('#licenses').innerText(), /已启用/);
  if (process.env.NIUNIU_NETWORK_SCREENSHOT) await page.screenshot({ path: process.env.NIUNIU_NETWORK_SCREENSHOT + '.licenses.png' });
  const licenseId = (await adminRequest(base, '/v1/admin/licenses?paged=1').then(r => r.json())).licenses[0].id;
  const route = await adminRequest(base, '/v1/admin/network-config?license_id=' + licenseId).then(r => r.json());
  assert.equal(route.inherit_global, false); assert.equal(route.proxies.length, 1);
  await page.locator('#network-nav').click(); await waitFor(page, '#node-stat-total', '2');
  const used = page.locator('#node-rows tr').filter({ hasText: '东京更新' });
  await used.getByRole('button', { name: '删除', exact: true }).click(); await page.locator('#node-delete-form').getByRole('button', { name: '确认删除' }).click();
  await waitFor(page, '#node-delete-error', '使用'); await page.locator('[data-close="node-delete-dialog"]').click();
  await page.setViewportSize({ width: 420, height: 900 });
  assert.equal(await page.locator('#network-page').evaluate(el => el.scrollWidth <= el.clientWidth), true);
});

test('route response loss preserves the draft and reopening reads the committed rule without retrying', async t => {
  const f = await fixture(t), { page, base } = f;
  await adminRequest(base, '/v1/admin/network-nodes', { action: 'import', proxies: [{ id: 'saved-only', label: '已保存的日本', endpoint: 'socks5://saved.example:1080' }] });
  await f.start(); await page.locator('#network-nav').click(); await page.locator('#network-config-edit').click();
  await page.locator('#route-node-results').getByRole('button', { name: '选择', exact: true }).click();
  await page.locator('#network-enabled').check(); let posts = 0;
  await page.route('**/v1/admin/network-routes', async route => { posts++; await route.fetch(); await route.abort('connectionfailed'); });
  await page.locator('#network-config-save').click(); await waitFor(page, '#network-config-error', '连接中断');
  assert.equal(posts, 1); assert.equal(await page.locator('#network-enabled').isChecked(), true);
  assert.match(await page.locator('#route-selected-nodes').innerText(), /已保存的日本/);
  await page.locator('[data-close="network-config-dialog"]').first().click();
  await page.locator('#network-config-edit').click(); await page.locator('#network-config-dialog').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#network-enabled').isChecked(), true);
  assert.match(await page.locator('#route-selected-nodes').innerText(), /已保存的日本/); assert.equal(posts, 1);
});

test('route validation and reverse-proxy failures remain actionable without losing the selected nodes', async t => {
  const f = await fixture(t), { page, base } = f;
  await adminRequest(base, '/v1/admin/network-nodes', { action: 'import', proxies: [{ id: 'invalid-test-node', endpoint: 'socks5://saved.example:1080' }] });
  await f.start(); await page.locator('#network-nav').click(); await page.locator('#network-config-edit').click();
  await page.locator('#network-enabled').check();
  await page.locator('#network-config-save').click(); await waitFor(page, '#network-config-error', '请选择主节点');
  await page.locator('#route-node-results').getByRole('button', { name: '选择', exact: true }).click();
  await page.route('**/v1/admin/network-routes', route => route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad gateway</h1>' }));
  await page.locator('#network-config-save').click(); await waitFor(page, '#network-config-error', 'HTTP 502');
  assert.match(await page.locator('#route-selected-nodes').innerText(), /invalid-test-node|saved\.example/);
  assert.equal(await page.locator('#network-config-save').isEnabled(), true);
});

test('batch checks have bounded concurrency and cancellation stops queued work', async t => {
  const f = await fixture(t), { page, base } = f;
  await adminRequest(base, '/v1/admin/network-nodes', { action: 'import', proxies: Array.from({ length: 8 }, (_, i) => ({ id: 'batch-' + i, endpoint: `http://node${i}.example:8080` })) });
  let active = 0, peak = 0, requests = 0;
  await page.route('**/v1/admin/network-config/test', async route => {
    requests++; active++; peak = Math.max(peak, active); await new Promise(resolve => setTimeout(resolve, 350)); active--;
    await route.fulfill({ json: { status: 'available', latency_ms: 12, exit_ip: '203.0.113.1', checked_at: new Date().toISOString() } }).catch(() => {});
  });
  await f.start(); await page.locator('#network-nav').click(); await waitFor(page, '#node-stat-total', '8');
  await page.locator('#node-test-page').click(); await page.waitForTimeout(80); await page.locator('#node-test-cancel').click();
  await page.waitForTimeout(450); assert.ok(requests <= 3); assert.ok(peak <= 3);
  await page.locator('#node-test-cancel').waitFor({ state: 'hidden' });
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

test('inline switches isolate an inherited customer and preserve rotation, pool and pre proxy', async t => {
  const f = await fixture(t), { page, base } = f;
  const first = await adminRequest(base, '/v1/admin/licenses', { label: '行内客户甲', days: 30 }).then(r => r.json());
  const second = await adminRequest(base, '/v1/admin/licenses', { label: '行内客户乙', days: 30 }).then(r => r.json());
  await adminRequest(base, '/v1/admin/network-nodes', { action: 'import', proxies: [
    { id: 'inline-main', label: '主节点', endpoint: 'socks5://main.example:1080' },
    { id: 'inline-pre', label: '前置节点', endpoint: 'socks5://pre.example:1080' },
    { id: 'inline-other', label: '备用节点', endpoint: 'socks5://other.example:1080' },
  ] });
  const global = { scope: 'global', enabled: true, rotation_enabled: true, selected_proxy_id: 'inline-main', pre_proxy_id: 'inline-pre', geo_provider: 'ipapi.co', node_ids: ['inline-main', 'inline-pre', 'inline-other'] };
  assert.equal((await adminRequest(base, '/v1/admin/network-routes', global)).status, 200);
  await f.start(); const row = page.locator(`[data-license-id="${first.id}"]`);
  const waitState = value => page.waitForFunction(({id,value})=>{const el=document.querySelector(`[data-license-id="${id}"] [role=switch]`);return el && !el.disabled && el.getAttribute('aria-checked')===value;},{id:first.id,value});
  await row.getByRole('switch').click(); await waitState('false');
  const read = id => adminRequest(base, '/v1/admin/network-config' + (id ? '?license_id=' + id : '')).then(r => r.json());
  const config = await read(first.id);
  assert.equal(config.enabled, false); assert.equal(config.inherit_global, false); assert.equal(config.rotation_enabled, true);
  assert.equal(config.pre_proxy_id, 'inline-pre'); assert.equal(config.geo_provider, 'ipapi.co'); assert.equal(config.proxies.length, 3);
  assert.equal((await read(second.id)).inherit_global, true); assert.equal((await read()).enabled, true);
  await row.getByRole('switch').click(); await waitState('true');
  assert.equal(await page.locator('#network-config-dialog').isVisible(), false);
  await row.locator('[data-inline-network=node]').click();
  await page.locator('#inline-node-picker [data-node-id=inline-other]').click();
  await waitFor(page, '#licenses', '备用节点'); await page.locator('#inline-node-picker').waitFor({state:'hidden'});
  const fixed = await read(first.id); assert.equal(fixed.rotation_enabled, false); assert.equal(fixed.selected_proxy_id, 'inline-other');
  assert.equal(fixed.pre_proxy_id, 'inline-pre'); assert.equal(fixed.proxies.length, 3); assert.equal(fixed.enabled, true);
  if (process.env.NIUNIU_NETWORK_SCREENSHOT) await page.screenshot({path: process.env.NIUNIU_NETWORK_SCREENSHOT + '.inline-list.png'});
});

test('inline picker searches a thousand saved nodes, paginates and enables only after choosing', async t => {
  const f = await fixture(t), { page, base } = f;
  const customer = await adminRequest(base, '/v1/admin/licenses', { label: '行内未选客户', days: 30 }).then(r => r.json());
  await adminRequest(base, '/v1/admin/network-nodes', { action: 'import', proxies: Array.from({length:1000}, (_, i) => ({
    id: 'inline-' + i, label: `${i % 2 ? '日本' : '香港'}-${String(i).padStart(4,'0')}`, endpoint: `socks5://inline${i}.example:1080`,
  })) });
  let writes = 0; page.on('request', req => { if (new URL(req.url()).pathname === '/v1/admin/network-routes') writes++; });
  await page.setViewportSize({width:1440,height:1000});
  await f.start(); const row = page.locator(`[data-license-id="${customer.id}"]`);
  await row.getByRole('switch').click();
  const picker = page.locator('#inline-node-picker'); await picker.waitFor({state:'visible'});
  await waitFor(page, '.inline-picker-footer', '共 1000');
  assert.equal(writes, 0); assert.equal(await row.getByRole('switch').getAttribute('aria-checked'), 'false');
  assert.equal(await picker.locator('.inline-node-choice').count(), 8);
  const first = await picker.locator('.inline-node-choice').first().getAttribute('data-node-id');
  await picker.getByRole('button', { name:'下一页' }).click(); await waitFor(page, '.inline-picker-footer', '第 2 页');
  assert.notEqual(await picker.locator('.inline-node-choice').first().getAttribute('data-node-id'), first);
  await picker.getByRole('searchbox').fill('日本'); await waitFor(page, '.inline-picker-footer', '共 500');
  await picker.getByRole('combobox', {name:'客户节点协议'}).selectOption('http'); await waitFor(page, '.inline-node-results', '没有匹配');
  await picker.getByRole('combobox', {name:'客户节点协议'}).selectOption('all'); await waitFor(page, '.inline-picker-footer', '共 500');
  await picker.getByRole('combobox', {name:'客户节点状态'}).selectOption('available'); await waitFor(page, '.inline-node-results', '没有匹配');
  await picker.getByRole('combobox', {name:'客户节点状态'}).selectOption('error'); await waitFor(page, '.inline-node-results', '没有匹配');
  await picker.getByRole('combobox', {name:'客户节点状态'}).selectOption('all'); await waitFor(page, '.inline-picker-footer', '共 500');
  if (process.env.NIUNIU_NETWORK_SCREENSHOT) await page.screenshot({path: process.env.NIUNIU_NETWORK_SCREENSHOT + '.inline-picker.png'});
  const chosen = await picker.locator('.inline-node-choice').first().getAttribute('data-node-id');
  await picker.locator('.inline-node-choice').first().click(); await picker.waitFor({state:'hidden'});
  await page.waitForFunction(id=>{const el=document.querySelector(`[data-license-id="${id}"] [role=switch]`);return el&&!el.disabled&&el.getAttribute('aria-checked')==='true';},customer.id);
  const saved = await adminRequest(base, '/v1/admin/network-config?license_id=' + customer.id).then(r=>r.json());
  assert.equal(saved.selected_proxy_id, chosen); assert.equal(saved.enabled,true); assert.equal(writes,1);
  await row.getByRole('switch').click();
  await page.waitForFunction(id=>{const el=document.querySelector(`[data-license-id="${id}"] [role=switch]`);return el&&!el.disabled&&el.getAttribute('aria-checked')==='false';},customer.id);
  await row.locator('[data-inline-network=node]').click(); await picker.locator('.inline-node-choice').first().waitFor();
  await page.keyboard.press('Escape'); await picker.waitFor({state:'hidden'});
  assert.equal(await row.locator('[data-inline-network=node]').getAttribute('aria-expanded'), 'false');
  await row.locator('[data-inline-network=node]').click(); await picker.locator('.inline-node-choice').first().click();
  await picker.waitFor({state:'hidden'}); await page.waitForFunction(id=>!document.querySelector(`[data-license-id="${id}"] [role=switch]`)?.disabled,customer.id);
  const disabled = await adminRequest(base, '/v1/admin/network-config?license_id=' + customer.id).then(r=>r.json());
  assert.equal(disabled.enabled, false, 'choosing while disabled must not enable the route');
});

test('inline failures refresh actual state, never retry a lost response, and reject stale picker writes', async t => {
  const f = await fixture(t), {page,base} = f;
  const customer = await adminRequest(base, '/v1/admin/licenses', {label:'行内异常客户',days:30}).then(r=>r.json());
  await adminRequest(base, '/v1/admin/network-nodes', {action:'import',proxies:[{id:'inline-reliable',label:'可靠节点',endpoint:'socks5://reliable.example:1080'}]});
  await f.start(); const row = page.locator(`[data-license-id="${customer.id}"]`), picker = page.locator('#inline-node-picker');
  await row.getByRole('switch').click(); await picker.locator('.inline-node-choice').waitFor();
  await page.route('**/v1/admin/network-routes', route=>route.fulfill({status:502,contentType:'text/html',body:'Bad gateway'}));
  await picker.locator('.inline-node-choice').click(); await waitFor(page,'#message','HTTP 502');
  await picker.waitFor({state:'hidden'}); assert.equal(await row.getByRole('switch').getAttribute('aria-checked'),'false');
  assert.equal(await row.getByRole('switch').isEnabled(),true);
  await page.unroute('**/v1/admin/network-routes');
  await row.locator('[data-inline-network=node]').click(); await picker.locator('.inline-node-choice').waitFor();
  await adminRequest(base,'/v1/admin/network-routes',{scope:'license',license_id:customer.id,enabled:false,rotation_enabled:false,selected_proxy_id:'inline-reliable',pre_proxy_id:'',geo_provider:'ipwho.is',node_ids:['inline-reliable']});
  await picker.locator('.inline-node-choice').click(); await waitFor(page,'#message','记录已被更新'); await picker.waitFor({state:'hidden'});
  let writes=0;
  await page.route('**/v1/admin/network-routes',async route=>{writes++;await route.fetch();await route.abort('connectionfailed');});
  await row.getByRole('switch').click(); await waitFor(page,'#message','连接中断');
  await page.waitForFunction(id=>{const el=document.querySelector(`[data-license-id="${id}"] [role=switch]`);return el&&!el.disabled&&el.getAttribute('aria-checked')==='true';},customer.id);
  assert.equal(writes,1); assert.equal(await row.getByRole('switch').isEnabled(),true);
});
