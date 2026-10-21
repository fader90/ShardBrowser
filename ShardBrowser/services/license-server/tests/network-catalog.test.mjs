import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { LicenseStore } from '../store.mjs';
import { createLicenseServer } from '../server.mjs';
import { backupBundle, restoreBundle } from '../scripts/data-transfer.mjs';

const key = generateKeyPairSync('ed25519').privateKey;
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'niuniu-catalog-test-')), file = join(dir, 'licenses.sqlite');
  const store = new LicenseStore(file, key);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { dir, file, store };
}
const proxy = i => ({ id: `catalog-${i}`, label: `${i % 2 ? '日本' : '香港'} ${String(i).padStart(4, '0')}`, endpoint: `socks5://proxy${i}.example:1080`, username: 'test-user', password: 'test-pass-' + i });
const route = ids => ({ scope: 'global', enabled: true, rotation_enabled: false, selected_proxy_id: ids[0] || '', pre_proxy_id: '', node_ids: ids, geo_provider: 'ipwho.is' });
test('2000 nodes paginate, filter, sort and deduplicate without exposing credentials', t => {
  const { store } = fixture(t);
  for (let start = 0; start < 2000; start += 1000) assert.equal(store.catalog.import(Array.from({ length: 1000 }, (_, i) => proxy(start + i))).added, 1000);
  assert.equal(store.catalog.import([proxy(1)]).skipped, 1);
  const first = store.catalog.list({ limit: 25 }), second = store.catalog.list({ page: 2, limit: 25 });
  assert.equal(first.total, 2000); assert.equal(first.nodes.length, 25);
  assert.equal(new Set([...first.nodes, ...second.nodes].map(item => item.id)).size, 50);
  assert.equal(store.catalog.list({ query: '日本' }).total, 1000);
  assert.equal(store.catalog.list({ query: 'proxy12.example' }).total, 1);
  assert.equal(store.catalog.list({ query: '%' }).total, 0);
  assert.doesNotMatch(JSON.stringify(first), /test-user|test-pass/);
  const item = store.catalog.raw('catalog-1');
  store.catalog.checked(item.id, item.revision, { status: 'available', latency_ms: 38, exit_ip: '203.0.113.1', checked_at: new Date().toISOString(), error: null });
  assert.equal(store.catalog.list({ status: 'available' }).total, 1);
  assert.equal(store.catalog.list({ sort: 'latency' }).nodes[0].id, item.id);
});
test('rules only accept saved IDs; referenced nodes cannot be deleted and changes retain credentials', t => {
  const { store } = fixture(t);
  store.catalog.import([proxy(1), proxy(2)]);
  assert.throws(() => store.updateNetworkSettings(route(['missing-node'])), /network_node_not_found/);
  const saved = store.updateNetworkSettings(route(['catalog-1']));
  const license = store.create({ label: '客户' });
  store.updateNetworkSettings({ ...route(['catalog-2']), scope: 'license', license_id: license.id });
  assert.equal(store.networkSettings(license.id).proxies[0].id, 'catalog-2');
  assert.throws(() => store.catalog.delete(['catalog-1', 'catalog-2']), /network_node_in_use/);
  const row = store.catalog.raw('catalog-1');
  const updated = store.catalog.edit(row.id, { expected_revision: row.revision, proxy: { id: row.id, endpoint: 'socks5://new.example:1080', label: '新名称' } });
  assert.equal(updated.status, 'idle');
  assert.equal(store.catalog.proxy(row.id).password, 'test-pass-1');
  assert.equal(new URL(store.signedNetworkSettings(license.id).selected_proxy).hostname, 'proxy2.example');
  assert.equal(new URL(store.signedNetworkSettings(store.create({ label: '继承' }).id).selected_proxy).hostname, 'new.example');
  assert.equal(store.catalog.checked(row.id, row.revision, { status: 'available', latency_ms: 1, exit_ip: '203.0.113.1', checked_at: '', error: null }).stale, true);
  assert.throws(() => store.catalog.edit(row.id, { expected_revision: row.revision, proxy: proxy(1) }), /revision_conflict/);
  assert.throws(() => store.updateNetworkSettings({ ...route(['catalog-2']), expected_revision: saved.revision - 1 }), /revision_conflict/);
  store.updateNetworkSettings({ scope: 'license', license_id: license.id, inherit_global: true });
  assert.equal(store.networkSettings(license.id).inherit_global, true);
  assert.equal(store.catalog.delete(['catalog-2']).deleted, 1);
});
test('migration preserves distinct customer credentials and snapshots restore the full node library', async t => {
  const { dir, file, store } = fixture(t), license = store.create({ label: '旧客户' });
  store.db.prepare('DELETE FROM service_settings WHERE key=?').run('network_catalog_v1');
  const global = { enabled: true, rotation_enabled: false, selected_proxy_id: 'shared-id', pre_proxy_id: '', geo_provider: 'ipwho.is', proxies: [{ ...proxy(1), id: 'shared-id' }] };
  const custom = { ...global, proxies: [{ ...proxy(2), id: 'shared-id' }] };
  store.db.prepare('UPDATE service_settings SET value=? WHERE key=?').run(JSON.stringify(global), 'network');
  store.db.prepare('INSERT INTO license_network_settings(license_id,value,updated_at) VALUES(?,?,0)').run(license.id, JSON.stringify(custom));
  store.catalog.migrate();
  assert.notEqual(store.networkSettings().proxies[0].id, store.networkSettings(license.id).proxies[0].id);
  assert.equal(new URL(store.signedNetworkSettings(license.id).selected_proxy).password, 'test-pass-2');
  assert.equal(store.catalog.list().total, 2);
  const bundle = join(dir, 'snapshot'), restored = join(dir, 'restored.sqlite');
  await backupBundle(file, bundle, 'license'); await restoreBundle(bundle, restored);
  const copy = new LicenseStore(restored, key);
  try { assert.equal(copy.catalog.list().total, 2); assert.deepEqual(copy.networkSettings(license.id), store.networkSettings(license.id)); }
  finally { copy.close(); }
});
test('HTTP catalog and routes enforce authentication and paged license summaries expose only names', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'niuniu-catalog-http-')), token = 'catalog-token-' + 'x'.repeat(40);
  const server = createLicenseServer({ dataDir: dir, privateKey: key.export({ format: 'pem', type: 'pkcs8' }), adminToken: token });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); rmSync(dir, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = (path, body) => fetch(base + path, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  assert.equal((await fetch(base + '/v1/admin/network-nodes')).status, 401);
  assert.equal((await request('/v1/admin/network-nodes', { action: 'import', proxies: [proxy(1)] })).status, 200);
  assert.equal((await request('/v1/admin/network-routes', { ...route(['missing']) })).status, 404);
  assert.equal((await request('/v1/admin/network-routes', route(['catalog-1']))).status, 200);
  await request('/v1/admin/licenses', { label: '列表客户' });
  const list = await request('/v1/admin/licenses?paged=1').then(r => r.json());
  assert.equal(list.licenses[0].network.enabled, true); assert.equal(list.licenses[0].network.label, proxy(1).label);
  assert.doesNotMatch(JSON.stringify(list), /test-pass|test-user/);
});
