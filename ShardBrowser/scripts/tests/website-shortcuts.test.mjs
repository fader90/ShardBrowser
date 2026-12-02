import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const storage = new Map(); let failure = false; const listeners = new Map();
globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => { if (failure) throw new Error('quota'); storage.set(key, value); } };
globalThis.window = { addEventListener: (name, fn) => { const previous = listeners.get(name); listeners.set(name, event => { previous?.(event); fn(event); }); } };
const output = await build({ entryPoints: [new URL('../../src/pages/workspace/websiteShortcutsModel.ts', import.meta.url).pathname], bundle: true, write: false, format: 'esm', platform: 'node' });
const dir = await mkdtemp(join(tmpdir(), 'niuniu-sites-'));
const file = join(dir, 'sites.mjs'); await writeFile(file, output.outputFiles[0].text);
const { useWebsiteShortcuts: store, normalizeShortcutUrl: normalize, parseCustomShortcuts: parse, orderedShortcuts, WEBSITE_SHORTCUTS_KEY: key, WEBSITE_SHORTCUTS_HIDDEN_KEY: hiddenKey } = await import(pathToFileURL(file).href);
test.after(() => rm(dir, { recursive: true, force: true }));
test('website addresses normalize HTTP/HTTPS and reject unsafe schemes, credentials and overlong input', () => {
  assert.equal(normalize(' example.com/social '), 'https://example.com/social');
  assert.equal(normalize('http://localhost:8080/'), 'http://localhost:8080/');
  for (const value of ['', 'javascript:alert(1)', 'file:///tmp', 'chrome://settings', 'data:text/html,x', 'https://user:pass@example.com', 'a'.repeat(2049)]) assert.equal(normalize(value), null, value);
});
test('persisted data sanitizes corrupt entries, duplicates and built-in collisions', () => {
  assert.deepEqual(parse(null), []);
  const sites = parse([null, {}, { url: 'https://www.google.com/', name: 'copy' }, { name: ' Social ', url: 'example.com' }, { name: 'copy', url: 'https://example.com/' }, { name: '<script>', url: 'https://example.org/' }]);
  assert.equal(sites.length, 2); assert.equal(sites[0].name, 'Social'); assert.equal(sites[0].id, 'custom:https://example.com/');
  assert.equal(sites[1].name, '<script>');
});
test('add/remove persists atomically and failed writes retain the previous state', () => {
  store.setState({ custom: [] });
  assert.equal(store.getState().add('Social', 'example.com'), null);
  assert.equal(JSON.parse(storage.get(key)).length, 1);
  assert.equal(store.getState().add('Duplicate', 'https://example.com/'), 'duplicate');
  assert.equal(store.getState().add('', 'example.org'), 'invalid');
  assert.equal(store.getState().add('x'.repeat(41), 'example.org'), 'invalid');
  const previous = store.getState().custom; failure = true;
  assert.equal(store.getState().add('Failure', 'example.org'), 'storage');
  assert.equal(store.getState().remove(previous[0].id), 'storage');
  assert.equal(store.getState().custom, previous); failure = false;
  assert.equal(store.getState().remove(previous[0].id), null);
  assert.deepEqual(JSON.parse(storage.get(key)), []);
});
test('custom list enforces capacity and cross-WebView storage synchronization', () => {
  const values = Array.from({ length: 200 }, (_, i) => ({ name: `Site ${i}`, url: `https://example.com/${i}` }));
  listeners.get('storage')({ key, newValue: JSON.stringify(values) });
  assert.equal(store.getState().custom.length, 200);
  assert.equal(store.getState().add('Overflow', 'https://example.org/'), 'limit');
  listeners.get('storage')({ key, newValue: '{broken' }); assert.equal(store.getState().custom.length, 0);
  listeners.get('storage')({ key, newValue: null }); assert.deepEqual(store.getState().custom, []);
});
test('a fresh module restores custom websites from saved storage', async () => {
  storage.set(key, JSON.stringify([{ name: 'Reload', url: 'https://example.net/' }]));
  const fresh = await import(pathToFileURL(file).href + '?reload');
  assert.equal(fresh.useWebsiteShortcuts.getState().custom[0].name, 'Reload');
});
test('default and custom websites reorder together without rewriting existing custom data', async () => {
  const { orderedShortcuts, WEBSITE_SHORTCUT_ORDER_KEY: orderKey } = await import(pathToFileURL(file).href);
  store.setState({ custom: parse([{ name: 'Custom', url: 'https://example.net/' }]), order: [] });
  const customData = storage.get(key), id = store.getState().custom[0].id;
  assert.equal(store.getState().reorder([id, 'google', id, 'unknown']), null);
  assert.deepEqual(orderedShortcuts(store.getState().custom, store.getState().order).map(s => s.id), [id, 'google', 'whatsapp', 'telegram', 'messenger', 'instagram', 'facebook']);
  assert.equal(storage.get(key), customData, 'sorting leaves the legacy custom list intact');
  assert.deepEqual(JSON.parse(storage.get(orderKey)), store.getState().order);
  const fresh = await import(pathToFileURL(file).href + '?ordered-reload');
  assert.deepEqual(fresh.useWebsiteShortcuts.getState().order, store.getState().order);
});
test('failed reorder preserves the previous order and cross-window order updates sanitize input', async () => {
  const { WEBSITE_SHORTCUT_ORDER_KEY: orderKey } = await import(pathToFileURL(file).href);
  const previous = store.getState().order; failure = true;
  assert.equal(store.getState().reorder(['facebook']), 'storage');
  assert.equal(store.getState().order, previous); failure = false;
  listeners.get('storage')({ key: orderKey, newValue: JSON.stringify(['facebook', 42, null, 'facebook', 'google']) });
  assert.deepEqual(store.getState().order, ['facebook', 'google']);
  listeners.get('storage')({ key: orderKey, newValue: '{broken' }); assert.deepEqual(store.getState().order, []);
});
test('deleted custom sites and stale IDs disappear from ordered output without dropping defaults', async () => {
  const id = store.getState().custom[0].id;
  assert.equal(store.getState().reorder([id, 'facebook']), null);
  assert.equal(store.getState().remove(id), null);
  const result = orderedShortcuts(store.getState().custom, store.getState().order);
  assert.equal(result.length, 6); assert.equal(result[0].id, 'facebook'); assert.ok(!result.some(s => s.id === id));
});
test('left-rail removal hides built-in social sites persistently without affecting custom sites or order', async () => {
  store.setState({ custom: parse([{ name: 'Custom', url: 'https://example.net/' }]), hidden: [], order: ['instagram', 'whatsapp', 'custom:https://example.net/'] });
  const customId = store.getState().custom[0].id;
  assert.equal(store.getState().remove('whatsapp'), null);
  assert.deepEqual(JSON.parse(storage.get(hiddenKey)), ['whatsapp']);
  assert.deepEqual(orderedShortcuts(store.getState().custom, store.getState().order, store.getState().hidden).map(site => site.id),
    ['instagram', 'custom:https://example.net/', 'telegram', 'google', 'messenger', 'facebook']);
  assert.equal(store.getState().remove('not-a-site'), null);
  assert.equal(store.getState().remove(customId), null);
  assert.deepEqual(store.getState().custom, []);
  const fresh = await import(pathToFileURL(file).href + '?hidden-reload');
  assert.deepEqual(fresh.useWebsiteShortcuts.getState().hidden, ['whatsapp']);
  assert.equal(orderedShortcuts(fresh.useWebsiteShortcuts.getState().custom, [], fresh.useWebsiteShortcuts.getState().hidden).some(site => site.id === 'whatsapp'), false);
  listeners.get('storage')({ key: hiddenKey, newValue: JSON.stringify(['telegram', 'unknown', 'telegram']) });
  assert.deepEqual(store.getState().hidden, ['telegram']);
  listeners.get('storage')({ key: hiddenKey, newValue: '{broken' });
  assert.deepEqual(store.getState().hidden, []);
});
test('built-in shortcut removal preserves existing data when persistence fails', () => {
  store.setState({ hidden: [] });
  failure = true;
  assert.equal(store.getState().remove('telegram'), 'storage');
  assert.deepEqual(store.getState().hidden, []);
  failure = false;
});
