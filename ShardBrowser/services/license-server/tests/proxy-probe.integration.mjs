import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer as httpsServer } from 'node:https';
import { createServer as tcpServer } from 'node:net';
import { createSocket } from 'node:dgram';
import { readFileSync, mkdtempSync, rmSync, writeFileSync, copyFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { probeProxy, probeOutbound } from '../proxy-probe.mjs';
import { createLicenseServer } from '../server.mjs';

// Generate test TLS credentials outside the source and package trees.
const tempDir = mkdtempSync(join(tmpdir(), 'niuniu-probe-tls-'));
const certPath = join(tempDir, 'cert.pem'), keyPath = join(tempDir, 'key.pem');
if (process.env.NIUNIU_TEST_TLS_DIR) {
  copyFileSync(join(process.env.NIUNIU_TEST_TLS_DIR, 'cert.pem'), certPath);
  copyFileSync(join(process.env.NIUNIU_TEST_TLS_DIR, 'key.pem'), keyPath);
} else {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyPath, '-out', certPath,
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-days', '1'], { stdio: 'ignore' });
}
const cert = readFileSync(certPath), key = readFileSync(keyPath);
const enginePath = process.env.PROXY_ENGINE_PATH || 'sing-box';
let target, engine, engineClosed, options, nodes, targetHits = 0;
const remainingProbeFiles = () => readdirSync(tmpdir()).filter(name => name.startsWith('niuniu-proxy-probe-')).sort();
async function port(udp = false) {
  const socket = udp ? createSocket('udp4') : tcpServer();
  if (udp) socket.bind(0, '127.0.0.1'); else socket.listen(0, '127.0.0.1');
  await once(socket, udp ? 'listening' : 'listening');
  const value = socket.address().port; await new Promise(resolve => socket.close(resolve)); return value;
}
before(async () => {
  target = httpsServer({ key, cert }, (req, res) => { targetHits++; res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ip":"203.0.113.19"}'); });
  target.listen(0, '127.0.0.1'); await once(target, 'listening');
  options = { enginePath, targetUrl: `https://127.0.0.1:${target.address().port}/`, targetCa: cert, timeoutMs: 2000 };
  const ports = await Promise.all([port(), port(), port(), port(true)]);
  nodes = ports.map((port, i) => ({ id: `node-${i}`, endpoint: `${['socks5', 'http', 'https', 'hysteria2'][i]}://127.0.0.1:${port}${i > 1 ? '?sni=localhost&insecure=1' : ''}`, username: i === 3 ? '' : 'probe-user', password: 'probe-password' }));
  const tls = { enabled: true, certificate_path: certPath, key_path: keyPath };
  const fixtureConfig = join(tempDir, 'fixture.json');
  writeFileSync(fixtureConfig, JSON.stringify({ log: { disabled: true },
    inbounds: ports.map((listen_port, i) => ({ type: ['socks', 'http', 'http', 'hysteria2'][i], listen: '127.0.0.1', listen_port,
      ...(i < 3 ? { users: [{ username: 'probe-user', password: 'probe-password' }] } : { users: [{ password: 'probe-password' }] }), ...(i > 1 ? { tls } : {}) })),
    outbounds: [{ type: 'direct', tag: 'direct' }], route: { final: 'direct' } }), { mode: 0o600 });
  engine = spawn(enginePath, ['run', '-c', fixtureConfig], { stdio: ['ignore', 'ignore', 'pipe'] });
  engineClosed = new Promise(resolve => engine.once('close', resolve));
  let logs = ''; engine.stderr.on('data', chunk => { logs += chunk; });
  for (let attempt = 0; attempt < 100; attempt++) {
    const { createConnection } = await import('node:net');
    const ready = await new Promise(resolve => { const s = createConnection(ports[0], '127.0.0.1'); s.once('connect', () => { s.destroy(); resolve(true); }); s.once('error', () => resolve(false)); });
    if (ready) return;
    if (engine.exitCode !== null) throw new Error('Fixture engine failed: ' + logs);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error('Fixture engine did not start: ' + logs);
});
after(async () => { engine?.kill(); await engineClosed; await new Promise(resolve => target?.close(resolve)); rmSync(tempDir, { recursive: true, force: true }); });

test('real SOCKS5, HTTP, HTTPS and Hysteria 2 authenticated requests report latency and exit IP', async () => {
  const beforeFiles = remainingProbeFiles();
  for (const node of nodes) {
    const before = targetHits, result = await probeProxy(node, options);
    assert.equal(result.status, 'available', JSON.stringify({ endpoint: node.endpoint, result }));
    assert.equal(result.exit_ip, '203.0.113.19'); assert.ok(result.latency_ms > 0); assert.equal(targetHits, before + 1);
  }
  assert.deepEqual(remainingProbeFiles(), beforeFiles, 'successful probes remove temporary credentials');
});
test('wrong credentials, closed ports, timeouts, missing engine and cancellation cannot pass as available', async t => {
  const beforeFiles = remainingProbeFiles();
  const wrong = await probeProxy({ ...nodes[1], password: 'incorrect-secret' }, options);
  assert.equal(wrong.status, 'unavailable'); assert.match(wrong.error, /认证失败/);
  assert.doesNotMatch(JSON.stringify(wrong), /incorrect-secret|probe-password|probe-user/);
  const refused = await probeProxy({ ...nodes[0], endpoint: `socks5://127.0.0.1:${await port()}` }, options);
  assert.equal(refused.status, 'unavailable'); assert.equal(refused.latency_ms, null);
  const sockets = new Set(), stalled = tcpServer(socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  stalled.listen(0, '127.0.0.1'); await once(stalled, 'listening');
  t.after(() => { for (const socket of sockets) socket.destroy(); stalled.close(); });
  const timeout = await probeProxy({ ...nodes[0], endpoint: `socks5://127.0.0.1:${stalled.address().port}` }, { ...options, timeoutMs: 300 });
  assert.equal(timeout.status, 'timeout'); assert.equal(timeout.latency_ms, null);
  const missing = await probeProxy(nodes[0], { ...options, enginePath: '/missing/niuniu-probe-engine' });
  assert.equal(missing.status, 'error'); assert.match(missing.error, /未安装/);
  const controller = new AbortController(); controller.abort();
  assert.equal((await probeProxy(nodes[0], { ...options, signal: controller.signal })).status, 'cancelled');
  const activeController = new AbortController();
  const running = probeProxy({ ...nodes[0], endpoint: `socks5://127.0.0.1:${stalled.address().port}` }, { ...options, signal: activeController.signal });
  let configDirectory;
  for (let attempt = 0; attempt < 100; attempt++) {
    configDirectory = remainingProbeFiles().find(name => !beforeFiles.includes(name));
    if (configDirectory) break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(configDirectory, 'running probe writes a private configuration');
  assert.equal(statSync(join(tmpdir(), configDirectory)).mode & 0o777, 0o700);
  assert.equal(statSync(join(tmpdir(), configDirectory, 'config.json')).mode & 0o777, 0o600);
  activeController.abort();
  assert.equal((await running).status, 'cancelled');
  assert.deepEqual(remainingProbeFiles(), beforeFiles, 'failed and cancelled probes remove temporary credentials');
});
test('saved secrets, inherited scope, draft validation and read-only API behavior', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'niuniu-probe-api-'));
  const token = 'probe-api-test-' + 'x'.repeat(40);
  const privateKey = generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' });
  const server = createLicenseServer({ dataDir: dir, privateKey, adminToken: token, probeOptions: options });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); rmSync(dir, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = (path, body, auth = true, origin) => fetch(base + path, { method: body ? 'POST' : 'GET', headers: { ...(auth ? { Authorization: 'Bearer ' + token } : {}), 'content-type': 'application/json', ...(origin ? { origin } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const endpoint = '/v1/admin/network-config/test';
  assert.equal((await request(endpoint, { proxy: nodes[0] }, false)).status, 401);
  assert.equal((await request(endpoint, { proxy: nodes[0] }, true, 'https://foreign.example')).status, 403);
  assert.equal((await request(endpoint, { proxy: { endpoint: 'file:///etc/passwd' } })).status, 400);
  const settings = { enabled: false, rotation_enabled: false, selected_proxy_id: '', pre_proxy_id: '', geo_provider: 'ipwho.is', proxies: [nodes[0]] };
  assert.equal((await request('/v1/admin/network-config', settings)).status, 200);
  const saved = await request('/v1/admin/network-config').then(r => r.json());
  const issued = await request('/v1/admin/licenses', { label: 'Probe inherited scope', days: 30 }).then(r => r.json());
  const reply = await request(endpoint, { scope: 'license', license_id: issued.id, proxy: saved.proxies[0] }).then(r => r.json());
  assert.equal(reply.status, 'available'); assert.doesNotMatch(JSON.stringify(reply), /probe-user|probe-password/);
  assert.deepEqual(await request('/v1/admin/network-config').then(r => r.json()), saved);
  const inherited = await request('/v1/admin/network-config?license_id=' + issued.id).then(r => r.json());
  assert.equal(inherited.inherit_global, true);
  const draft = await request(endpoint, { proxy: { ...nodes[1], id: 'unsaved-node' } }).then(r => r.json());
  assert.equal(draft.status, 'available');
  for (const proxy of nodes) {
    const response = await request(endpoint, { proxy });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.status, 'available', JSON.stringify(result));
    assert.equal(result.exit_ip, '203.0.113.19'); assert.ok(result.latency_ms > 0);
  }
  const sharingProxy = { ...nodes[3], endpoint: nodes[3].endpoint.replace('sni=localhost', 'peer=localhost') + '&fastopen=1&upmbps=55&downmbps=200&keepalive=60' };
  const sharingResponse = await request(endpoint, { proxy: sharingProxy });
  assert.equal(sharingResponse.status, 200);
  const sharingResult = await sharingResponse.json();
  assert.equal(sharingResult.status, 'available', JSON.stringify(sharingResult));
  assert.equal(sharingResult.exit_ip, '203.0.113.19');
  const imported = await request('/v1/admin/network-nodes', { action: 'import', proxies: [nodes[0]] }).then(r => r.json());
  const storedCheck = await request(endpoint, { node_id: imported.nodes[0].id }).then(r => r.json());
  assert.equal(storedCheck.status, 'available'); assert.equal(storedCheck.stale, false);
  const catalog = await request('/v1/admin/network-nodes?status=available').then(r => r.json());
  assert.equal(catalog.total, 1); assert.equal(catalog.nodes[0].exit_ip, '203.0.113.19'); assert.ok(catalog.nodes[0].latency_ms > 0);
  assert.deepEqual(await request('/v1/admin/network-config').then(r => r.json()), saved);
});
test('TLS and obfuscation settings match the desktop engine', () => {
  const outbound = probeOutbound({ ...nodes[3], endpoint: 'hysteria2://hy.example:443?sni=cdn.example&obfs=salamander', obfs_password: 'test-obfs' });
  assert.equal(outbound.tls.insecure, false); assert.equal(outbound.tls.server_name, 'cdn.example'); assert.equal(outbound.obfs.password, 'test-obfs');
});

test('real chained probes require both pre and primary, including Hysteria 2 transport', async () => {
  const beforeFiles = remainingProbeFiles();
  for (const [pre, primary] of [[nodes[0], nodes[2]], [nodes[3], nodes[0]], [nodes[0], nodes[3]]]) {
    const result = await probeProxy(primary, { ...options, preProxy: pre });
    assert.equal(result.status, 'available', JSON.stringify(result));
    assert.ok(result.latency_ms > 0); assert.equal(result.exit_ip, '203.0.113.19');
  }
  for (const [pre, primary] of [[{ ...nodes[0], password: 'wrong-pre-secret' }, nodes[1]], [nodes[0], { ...nodes[1], password: 'wrong-main-secret' }]]) {
    const before = targetHits;
    const result = await probeProxy(primary, { ...options, preProxy: pre });
    assert.notEqual(result.status, 'available'); assert.equal(result.latency_ms, null);
    assert.equal(targetHits, before, 'failed chain never falls back to direct or bypasses a node');
    assert.doesNotMatch(JSON.stringify(result), /wrong-pre-secret|wrong-main-secret|probe-password/);
  }
  assert.deepEqual(remainingProbeFiles(), beforeFiles);
});

test('route probe API validates IDs and combinations, tests unsaved selection and preserves node health', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'niuniu-chain-api-'));
  const token = 'chain-api-test-' + 'x'.repeat(40);
  const privateKey = generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' });
  const server = createLicenseServer({ dataDir: dir, privateKey, adminToken: token, probeOptions: options });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); rmSync(dir, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = (path, body, headers = {}) => fetch(base + path, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const imported = await request('/v1/admin/network-nodes', { action: 'import', proxies: nodes }).then(r => r.json());
  const find = protocol => imported.nodes.find(n => n.protocol === protocol).id;
  const endpoint = '/v1/admin/network-routes/test', body = { selected_proxy_id: find('https'), pre_proxy_id: find('socks5') };
  assert.equal((await request(endpoint, body, { Authorization: '' })).status, 401);
  assert.equal((await request(endpoint, body, { Origin: 'https://foreign.example' })).status, 403);
  for (const invalid of [{}, { selected_proxy_id: body.pre_proxy_id, pre_proxy_id: body.pre_proxy_id }, { ...body, pre_proxy_id: [] }]) assert.equal((await request(endpoint, invalid)).status, 400);
  assert.equal((await request(endpoint, { ...body, pre_proxy_id: 'missing' })).status, 404);
  assert.equal((await request(endpoint, { selected_proxy_id: find('hysteria2'), pre_proxy_id: find('http') })).status, 400);
  const before = await request('/v1/admin/network-nodes').then(r => r.json());
  const settings = await request('/v1/admin/network-config').then(r => r.json());
  const result = await request(endpoint, body).then(r => r.json());
  assert.equal(result.status, 'available'); assert.equal(result.stale, false); assert.ok(result.latency_ms > 0);
  assert.equal(result.selected_proxy_id, body.selected_proxy_id); assert.equal(result.pre_proxy_id, body.pre_proxy_id);
  assert.doesNotMatch(JSON.stringify(result), /probe-password|probe-user/);
  const single = await request(endpoint, { ...body, pre_proxy_id: '' }).then(r => r.json());
  assert.equal(single.status, 'available');
  assert.deepEqual(await request('/v1/admin/network-nodes').then(r => r.json()), before, 'chain results cannot mark individual nodes verified');
  assert.deepEqual(await request('/v1/admin/network-config').then(r => r.json()), settings, 'testing draft routes never saves them');
});
