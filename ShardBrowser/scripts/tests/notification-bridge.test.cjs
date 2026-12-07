const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const directory = process.env.NIUNIU_NOTIFICATION_BRIDGE_DIR || path.resolve(__dirname, '../../src-tauri/browser-extension/shardx-notification-bridge');
const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
test('manifest grants required system toast and background tab visibility capabilities', () => {
  assert.equal(manifest.version, '1.2.3');
  assert.ok(manifest.permissions.includes('notifications'));
  assert.ok(manifest.permissions.includes('tabs'));
  assert.ok(manifest.host_permissions.includes('https://web.whatsapp.com/*'));
  assert.ok(fs.existsSync(path.join(directory, 'notification-icon.png')));
});
function harness(initial = {}) {
  let message, alarm, removed, updated, clicked;
  let stored = structuredClone(initial);
  let now = 100000;
  let bundleVersion = manifest.version;
  let reloads = 0;
  const createdAlarms = [];
  const sent = [];
  let fail = false;
  let responseStatus = 200;
  let nativeError = null;
  let notificationPermission = 'granted';
  let notificationError = null;
  let browserTabs = [];
  let notificationClicked;
  let connection = { enabled: true, systemNotifications: true, port: 1234, profileId: 'one', token: 'private-token' };
  const chrome = {
    runtime: { id: 'extension-id', getURL: value => `chrome-extension://extension-id/${value}`, getManifest: () => ({ version: manifest.version }), reload: () => reloads++, onMessage: { addListener: fn => message = fn } },
    storage: { session: { get: async () => structuredClone(stored), set: async value => Object.assign(stored, structuredClone(value)) } },
    alarms: { create: async (...args) => createdAlarms.push(args), clear: async () => {}, onAlarm: { addListener: fn => alarm = fn } },
    tabs: { create: async value => sent.push(value), query: async () => structuredClone(browserTabs), update: async (id, value) => sent.push({ tabUpdate: id, value }), onRemoved: { addListener: fn => removed = fn }, onUpdated: { addListener: fn => updated = fn } },
    windows: { update: async (id, value) => sent.push({ windowUpdate: id, value }) },
    notifications: { clear: async id => { sent.push({ notificationClear: id }); return true; }, getPermissionLevel: async () => notificationPermission, create: async (id, options) => { if (notificationError) throw new Error(notificationError); sent.push({ notificationId: id, notification: options }); return id; }, onClicked: { addListener: fn => notificationClicked = fn } },
    action: { onClicked: { addListener: fn => clicked = fn } },
  };
  const context = vm.createContext({ chrome, importScripts() {}, AbortSignal,
    Date: class extends Date { static now() { return now; } },
    SHARDX_NOTIFICATION_SETTINGS: { enabled: true, systemNotifications: true, port: 1234, profileId: 'one', token: 'private-token' },
    fetch: async (url, options = {}) => {
      if (url.endsWith('/connection.json')) return { ok: true, json: async () => structuredClone(connection) };
      if (url.startsWith('chrome-extension://')) return { ok: true, text: async () => bundleVersion };
      if (fail) throw new TypeError('Failed to fetch');
      const body = JSON.parse(options.body);
      sent.push({ url, body });
      return { ok: responseStatus === 200, status: responseStatus, json: async () => ({ ok: true, browser: { pid: 12, nativeReady: !nativeError, applied: !nativeError, appliedCount: body.unread, error: nativeError } }) };
    },
  });
  vm.runInContext(fs.readFileSync(path.join(directory, 'background.js'), 'utf8'), context);
  const sender = { id: 'extension-id', url: chrome.runtime.getURL('diagnostics.html') };
  function send(value, from = sender) {
    return new Promise(resolve => { const keep = message(value, from, resolve); if (!keep) resolve({ ok: false }); });
  }
  const report = (unread, tab = 1, source = 'sidebar') => send({ type: 'shardx-whatsapp-unread', unread, source },
    { url: 'https://web.whatsapp.com/', tab: { id: tab } });
  return { send, report, sent, state: () => stored, advance: ms => now += ms, fail: value => fail = value,
    responseStatus: value => responseStatus = value, nativeError: value => nativeError = value, notificationPermission: value => notificationPermission = value,
    notificationError: value => notificationError = value, setTabs: value => browserTabs = structuredClone(value), heartbeat: () => alarm({ name: 'shardx-notification-heartbeat' }), notificationClick: () => notificationClicked(),
    bundleVersion: value => bundleVersion = value, reloads: () => reloads, createdAlarms, idle: () => new Promise(resolve => setImmediate(() => setImmediate(resolve))),
    connection: value => connection = { ...connection, ...value },
    updateCheck: () => alarm({ name: 'shardx-extension-update-check' }),
    expire: () => alarm({ name: 'shardx-unread-test-end' }), removed: id => removed(id), updated: (id, value) => updated(id, value), click: () => clicked() };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
test('each delivery reads the current launch connection rather than cached script credentials', async () => {
  const h = harness();
  await h.idle();
  h.connection({ port: 5432, token: 'new-runtime-token' });
  await h.report(5);
  const request = h.sent.findLast(item => item.url?.endsWith('/unread'));
  assert.equal(request.url, 'http://127.0.0.1:5432/notification/unread');
  assert.equal(request.body.token, 'new-runtime-token');
  assert.equal(request.body.unread, 5);
});
test('updated unpacked bundle reloads itself without chrome://extensions interaction', async () => {
  const h = harness();
  await tick();
  const updateAlarm = h.createdAlarms.find(([name]) => name === 'shardx-extension-update-check');
  assert.equal(updateAlarm?.[1]?.periodInMinutes, 1);
  assert.equal(h.reloads(), 0);
  h.bundleVersion(manifest.version.replace(/\d+$/, patch => String(Number(patch) + 1)));
  h.updateCheck();
  await tick();
  assert.equal(h.reloads(), 1);
});
test('independent diagnostics work with no WhatsApp tab or login', async () => {
  const h = harness();
  let result = await h.send({ type: 'shardx-diagnostics' });
  assert.equal(result.reports.length, 0);
  result = await h.send({ type: 'shardx-test', unread: 3 });
  assert.equal(result.test.unread, 3);
  assert.equal(h.sent.findLast(item => item.url?.endsWith('/unread')).body.unread, 3);
  assert.equal(result.native.nativeReady, true);
  assert.equal(result.realUnread, 0);
});
test('duplicate WhatsApp tabs use max and navigation/close remove only that tab', async () => {
  const h = harness();
  await h.report(4, 1); await h.report(4, 2);
  assert.equal(h.state().delivery.unread, 4);
  await h.report(7, 2);
  assert.equal(h.state().delivery.unread, 7);
  h.updated(2, { url: 'https://example.com/' }); await tick();
  assert.equal(h.state().delivery.unread, 4);
  h.removed(1); await tick();
  assert.equal(h.state().delivery.unread, 0);
});
test('simulation retains incoming real count and restores it on stop or expiry', async () => {
  const h = harness();
  await h.report(2);
  await h.send({ type: 'shardx-test', unread: 9 });
  await h.report(5);
  assert.equal(h.state().delivery.unread, 9);
  await h.send({ type: 'shardx-test-stop' });
  assert.equal(h.state().delivery.unread, 5);
  await h.send({ type: 'shardx-test', unread: 10 });
  h.advance(60001); h.expire(); await tick();
  assert.equal(h.state().test, null);
  assert.equal(h.state().delivery.unread, 5); // a throttled background tab still has a valid report
});
test('stale reports retain last known unread while logged-out pages remain visibly unverified', async () => {
  const h = harness();
  await h.report(null);
  let result = await h.send({ type: 'shardx-diagnostics' });
  assert.equal(result.reports[0].available, false);
  await h.report(6);
  h.advance(120001);
  result = await h.send({ type: 'shardx-diagnostics' });
  assert.equal(result.realUnread, 6);
  assert.equal(result.stale, true);
});
test('test commands reject web senders, malformed counts and spoofed paths', async () => {
  const h = harness();
  await h.idle();
  const requestsBeforeInvalidInput = h.sent.filter(item => item.url?.endsWith('/unread')).length;
  for (const sender of [ { url: 'https://web.whatsapp.com/', tab: { id: 1 } },
    { id: 'other', url: 'chrome-extension://extension-id/diagnostics.html' },
    { id: 'extension-id', url: 'chrome-extension://extension-id/diagnostics.html?spoof=1' } ]) {
    assert.equal((await h.send({ type: 'shardx-test', unread: 4 }, sender)).ok, false);
  }
  for (const unread of [-1, 10000, '4', null, 1.5]) {
    assert.equal((await h.send({ type: 'shardx-test', unread })).ok, false);
  }
  assert.equal((await h.report('7')).ok, false);
  assert.equal(h.sent.filter(item => item.url?.endsWith('/unread')).length, requestsBeforeInvalidInput);
});
test('delivery errors are visible and subsequent reports retry same count', async () => {
  const h = harness(); h.fail(true);
  assert.equal((await h.report(3)).ok, false);
  assert.match(h.state().delivery.error, /本地提醒服务未连接/);
  h.fail(false);
  assert.equal((await h.report(3)).ok, true);
  assert.equal(h.state().delivery.unread, 3);
});
test('closed launcher reports a service disconnect instead of a native module failure', async () => {
  const h = harness(); h.fail(true);
  const result = await h.send({ type: 'shardx-test', unread: 3 });
  assert.equal(result.service.ok, false);
  assert.equal(result.service.code, 'launcher_unreachable');
  assert.match(result.service.error, /niuniu.*退出或重启/);
  assert.match(result.service.error, /关闭当前浏览器窗口.*启动此配置/);
  assert.equal(result.native.unavailable, true);
  assert.equal(result.native.error, undefined);
  assert.equal(result.delivery.ok, false);
  assert.equal(result.delivery.code, 'launcher_unreachable');
  assert.equal(result.native.pid, undefined);
});
test('a restarted launcher rejects a stale session without reporting a successful native update', async () => {
  const h = harness(); h.responseStatus(401);
  const result = await h.send({ type: 'shardx-diagnostics' });
  assert.equal(result.service.code, 'session_expired');
  assert.match(result.service.error, /连接已失效/);
  assert.equal(result.native.applied, false);
  assert.equal(result.native.unavailable, true);
});
test('reachable service and native module errors remain separate', async () => {
  const h = harness(); h.nativeError('native module load failed');
  const result = await h.send({ type: 'shardx-diagnostics' });
  assert.equal(result.service.ok, true);
  assert.equal(result.native.error, 'native module load failed');
  assert.equal(result.native.nativeReady, false);
});
test('a fresh successful status clears a previous transport failure without claiming it was delivered', async () => {
  const h = harness(); h.fail(true);
  await h.report(3);
  h.fail(false);
  const result = await h.send({ type: 'shardx-diagnostics' });
  assert.equal(result.service.ok, true);
  assert.equal(result.delivery.ok, false);
});
test('diagnostics UI separates disconnected, failed simulation and native module states', async () => {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM(fs.readFileSync(path.join(directory, 'diagnostics.html'), 'utf8'));
  function node(id) {
    const element = dom.window.document.getElementById(id);
    assert.ok(element, `diagnostics.html must contain the rendered field: ${id}`);
    return element;
  }
  const context = vm.createContext({ document: { getElementById: node },
    chrome: { runtime: { sendMessage: (_message, callback) => callback({ ok: false, error: 'test initializing' }) } },
    setTimeout, clearTimeout, setInterval() {}, Date,
  });
  vm.runInContext(fs.readFileSync(path.join(directory, 'diagnostics.js'), 'utf8'), context);
  const h = harness(); h.fail(true);
  context.render(await h.send({ type: 'shardx-diagnostics' }));
  assert.match(node('service').textContent, /本地提醒服务未连接/);
  assert.equal(node('native').textContent, '尚未检查：请先恢复本地服务连接');
  assert.equal(node('pid').textContent, '—');
  assert.equal(node('counts').textContent, '— / —');
  assert.match(node('test-state').textContent, /图标数字暂不更新/);
  context.render(await h.send({ type: 'shardx-test', unread: 3 }));
  assert.match(node('test-state').textContent, /模拟未送达/);
  h.fail(false); h.nativeError('native module load failed');
  context.render(await h.send({ type: 'shardx-diagnostics' }));
  assert.equal(node('service').textContent, '连接正常');
  assert.equal(node('native').textContent, 'native module load failed');
  assert.match(node('test-state').textContent, /模拟未送达/);
  context.render({ ok: true, native: { platform: 'macos', nativeReady: true, applied: true } });
  assert.match(node('windows').textContent, /macOS Dock/);
  assert.equal(node('test-state').textContent, '真实模式：模拟未运行');
  assert.equal(node('tab-states').textContent, '0 个 WhatsApp 标签；冻结 0，已丢弃 0');
  context.render({ ok: true, native: { platform: 'windows', windowCount: 2, overlayApplied: 2 } });
  assert.match(node('windows').textContent, /2 个窗口/);
  dom.window.close();
});

test('new unread creates one Windows system popup and same count does not spam', async () => {
  const h = harness();
  await h.report(3);
  await h.report(3);
  assert.equal(h.sent.filter(item => item.notification).length, 1);
  const notification = h.sent.find(item => item.notification);
  assert.equal(notification.notificationId, 'shardx-whatsapp-unread');
  assert.equal(notification.notification.title, 'WhatsApp 新消息');
  assert.match(notification.notification.message, /3 条未读/);
  await h.report(1);
  await h.report(0);
  assert.ok(h.sent.some(item => item.notificationClear === 'shardx-whatsapp-unread'));
  await h.report(2);
  assert.equal(h.sent.filter(item => item.notification).length, 2);
  assert.equal(h.state().notification.ok, true);
});
test('system popup retries after permission or OS notification failure without blocking taskbar delivery', async () => {
  const h = harness();
  h.notificationPermission('denied');
  assert.equal((await h.report(4)).ok, true);
  assert.equal(h.state().notification.ok, false);
  assert.match(h.state().notification.error, /权限已关闭/);
  h.notificationPermission('granted');
  assert.equal((await h.report(4)).ok, true);
  assert.equal(h.state().notification.ok, true);
  const second = harness();
  second.notificationError('Windows 通知中心拒绝显示');
  assert.equal((await second.report(2)).ok, true);
  assert.equal(second.state().delivery.ok, true);
  assert.match(second.state().notification.error, /拒绝显示/);
});
test('alarm rescans WhatsApp titles in throttled tabs and disables tab discard', async () => {
  const h = harness();
  h.setTabs([{ id: 81, windowId: 8, url: 'https://web.whatsapp.com/', title: '(12) WhatsApp' }]);
  h.heartbeat();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.state().delivery.unread, 12);
  assert.ok(h.sent.some(item => item.tabUpdate === 81 && item.value.autoDiscardable === false));
});
test('system popup click focuses an open WhatsApp window', async () => {
  const h = harness();
  h.setTabs([{ id: 81, windowId: 8, url: 'https://web.whatsapp.com/', title: 'WhatsApp' }]);
  h.notificationClick();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(h.sent.some(item => item.tabUpdate === 81 && item.value.active));
  assert.ok(h.sent.some(item => item.windowUpdate === 8 && item.value.focused));
});
test('extension button opens self test without WhatsApp', () => {
  const h = harness(); h.click();
  assert.ok(h.sent.some(item => item.url === 'chrome-extension://extension-id/diagnostics.html'));
});

function contentHarness() {
  let now = 0, next = 0, interval;
  const timers = new Map(), sends = [];
  const marker = { childElementCount: 0, matches: selector => selector.includes('icon-unread-count'),
    getAttribute: () => '3 unread', textContent: '3', getBoundingClientRect: () => ({ width: 10, height: 10 }), closest: () => marker };
  const pane = { querySelectorAll: () => [marker] };
  const context = vm.createContext({ document: { title: 'WhatsApp', querySelector: () => pane },
    Date: { now: () => now }, MutationObserver: class { observe() {} disconnect() {} },
    setTimeout: (fn, delay) => { const id = ++next; timers.set(id, { fn, at: now + delay }); return id; },
    clearTimeout: id => timers.delete(id), setInterval: fn => interval = fn,
    chrome: { runtime: { sendMessage: (message, callback) => sends.push({ message, callback }) } },
  });
  vm.runInContext(fs.readFileSync(path.join(directory, 'unread-count.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(directory, 'content.js'), 'utf8'), context);
  function advance(ms) {
    const end = now + ms;
    for (;;) {
      const entry = [...timers].filter(([, value]) => value.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!entry) break;
      now = entry[1].at; timers.delete(entry[0]); entry[1].fn();
    }
    now = end;
  }
  return { sends, advance, interval: () => interval() };
}
test('lost content callback retries and ignores late completion from old attempt', () => {
  const h = contentHarness();
  assert.equal(h.sends.length, 1);
  h.advance(8200);
  assert.equal(h.sends.length, 2);
  h.sends[0].callback({ ok: true });
  h.advance(8200);
  assert.equal(h.sends.length, 3); // old callback did not finish newer attempt
  h.sends[2].callback({ ok: true });
  h.interval();
  assert.equal(h.sends.length, 3);
});
test('rejected heartbeat retries without waiting ten seconds', () => {
  const h = contentHarness();
  h.sends[0].callback({ ok: true });
  h.advance(10000); h.interval();
  assert.equal(h.sends.length, 2);
  h.sends[1].callback({ ok: false });
  h.advance(1200);
  assert.equal(h.sends.length, 3);
});


test('twenty independent profile workers retain unread after background TTL with no cross-profile cancellation', async () => {
  const profiles = Array.from({ length: 20 }, () => harness());
  await Promise.all(profiles.map((h, index) => h.report(index + 1)));
  for (const [index, h] of profiles.entries()) {
    h.advance(300000);
    const result = await h.send({ type: 'shardx-diagnostics' });
    assert.equal(result.realUnread, index + 1);
    assert.equal(result.notification.ok, true);
    assert.equal(result.notification.unread, index + 1);
  }
  await profiles[0].report(0);
  assert.equal(profiles[0].state().delivery.unread, 0);
  assert.equal(profiles[19].state().delivery.unread, 20);
});
test('restarted MV3 worker restores its session count, heartbeat and popup deduplication', async () => {
  const original = harness();
  await original.report(8);
  const restored = harness(original.state());
  restored.setTabs([{ id: 1, windowId: 1, title: '(8) WhatsApp' }]);
  await restored.idle();
  assert.equal(restored.state().delivery.unread, 8);
  assert.equal(restored.sent.filter(item => item.notification).length, 0);
  assert.ok(restored.createdAlarms.some(([name]) => name === 'shardx-notification-heartbeat'));
  restored.setTabs([{ id: 1, windowId: 1, title: 'WhatsApp' }]);
  restored.heartbeat();
  await restored.idle();
  assert.equal(restored.state().delivery.unread, 0);
});
