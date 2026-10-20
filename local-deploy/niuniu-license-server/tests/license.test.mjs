import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createPublicKey, verify, randomBytes, createHash, createDecipheriv } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import { createLicenseServer } from '../server.mjs';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const adminToken = 'test-only-' + 'x'.repeat(40);
const device = 'a'.repeat(64);
async function fixture(t, options = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'niuniu-license-test-'));
  let time = 1800000000;
  let server;
  let base;
  async function start() {
    server = createLicenseServer({ dataDir, privateKey: pem, adminToken, clock: () => time, ...options });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    base = 'http://127.0.0.1:' + server.address().port;
  }
  await start();
  const close = () => new Promise(resolve => server.close(resolve));
  t.after(async () => { await close(); rmSync(dataDir, { recursive: true, force: true }); });
  return {
    get base() { return base; },
    get server() { return server; },
    async request(path, body, auth = false, extra = {}) {
      if (body && ['/v1/activate', '/v1/refresh', '/v1/network-config/check'].includes(path)) body = { nonce: randomBytes(32).toString('hex'), ...body };
      const res = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { ...(auth ? { Authorization: 'Bearer ' + adminToken } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...extra }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const text = await res.text();
      let responseBody;
      try { responseBody = JSON.parse(text); } catch { responseBody = text; }
      return { status: res.status, body: responseBody, headers: res.headers };
    },
    advance(seconds) { time += seconds; },
    now() { return time; },
    async restart() { await close(); await start(); },
    async create(params = {}) { const r = await this.request('/v1/admin/licenses', { label: '测试客户', ...params }, true); assert.equal(r.status, 201); return r.body; },
  };
}
function claims(reply) {
  const [head, body, sig] = reply.certificate.split('.');
  assert.equal(verify(null, Buffer.from(head + '.' + body), publicKey, Buffer.from(sig, 'base64url')), true);
  assert.equal(JSON.parse(Buffer.from(head, 'base64url')).alg, 'EdDSA');
  return JSON.parse(Buffer.from(body, 'base64url'));
}
function networkClaims(reply, activationToken = reply.activation_token) {
  const encrypted = claims(reply).network_config_encrypted.split('.').map(value => Buffer.from(value, 'base64url'));
  const key = createHash('sha256').update('niuniu-network-config-v1:' + activationToken).digest();
  const decipher = createDecipheriv('aes-256-gcm', key, encrypted[0]); decipher.setAuthTag(encrypted[1]);
  return JSON.parse(Buffer.concat([decipher.update(encrypted[2]), decipher.final()]));
}
test('quick network check returns no certificate when unchanged and signed config immediately when route changes', async t => {
  const f = await fixture(t);
  const key = await f.create();
  const activated = await f.request('/v1/activate', { code: key.code, device_id: device, device_name: 'Fast route device' });
  const initialClaims = claims(activated.body);
  const initialConfig = networkClaims(activated.body);
  assert.equal(initialClaims.network_config_version, initialConfig.version);
  const request = { activation_id: initialClaims.activation_id, activation_token: activated.body.activation_token, device_id: device, network_config_version: initialConfig.version, nonce: randomBytes(32).toString('hex') };
  const unchanged = await f.request('/v1/network-config/check', request);
  assert.equal(unchanged.status, 200); assert.equal(unchanged.body.updated, false); assert.equal(unchanged.body.version, initialConfig.version);
  assert.equal('certificate' in unchanged.body, false);
  const changed = await f.request('/v1/admin/network-config', {
    enabled: true, rotation_enabled: false, selected_proxy_id: 'new-exit', pre_proxy_id: '', geo_provider: 'ipwho.is',
    proxies: [{ id: 'new-exit', label: 'new exit', endpoint: 'socks5h://new.example:1080', username: 'u', password: 'p' }],
  }, true);
  assert.equal(changed.status, 200);
  const quick = await f.request('/v1/network-config/check', request);
  assert.equal(quick.status, 200); assert.equal(quick.body.updated, true);
  const freshClaims = claims(quick.body);
  const freshConfig = networkClaims(quick.body, activated.body.activation_token);
  assert.equal(freshClaims.nonce, request.nonce);
  assert.equal(freshClaims.network_config_version, quick.body.version);
  assert.notEqual(quick.body.version, initialConfig.version);
  assert.equal(freshConfig.selected_proxy, 'socks5h://u:p@new.example:1080');
  const again = await f.request('/v1/network-config/check', { ...request, network_config_version: quick.body.version });
  assert.equal(again.body.updated, false, 'the same version is not repeatedly signed or written');
  assert.equal((await f.request('/v1/network-config/check', { ...request, activation_token: 'bad' })).status, 403);
});
test('Hysteria sharing options normalize for validation, persistence and existing desktop clients', async t => {
  const f = await fixture(t);
  const config = { enabled: true, rotation_enabled: false, selected_proxy_id: 'share', pre_proxy_id: '', geo_provider: 'ipwho.is', proxies: [
    { id: 'share', label: '分享节点', endpoint: 'hysteria2://proxy.example:443?peer=www.bing.com&insecure=1&fastopen=1&upmbps=55&downmbps=200&keepalive=60', password: 'test-share-auth' },
  ] };
  const saved = await f.request('/v1/admin/network-config', config, true);
  assert.equal(saved.status, 200);
  const url = new URL(saved.body.proxies[0].endpoint);
  assert.equal(url.searchParams.get('sni'), 'www.bing.com'); assert.equal(url.searchParams.get('insecure'), '1');
  assert.deepEqual([...url.searchParams.keys()].sort(), ['insecure', 'sni']);
  assert.doesNotMatch(JSON.stringify(saved.body), /test-share-auth/);
  const issued = await f.create();
  const activated = await f.request('/v1/activate', { code: issued.code, device_id: device, device_name: 'Share import test' });
  assert.equal(activated.status, 200);
  const delivered = new URL(networkClaims(activated.body).selected_proxy);
  assert.equal(decodeURIComponent(delivered.username), 'test-share-auth');
  assert.equal(delivered.searchParams.get('sni'), 'www.bing.com');
  assert.deepEqual([...delivered.searchParams.keys()].sort(), ['insecure', 'sni']);
  for (const suffix of ['&unknown=1', '&fastopen=bad', '&upmbps=-1', '&keepalive=oops']) {
    const bad = structuredClone(config); bad.proxies[0].endpoint += suffix;
    assert.equal((await f.request('/v1/admin/network-config', bad, true)).status, 400);
  }
  config.proxies[0].endpoint += '&sni=explicit.example';
  const explicit = await f.request('/v1/admin/network-config', config, true);
  assert.equal(explicit.status, 200);
  assert.equal(new URL(explicit.body.proxies[0].endpoint).searchParams.get('sni'), 'explicit.example');
});
test('global routing and per-license overrides select nodes, disable rotation, and keep Hysteria secrets private', async t => {
  const f = await fixture(t);
  const first = await f.create({ label: '网络路由甲客户' });
  const second = await f.create({ label: '网络路由乙客户' });
  const config = { enabled: true, rotation_enabled: false, selected_proxy_id: 'https', pre_proxy_id: 'pre', geo_provider: 'ipwho.is', proxies: [
    { id: 'pre', label: '前置', endpoint: 'socks5h://pre.example:1080', username: 'user', password: 'secret-pre' },
    { id: 'https', label: 'HTTPS', endpoint: 'https://exit.example:443', username: 'user', password: 'secret-main' },
    { id: 'hy', label: 'HY2', endpoint: 'hysteria2://hy.example:443?sni=cdn.example&obfs=salamander&obfs-password=secret-obfs', password: 'secret-hy' },
  ] };
  const saved = await f.request('/v1/admin/network-config', config, true);
  assert.equal(saved.status, 200);
  assert.equal(saved.body.rotation_enabled, false);
  assert.equal(saved.body.selected_proxy_id, 'https');
  assert.equal(saved.body.pre_proxy_id, 'pre');
  assert.doesNotMatch(JSON.stringify(saved.body), /secret-pre|secret-main|secret-obfs|secret-hy/);
  const inherited = await f.request('/v1/admin/network-config?license_id=' + first.id, undefined, true);
  assert.equal(inherited.body.inherit_global, true);
  assert.equal((await f.request('/v1/admin/network-config', { ...config, scope: 'license', license_id: first.id, enabled: false }, true)).status, 200);
  let activated = await f.request('/v1/activate', { code: first.code, device_id: device, device_name: 'Override device' });
  assert.equal(networkClaims(activated.body).enabled, false);
  activated = await f.request('/v1/activate', { code: second.code, device_id: device, device_name: 'Global device' });
  const route = networkClaims(activated.body);
  assert.equal(route.rotation_enabled, false);
  assert.equal(new URL(route.selected_proxy).hostname, 'exit.example');
  assert.equal(new URL(route.pre_proxy).hostname, 'pre.example');
  assert.equal((await f.request('/v1/admin/network-config', { scope: 'license', license_id: first.id, inherit_global: true }, true)).body.inherit_global, true);
  const search = await f.request('/v1/admin/network-config/licenses?query=' + encodeURIComponent('网络路由甲'), undefined, true);
  assert.equal(search.body.licenses[0].id, first.id);
  const invalidSelection = await f.request('/v1/admin/network-config', { ...config, selected_proxy_id: 'pre' }, true);
  assert.equal(invalidSelection.status, 400, 'same node cannot be primary and pre proxy');
  const rotating = await f.request('/v1/admin/network-config', { ...config, rotation_enabled: true }, true);
  assert.equal(rotating.status, 200);
  activated = await f.request('/v1/activate', { code: first.code, device_id: device, device_name: 'Restored global device' });
  const rotated = networkClaims(activated.body);
  assert.equal(rotated.proxies.length, 2, 'pre node is excluded from primary rotation');
  const hy = new URL(rotated.proxies.find(value => value.startsWith('hysteria2:')));
  assert.equal(decodeURIComponent(hy.username), 'secret-hy');
  assert.equal(hy.searchParams.get('obfs-password'), 'secret-obfs');
  const read = await f.request('/v1/admin/network-config', undefined, true);
  assert.doesNotMatch(JSON.stringify(read.body), /secret-pre|secret-main|secret-obfs|secret-hy/);
  const retained = await f.request('/v1/admin/network-config', { ...read.body, proxies: read.body.proxies.map(proxy => ({ ...proxy, username: '', password: '' })) }, true);
  assert.equal(retained.status, 200, 'blank fields preserve credentials and obfuscation password');
  const tcpOnlyPre = { ...config, pre_proxy_id: 'https', selected_proxy_id: 'hy' };
  assert.equal((await f.request('/v1/admin/network-config', tcpOnlyPre, true)).body.error, 'network_chain_requires_udp');
  await f.restart();
  assert.equal((await f.request('/v1/admin/network-config', undefined, true)).body.rotation_enabled, true);
});
test('authentication, payload validation, origin and secret exposure boundaries', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/health')).status, 200);
  assert.equal((await f.request('/v1/admin/licenses')).status, 401);
  assert.equal((await f.request('/v1/admin/licenses', { label: 'x' })).status, 401);
  assert.equal((await f.request('/v1/admin/licenses', { label: 'x', max_devices: 0 }, true)).status, 400);
  assert.equal((await f.request('/v1/admin/licenses', { label: 'x', permanent: 'yes' }, true)).status, 400);
  assert.equal((await f.request('/v1/admin/licenses', { label: 'x' }, true, { Origin: 'https://attacker.invalid' })).status, 403);
  assert.equal((await f.request('/v1/admin/licenses', { label: 'x'.repeat(9000) }, true)).status, 413);
  const key = await f.create();
  const list = await f.request('/v1/admin/licenses', undefined, true);
  assert.equal(list.status, 200);
  assert.equal(list.body.licenses[0].id, key.id);
  assert.deepEqual(list.body.licenses[0].activations, []);
  const raw = JSON.stringify(list.body);
  assert.ok(!raw.includes(key.code)); assert.ok(!raw.includes('code_hash')); assert.ok(!raw.includes('token_hash'));
  const pub = await f.request('/v1/admin/public-key', undefined, true);
  assert.equal(pub.body.public_key, createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }));
});

test('network proxy pool hot updates, redacts credentials, and encrypts per-device signed delivery', async t => {
  const f = await fixture(t);
  let result = await f.request('/v1/admin/network-config', undefined, true);
  assert.equal(result.status, 200);
  assert.equal(result.body.geo_provider, 'ipwho.is');
  assert.deepEqual(result.body.proxies, []);
  result = await f.request('/v1/admin/network-config', {
    enabled: true, rotation: 'round_robin', geo_provider: 'ipwho.is',
    proxies: [{ id: 'proxy-one', label: 'US exit', endpoint: 'socks5h://proxy.example:1080', username: 'agent', password: 'secret-credential' }],
  }, true);
  assert.equal(result.status, 200);
  assert.equal(result.body.proxies[0].password_configured, true);
  assert.equal(result.body.proxies[0].username_configured, true);
  assert.doesNotMatch(JSON.stringify(result.body), /secret-credential|agent/);
  result = await f.request('/v1/admin/network-config', {
    enabled: true, rotation: 'round_robin', geo_provider: 'ipwho.is',
    proxies: [{ id: 'proxy-one', label: 'US exit', endpoint: 'socks5h://proxy.example:1080', username: '', password: '' }],
  }, true);
  assert.equal(result.body.proxies[0].password_configured, true, 'empty password preserves the saved secret');
  const key = await f.create();
  const activated = await f.request('/v1/activate', { code: key.code, device_id: device, device_name: 'Proxy config device' });
  const activatedClaims = claims(activated.body);
  assert.equal(activated.status, 200);
  assert.doesNotMatch(JSON.stringify(activatedClaims), /secret-credential|agent/);
  assert.ok(activatedClaims.network_config_encrypted);
  const refreshed = await f.request('/v1/refresh', { device_id:device, activation_id:activatedClaims.activation_id, activation_token:activated.body.activation_token });
  const refreshedClaims = claims(refreshed.body);
  assert.notEqual(refreshedClaims.network_config_encrypted, activatedClaims.network_config_encrypted, 'credential-bound ciphertext uses a fresh nonce');
  assert.equal('network_config' in refreshedClaims, false);
  assert.doesNotMatch(JSON.stringify(refreshedClaims), /secret-credential|agent/);
  assert.equal((await f.request('/v1/admin/network-config', { enabled:true, rotation:'bad', geo_provider:'ipwho.is', proxies:[] }, true)).status, 400);
  assert.equal((await f.request('/v1/admin/network-config', { enabled:true, rotation:'random', geo_provider:'ipwho.is', proxies:[] }, true)).body.error, 'network_proxy_required');
  assert.equal((await f.request('/v1/admin/network-config', { enabled:false, rotation:'random', geo_provider:'ipwho.is', proxies:[{id:'bad',label:'bad',endpoint:'file:///etc/passwd'}] }, true)).body.error, 'invalid_network_proxy');
});
test('admin route accepts both slash styles and caches static assets briefly', async t => {
  const f = await fixture(t);
  const slashless = await f.request('/admin');
  assert.equal(slashless.status, 200);
  assert.match(slashless.body, /授权管理/);
  assert.equal(slashless.headers.get('cache-control'), 'no-cache');
  assert.match(slashless.headers.get('content-security-policy'), /img-src 'self'/);
  const page = await f.request('/admin/');
  assert.equal(page.status, 200);
  assert.equal(page.body, slashless.body);
  assert.match(page.body, /授权管理/);
  assert.equal(page.headers.get('cache-control'), 'no-cache');
  const versionedScript = page.body.match(/src="(\/admin\/app\.js\?v=[a-f0-9]+)"/)[1];
  const versioned = await f.request(versionedScript);
  assert.match(versioned.headers.get('cache-control'), /immutable/);
  assert.match(versioned.headers.get('content-encoding'), /gzip/);
  const revalidated = await f.request(versionedScript, undefined, false, { 'If-None-Match':versioned.headers.get('etag') });
  assert.equal(revalidated.status, 304);
  const identity = await f.request(versionedScript, undefined, false, { 'Accept-Encoding':'gzip;q=0' });
  assert.equal(identity.headers.get('content-encoding'), null);
  assert.equal(identity.body, versioned.body);
  const asset = await f.request('/admin/app.js');
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('cache-control'), /max-age=300/);
  const favicon = await f.request('/admin/favicon.ico');
  assert.equal(favicon.status, 200);
  assert.equal(favicon.headers.get('content-type'), 'image/x-icon');
  assert.match(favicon.headers.get('cache-control'), /max-age=300/);
  const captcha = await f.request('/v1/admin/captcha');
  assert.equal(captcha.headers.get('cache-control'), 'no-store');
  const list = await f.request('/v1/admin/licenses', undefined, true);
  assert.equal(list.headers.get('cache-control'), 'no-store');
});
test('request logs identify refresh triggers without recording credentials or device identifiers', async t => {
  const lines = [];
  const originalLog = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try {
    const f = await fixture(t);
    const key = await f.create();
    const activated = await f.request('/v1/activate', { code: key.code, device_id: device, device_name: 'Log test' }, false, { 'X-License-Trigger': 'activate' });
    const c = claims(activated.body);
    await f.request('/v1/refresh', { device_id: device, activation_id: c.activation_id, activation_token: activated.body.activation_token }, false, { 'X-License-Trigger': 'periodic' });
    await f.request('/v1/refresh', { device_id: device, activation_id: c.activation_id, activation_token: activated.body.activation_token }, false, { 'X-License-Trigger': 'launch' });
  } finally {
    console.log = originalLog;
  }
  const output = lines.join('\n');
  assert.match(output, /"path":"\/v1\/activate"/);
  assert.match(output, /"path":"\/v1\/refresh".*"trigger":"periodic"/);
  assert.match(output, /"path":"\/v1\/refresh".*"trigger":"launch"/);
  assert.doesNotMatch(output, /NN-|test-only-|activation_token|device_id|"code"/);
});
test('first activation starts term, binds one device and survives restart', async t => {
  const f = await fixture(t); const key = await f.create();
  f.advance(10 * 86400);
  const activated = await f.request('/v1/activate', { code: key.code.toLowerCase(), device_id: device, device_name: 'Windows 测试机' });
  assert.equal(activated.status, 200);
  const c = claims(activated.body);
  assert.equal(c.exp - c.iat, 7 * 86400); assert.equal(c.expires_at - c.iat, 30 * 86400);
  assert.equal(c.refresh_after - c.iat, 15 * 60); assert.equal(c.device_id, device);
  assert.equal((await f.request('/v1/activate', { code: key.code, device_id: 'b'.repeat(64), device_name: '第二台' })).status, 409);
  await f.restart();
  f.advance(86400);
  const body = { device_id: device, activation_id: c.activation_id, activation_token: activated.body.activation_token };
  const renewed = await f.request('/v1/refresh', body);
  assert.equal(renewed.status, 200); assert.equal(claims(renewed.body).exp, c.exp + 86400);
  assert.equal((await f.request('/v1/refresh', { ...body, device_id: 'b'.repeat(64) })).status, 403);
  assert.equal((await f.request('/v1/refresh', { ...body, activation_token: 'bad' })).status, 403);
});
test('expiry, renewal, signed revocation, unbinding and reactivation', async t => {
  const f = await fixture(t); const key = await f.create({ days: 1 });
  const first = await f.request('/v1/activate', { code: key.code, device_id: device, device_name: 'Mac' });
  const c = claims(first.body); assert.equal(c.exp, c.expires_at);
  const body = { device_id: device, activation_id: c.activation_id, activation_token: first.body.activation_token };
  f.advance(86400);
  assert.equal(claims((await f.request('/v1/refresh', body)).body).status, 'expired');
  assert.equal((await f.request('/v1/activate', { code: key.code, device_id: device, device_name: 'Mac' })).status, 403);
  assert.equal((await f.request('/v1/admin/licenses/' + key.id, { action: 'renew', days: 30 }, true)).status, 200);
  assert.equal(claims((await f.request('/v1/refresh', body)).body).status, 'active');
  await f.request('/v1/admin/licenses/' + key.id, { action: 'set_disabled', disabled: true }, true);
  assert.equal(claims((await f.request('/v1/refresh', body)).body).status, 'revoked');
  await f.request('/v1/admin/licenses/' + key.id, { action: 'set_disabled', disabled: false }, true);
  assert.equal(claims((await f.request('/v1/refresh', body)).body).status, 'active');
  await f.request('/v1/admin/licenses/' + key.id, { action: 'unbind', activation_id: c.activation_id }, true);
  assert.equal(claims((await f.request('/v1/refresh', body)).body).status, 'revoked');
  const second = await f.request('/v1/activate', { code: key.code, device_id: 'b'.repeat(64), device_name: '换机' });
  assert.equal(second.status, 200); assert.equal(claims(second.body).expires_at, c.expires_at + 30 * 86400);
});
test('renewal supports guarded reductions for active and pending licenses', async t => {
  const f = await fixture(t); const active = await f.create({ days: 30 }); const pending = await f.create({ days: 10 });
  const first = await f.request('/v1/activate', { code: active.code, device_id: device, device_name: 'Mac' });
  const initialExpiry = claims(first.body).expires_at;
  assert.equal((await f.request('/v1/admin/licenses/' + active.id, { action: 'renew', days: -5 }, true)).status, 200);
  let rows = (await f.request('/v1/admin/licenses', undefined, true)).body.licenses;
  assert.equal(rows.find(row => row.id === active.id).expires_at, initialExpiry - 5 * 86400);
  assert.equal((await f.request('/v1/admin/licenses/' + pending.id, { action: 'renew', days: -3 }, true)).status, 200);
  rows = (await f.request('/v1/admin/licenses', undefined, true)).body.licenses;
  assert.equal(rows.find(row => row.id === pending.id).days, 7);
  assert.equal((await f.request('/v1/admin/licenses/' + pending.id, { action: 'renew', days: -7 }, true)).status, 409);
  f.advance(26 * 86400);
  const activeRow = rows.find(row => row.id === active.id);
  assert.equal((await f.request('/v1/admin/licenses/' + active.id, { action: 'renew', days: -1 }, true)).status, 409);
  assert.equal((await f.request('/v1/admin/licenses/' + active.id, { action: 'renew', days: 30 }, true)).status, 200);
  rows = (await f.request('/v1/admin/licenses', undefined, true)).body.licenses;
  assert.equal(rows.find(row => row.id === active.id).expires_at, f.now() + 30 * 86400);
  const bulk = await f.request('/v1/admin/licenses/bulk', { ids: [active.id], action: 'renew', days: -31, dry_run: true }, true);
  assert.equal(bulk.status, 409);
  assert.equal((await f.request('/v1/admin/licenses/' + active.id, { action: 'renew', days: -36501 }, true)).status, 400);
  assert.equal(activeRow.expires_at, initialExpiry - 5 * 86400);
});
test('permanent grants still need a seven day lease; device allocation is atomic', async t => {
  const f = await fixture(t); const key = await f.create({ permanent: true });
  const results = await Promise.all(['b', 'c'].map(ch => f.request('/v1/activate', { code: key.code, device_id: ch.repeat(64), device_name: ch })));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  const active = results.find(r => r.status === 200); const c = claims(active.body);
  assert.equal(c.expires_at, null); assert.equal(c.exp - c.iat, 7 * 86400);
  const again = await f.request('/v1/activate', { code: key.code, device_id: c.device_id, device_name: '重装后' });
  assert.equal(again.status, 200); assert.equal(claims(again.body).activation_id, c.activation_id);
});
test('rate limits apply to unauthorized activation attempts', async t => {
  const f = await fixture(t, { rateLimit: 2 });
  await f.request('/v1/activate', {}); await f.request('/v1/activate', {});
  const result = await f.request('/v1/activate', {});
  assert.equal(result.status, 429); assert.equal(result.headers.get('Retry-After'), '60');
});

test('admin authentication throttles repeated invalid tokens', async t => {
  const f = await fixture(t);
  const responses = [];
  for (let i = 0; i < 11; i += 1) responses.push(await f.request('/v1/admin/licenses', undefined, false));
  assert.equal(responses.slice(0, 10).every(r => r.status === 401), true);
  assert.equal(responses[10].status, 429);
  assert.equal(responses[10].headers.get('Retry-After'), '60');
  assert.equal((await f.request('/v1/admin/licenses', undefined, true)).status, 200);
});

test('admin login requires a one-time IP-bound captcha and rate limits failures', async t => {
  const f = await fixture(t, { rateLimit: 120 });
  const challenge = await f.request('/v1/admin/captcha');
  assert.equal(challenge.status, 200);
  assert.match(challenge.body.question, /^\d+ \+ \d+ = \?$/);
  const answer = challenge.body.question.match(/^(\d+) \+ (\d+) =/).slice(1).map(Number).reduce((a, b) => a + b);
  assert.equal((await f.request('/v1/admin/login', { token: adminToken, captcha_id: challenge.body.id, captcha_answer: String(answer) })).status, 200);
  assert.equal((await f.request('/v1/admin/login', { token: adminToken, captcha_id: challenge.body.id, captcha_answer: String(answer) })).status, 401);
  const wrong = await f.request('/v1/admin/captcha');
  assert.equal((await f.request('/v1/admin/login', { token: adminToken, captcha_id: wrong.body.id, captcha_answer: '999' })).status, 401);
  assert.equal((await f.request('/v1/admin/login', { token: 'wrong', captcha_id: wrong.body.id, captcha_answer: '999' }, false, { Origin: 'https://attacker.invalid' })).status, 403);
  const headers = await f.request('/v1/admin/captcha');
  assert.equal(headers.headers.get('content-security-policy')?.includes("frame-ancestors 'none'"), true);
});

test('bulk preview, renewal and replay protection preserve permanent and disabled licenses', async t => {
  const f = await fixture(t);
  const active = await f.create({ days: 30 }); const pending = await f.create({ days: 10 }); const permanent = await f.create({ permanent: true });
  const first = await f.request('/v1/activate', { code: active.code, device_id: device, device_name: 'Mac' }); const c = claims(first.body);
  await f.request('/v1/admin/licenses/' + active.id, { action: 'set_disabled', disabled: true }, true);
  const ids = [active.id, pending.id, permanent.id]; const body = { ids, action: 'renew', days: 30, dry_run: true };
  const preview = await f.request('/v1/admin/licenses/bulk', body, true);
  assert.equal(preview.status, 200); assert.equal(preview.body.changed, 2); assert.equal(preview.body.skipped, 1);
  let list = (await f.request('/v1/admin/licenses', undefined, true)).body.licenses;
  assert.equal(list.find(r => r.id === active.id).expires_at, c.expires_at);
  const expected_revisions = Object.fromEntries(preview.body.items.map(r => [r.id, r.revision]));
  const applied = await f.request('/v1/admin/licenses/bulk', { ...body, dry_run: false, expected_revisions }, true); assert.equal(applied.status, 200);
  list = (await f.request('/v1/admin/licenses', undefined, true)).body.licenses;
  assert.equal(list.find(r => r.id === active.id).expires_at, c.expires_at + 30 * 86400);
  assert.equal(list.find(r => r.id === active.id).disabled, 1);
  assert.equal(list.find(r => r.id === pending.id).days, 40);
  assert.equal(list.find(r => r.id === permanent.id).days, null);
  assert.equal((await f.request('/v1/admin/licenses/bulk', { ...body, dry_run: false, expected_revisions }, true)).status, 409);
  assert.equal((await f.request('/v1/admin/licenses/bulk', body)).status, 401);
  assert.equal((await f.request('/v1/admin/licenses/bulk', { ...body, dry_run: false }, true)).body.error, 'preview_required');
});
test('batch validation is atomic for conflicts, missing records and occupied device limits', async t => {
  const f = await fixture(t); const a = await f.create({ max_devices: 3 }); const b = await f.create({ max_devices: 3 });
  await f.request('/v1/activate', { code: b.code, device_id: device, device_name: 'Mac 1' });
  await f.request('/v1/activate', { code: b.code, device_id: 'b'.repeat(64), device_name: 'Mac 2' });
  const initial = (await f.request('/v1/admin/licenses', undefined, true)).body.licenses;
  let result = await f.request('/v1/admin/licenses/bulk', { ids: [a.id, b.id], action: 'set_devices', max_devices: 1, dry_run: true }, true);
  assert.equal(result.status, 409); assert.equal(result.body.error, 'device_limit_below_bound');
  const body = { ids: [a.id, b.id], action: 'set_disabled', disabled: true, dry_run: true };
  const preview = (await f.request('/v1/admin/licenses/bulk', body, true)).body;
  await f.request('/v1/admin/licenses/' + b.id, { action: 'set_devices', max_devices: 4 }, true);
  const expected_revisions = Object.fromEntries(preview.items.map(r => [r.id, r.revision]));
  result = await f.request('/v1/admin/licenses/bulk', { ...body, dry_run: false, expected_revisions }, true); assert.equal(result.status, 409);
  const after = (await f.request('/v1/admin/licenses', undefined, true)).body.licenses;
  assert.equal(after.find(r => r.id === a.id).disabled, 0); assert.equal(after.find(r => r.id === b.id).disabled, 0);
  assert.equal(after.find(r => r.id === a.id).revision, initial.find(r => r.id === a.id).revision);
  assert.equal((await f.request('/v1/admin/licenses/bulk', { ...body, ids: [a.id, '00000000-0000-0000-0000-000000000000'] }, true)).status, 404);
  for (const ids of [[], [a.id, a.id], Array(101).fill(a.id), ['__proto__']]) assert.equal((await f.request('/v1/admin/licenses/bulk', { ...body, ids }, true)).status, 400);
});
test('editing label, device cap and expiry preserves activation credentials and validates revisions', async t => {
  const f = await fixture(t); const key = await f.create();
  const first = await f.request('/v1/activate', { code: key.code, device_id: device, device_name: 'Retained device' }); const c = claims(first.body);
  const row = (await f.request('/v1/admin/licenses', undefined, true)).body.licenses[0];
  const expiry = c.expires_at + 90 * 86400;
  const edit = { action: 'edit', label: 'Edited 客户 <script>', max_devices: 3, validity: 'expiry', expires_at: expiry, expected_revision: row.revision };
  assert.equal((await f.request('/v1/admin/licenses/' + key.id, edit, true)).status, 200);
  assert.equal((await f.request('/v1/admin/licenses/' + key.id, edit, true)).body.error, 'revision_conflict');
  const fresh = claims((await f.request('/v1/refresh', { device_id: device, activation_id: c.activation_id, activation_token: first.body.activation_token })).body);
  assert.equal(fresh.label, edit.label); assert.equal(fresh.expires_at, expiry); assert.equal(fresh.status, 'active');
  assert.equal((await f.request('/v1/admin/licenses/' + key.id, { ...edit, expected_revision: undefined, max_devices: 0 }, true)).status, 400);
  assert.equal((await f.request('/v1/admin/licenses/' + key.id, { ...edit, expected_revision: undefined, validity: 'days', days: 5 }, true)).status, 400);
  assert.equal((await f.request('/v1/admin/licenses/' + key.id, { ...edit, expected_revision: undefined, validity: 'permanent' }, true)).status, 200);
  assert.equal(claims((await f.request('/v1/refresh', { device_id: device, activation_id: c.activation_id, activation_token: first.body.activation_token })).body).expires_at, null);
});
test('bulk enable and seat update apply only to selected rows after preview', async t => {
  const f = await fixture(t); const a = await f.create(); const b = await f.create(); const other = await f.create();
  async function apply(fields) {
    const body = { ids: [a.id, b.id], ...fields, dry_run: true }; const pre = (await f.request('/v1/admin/licenses/bulk', body, true)).body;
    return f.request('/v1/admin/licenses/bulk', { ...body, dry_run: false, expected_revisions: Object.fromEntries(pre.items.map(r => [r.id, r.revision])) }, true);
  }
  assert.equal((await apply({ action: 'set_disabled', disabled: true })).body.changed, 2);
  assert.equal((await apply({ action: 'set_devices', max_devices: 5 })).body.changed, 2);
  assert.equal((await apply({ action: 'set_disabled', disabled: false })).body.changed, 2);
  const list = (await f.request('/v1/admin/licenses', undefined, true)).body.licenses;
  for (const id of [a.id, b.id]) { assert.equal(list.find(r => r.id === id).max_devices, 5); assert.equal(list.find(r => r.id === id).disabled, 0); }
  assert.equal(list.find(r => r.id === other.id).max_devices, 1); assert.equal(list.find(r => r.id === other.id).revision, 0);
});
test('device registration, activation confirmation and guarded deletion are explicit', async t => {
  const f = await fixture(t); const key = await f.create({ max_devices: 2 });
  let row = (await f.request('/v1/admin/licenses', undefined, true)).body.licenses[0];
  const deviceId = 'c'.repeat(64);
  const bind = await f.request('/v1/admin/licenses/' + key.id + '/bind', { device_id: deviceId, device_name: '预登记 Mac', expected_revision: row.revision }, true);
  assert.equal(bind.status, 200);
  row = (await f.request('/v1/admin/licenses', undefined, true)).body.licenses[0];
  assert.equal(row.activations[0].confirmed, 0); assert.equal(row.activations[0].unbound, 0);
  const activated = await f.request('/v1/activate', { code: key.code, device_id: deviceId, device_name: 'MacBook 已激活' });
  assert.equal(activated.status, 200);
  row = (await f.request('/v1/admin/licenses', undefined, true)).body.licenses[0];
  assert.equal(row.activations[0].confirmed, 1); assert.equal(row.activations[0].device_name, 'MacBook 已激活');
  assert.equal((await f.request('/v1/admin/licenses/' + key.id + '/bind', { device_id: deviceId, device_name: '重复', expected_revision: row.revision }, true)).body.error, 'device_already_bound');
  assert.equal((await f.request('/v1/admin/licenses/' + key.id + '/delete', { expected_revision: row.revision }, true)).body.error, 'disable_before_delete');
  await f.request('/v1/admin/licenses/' + key.id, { action: 'set_disabled', disabled: true, expected_revision: row.revision }, true);
  row = (await f.request('/v1/admin/licenses', undefined, true)).body.licenses[0];
  assert.equal((await f.request('/v1/admin/licenses/' + key.id + '/delete', { expected_revision: row.revision }, true)).body.error, 'unbind_before_delete');
  await f.request('/v1/admin/licenses/' + key.id, { action: 'unbind', activation_id: row.activations[0].id, expected_revision: row.revision }, true);
  row = (await f.request('/v1/admin/licenses', undefined, true)).body.licenses[0];
  assert.equal((await f.request('/v1/admin/licenses/' + key.id + '/delete', { expected_revision: row.revision }, true)).status, 200);
  assert.equal((await f.request('/v1/admin/licenses', undefined, true)).body.licenses.length, 0);
});

test('rebinding the same device restores its saved client credential', async t => {
  const f = await fixture(t); const key = await f.create();
  const first = await f.request('/v1/activate', { code: key.code, device_id: device, device_name: 'MacBook' });
  const firstClaims = claims(first.body);
  let row = (await f.request('/v1/admin/licenses', undefined, true)).body.licenses[0];
  assert.equal((await f.request('/v1/admin/licenses/' + key.id, { action: 'unbind', activation_id: firstClaims.activation_id, expected_revision: row.revision }, true)).status, 200);
  const revoked = await f.request('/v1/refresh', { device_id: device, activation_id: firstClaims.activation_id, activation_token: first.body.activation_token });
  assert.equal(claims(revoked.body).status, 'revoked');
  row = (await f.request('/v1/admin/licenses', undefined, true)).body.licenses[0];
  assert.equal((await f.request('/v1/admin/licenses/' + key.id + '/bind', { device_id: device, device_name: 'MacBook restored', expected_revision: row.revision }, true)).status, 200);
  const restored = await f.request('/v1/refresh', { device_id: device, activation_id: firstClaims.activation_id, activation_token: first.body.activation_token });
  assert.equal(restored.status, 200);
  assert.equal(claims(restored.body).status, 'active');
  assert.equal(claims(restored.body).activation_id, firstClaims.activation_id);
});

 test('proxy credentials preserve significant spaces through persistence and encrypted delivery', async t => {
  const f=await fixture(t);
  const password='  significant spaces  ';
  const settings={enabled:true,rotation:'round_robin',geo_provider:'ipwho.is',proxies:[{id:'spaces',endpoint:'socks5h://proxy.example:1080',username:'proxyuser',password}]};
  assert.equal((await f.request('/v1/admin/network-config',settings,true)).status,200);
  await f.restart();
  const license=await f.create();
  const activated=(await f.request('/v1/activate',{code:license.code,device_id:device,device_name:'Credential device'})).body;
  const c=claims(activated);
  const [iv,tag,encrypted]=c.network_config_encrypted.split('.').map(part=>Buffer.from(part,'base64url'));
  const key=createHash('sha256').update('niuniu-network-config-v1:'+activated.activation_token).digest();
  const decipher=createDecipheriv('aes-256-gcm',key,iv);decipher.setAuthTag(tag);
  const value=JSON.parse(Buffer.concat([decipher.update(encrypted),decipher.final()]).toString());
  assert.equal(decodeURIComponent(new URL(value.proxies[0]).password),password);
 });
 test('summary refreshes after mutations and diagnostic responses carry correlation and timing',async t=>{
  const f=await fixture(t);
  assert.equal((await f.request('/v1/admin/summary',undefined,true)).body.all,0);
  await f.create();
  const summary=await f.request('/v1/admin/summary',undefined,true);
  assert.equal(summary.body.all,1);
  assert.match(summary.headers.get('x-request-id'),/^[a-f0-9]{16}$/);
  assert.match(summary.headers.get('server-timing'),/^app;dur=/);
  const root=await f.request('/');assert.equal(root.status,200);assert.match(root.body,/授权管理/);
  assert.equal((await f.request('/favicon.ico')).headers.get('content-type'),'image/x-icon');
 });

test('interrupted request uploads are correlated and logged without exposing their body',async t=>{
  const f=await fixture(t);let resolve, timer;
  const logged=new Promise((done,reject)=>{resolve=done;timer=setTimeout(()=>reject(new Error('aborted request was not logged')),2000);});
  const original=console.log;
  console.log=line=>{const entry=JSON.parse(line);if(entry.event==='request_aborted')resolve(entry);};
  const socket=createConnection({host:'127.0.0.1',port:new URL(f.base).port});
  try {
    await once(socket,'connect');const received=once(f.server,'request');
    socket.write('POST /v1/admin/network-config HTTP/1.1\r\nHost: '+new URL(f.base).host+'\r\nAuthorization: Bearer '+adminToken+'\r\nContent-Type: application/json\r\nContent-Length: 10000\r\n\r\n{"password":"test-upload-secret"');
    await received;socket.destroy();
    const entry=await logged;assert.equal(entry.status,499);assert.match(entry.request_id,/^[a-f0-9]{16}$/);
    assert.equal(entry.path,'/v1/admin/network-config');assert.doesNotMatch(JSON.stringify(entry),/test-upload-secret/);
  } finally { clearTimeout(timer);socket.destroy();console.log=original; }
});
