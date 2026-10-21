const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {webcrypto} = require('node:crypto');

const root = process.env.NIUNIU_EXTENSION_DIR || path.resolve(__dirname, '../../artifacts/archive/current/packages/extension/niuniu-extension');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json')));
const address = 'http://10.0.0.22:8999';
const syncAddress='https://browser.88honpay.com';

function worker(values = {}) {
  const requests = [], permissions = [];
  const runtime = {lastError: null, getManifest: () => manifest, onMessage: {addListener() {}}};
  const context = vm.createContext({
    chrome: {runtime, permissions: {request: async request => {permissions.push(request); return true;}}, storage: {local: {
      get(key, callback) {const result = typeof key === 'string' ? {[key]: values[key]} : {...key, ...values}; callback?.(result); return Promise.resolve(result);},
      set(change, callback) {Object.assign(values, change); callback?.(); return Promise.resolve();},
    }}},
    URL, URLSearchParams, TextEncoder, crypto: webcrypto, AbortSignal, AbortController, Blob, setTimeout, clearTimeout,
    fetch: async (url, options) => {requests.push({url, options}); return {ok: true, json: async () => ({ok: true})};},
  });
  for (const script of ['deployment-settings.js','sync-background.js', 'background.js']) vm.runInContext(fs.readFileSync(path.join(root, script), 'utf8'), context);
  return {context, values, permissions, requests};
}

test('packaged defaults fill all three independent connections with the requested token', async () => {
  const {context} = worker();
  const translation = await context.getTranslationServiceConfig();
  const ai = context.normalizeAiConfig({});
  const sync = await context.syncConnection();
  assert.equal(translation.requestMode, 'docker');
  assert.equal(ai.requestMode, 'docker');
  assert.equal(translation.dockerUrl, address);
  assert.equal(ai.aiDockerUrl, address);
  assert.equal(sync.url, syncAddress);
  assert.equal(translation.dockerToken.length, 36);
  assert.equal(translation.dockerToken, ai.aiDockerToken);
  assert.equal(sync.token, ai.aiDockerToken);
});

test('saving each default connection never requests optional host permission', async () => {
  const w = worker();
  assert.ok(manifest.host_permissions.includes('http://10.0.0.22/*'));
  const translation = await w.context.getTranslationServiceConfig();
  await w.context.translationDockerPermission(translation);
  await w.context.setTranslationServiceConfig(translation);
  const ai = w.context.normalizeAiConfig({});
  await w.context.aiDockerPermission(ai);
  await w.context.setAiConfig(ai);
  const message = await w.context.syncPermission({type: 'shardx-sync-connect', enabled: true, url: syncAddress, token: ''});
  assert.equal(message.permissionGranted, true);
  await w.context.syncHandle(message);
  assert.equal(w.permissions.length, 0);
  assert.equal(w.requests[0].url, syncAddress + '/v1/config');
  assert.equal(w.requests[0].options.headers.Authorization, 'Bearer ' + ai.aiDockerToken);
});

test('empty existing defaults are filled without overwriting custom connections or disabled choices', async () => {
  const w = worker({'shardx.webAssistant.translationServiceConfig.v1': {requestMode: 'docker', dockerUrl: '', dockerToken: ''}, 'shardx.sync.connection.v1': {enabled: false, url: syncAddress, token: ''}});
  assert.ok((await w.context.getTranslationServiceConfig()).dockerToken);
  assert.ok((await w.context.syncConnection()).token);
  assert.equal((await w.context.syncConnection()).enabled, false);
  const custom = 'http://10.0.0.20:8999';
  assert.equal(w.context.normalizeTranslationServiceConfig({dockerUrl: custom}).dockerToken, '');
  assert.equal(w.context.normalizeAiConfig({aiDockerUrl: custom}).aiDockerToken, '');
  assert.equal(w.context.normalizeAiConfig({requestMode: 'direct', dockerDefaultsVersion: 2}).requestMode, 'direct');
  await w.context.setTranslationServiceConfig({requestMode: 'docker', dockerUrl: custom, dockerToken: 'SAMPLE-custom-token'});
  assert.equal((await w.context.getTranslationServiceConfig()).dockerUrl, custom);
  assert.equal(w.context.normalizeAiConfig({}).aiDockerUrl, address);
  assert.equal((await w.context.syncConnection()).url, syncAddress);
  await w.context.aiDockerPermission({requestMode: 'docker', aiDockerUrl: custom});
  assert.equal(w.permissions.length, 1, 'custom destinations still follow Chrome optional-host permission flow');
});

test('background, page, and manifest versions match in the directly loadable package', () => {
  const background = fs.readFileSync(path.join(root, 'background.js'), 'utf8');
  const content = fs.readFileSync(path.join(root, 'content.js'), 'utf8');
  assert.ok(background.includes(`const BACKGROUND_VERSION = "${manifest.version}";`));
  assert.ok(content.includes(`const ASSISTANT_VERSION = "${manifest.version}";`));
});
