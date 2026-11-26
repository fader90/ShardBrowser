import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Workspace, platforms, templates } from '../single-window-model.mjs';

test('switching profiles preserves each profile’s tabs, configuration, state and draft', () => {
  const w = new Workspace();
  const first = w.activeId;
  w.active.draft = 'unsent draft'; const tab = w.addTab();
  w.updateConfig({ proxy: 'de', template: 'mac' });
  w.select('tg-hk'); w.setState('verifying'); w.active.draft = 'telegram draft';
  assert.equal(w.active.tabs.length, 1); assert.equal(w.active.proxy, 'hk');
  w.select(first);
  assert.equal(w.active.activeTab, tab.id); assert.equal(w.active.tabs.length, 2);
  assert.equal(w.active.draft, 'unsent draft'); assert.equal(w.active.proxy, 'de');
  assert.equal(templates[w.active.template].gpu, 'Apple M3');
  assert.equal(w.active.state, 'connected');
  w.select('tg-hk'); assert.equal(w.active.state, 'verifying'); assert.equal(w.active.draft, 'telegram draft');
});
test('new profiles enter platform specific login state and do not inherit existing sessions', () => {
  const w = new Workspace(); w.active.draft = 'private'; w.addTab();
  for (const key of Object.keys(platforms)) {
    const p = w.addProfile('Account ' + key, key);
    assert.equal(p.state, key === 'facebook' ? 'login' : 'qr');
    assert.equal(p.draft, ''); assert.equal(p.tabs.length, 1); assert.equal(p.proxy, 'direct'); assert.equal(p.unread, 0);
  }
  assert.equal(new Set(w.profiles.map(p => p.id)).size, w.profiles.length);
});
test('session states are platform-specific; bad updates cannot change the previous state', () => {
  const w = new Workspace(); w.select('fb-de');
  assert.throws(() => w.setState('qr')); assert.equal(w.active.state, 'login');
  w.select('tg-hk'); for (const state of ['expired', 'qr', 'verifying', 'connected', 'offline', 'unknown']) { w.setState(state); assert.equal(w.active.state, state); }
});
test('closing active or inactive tabs selects a valid sibling and never removes the last tab', () => {
  const w = new Workspace(), home = w.active.activeTab, second = w.addTab(), third = w.addTab();
  w.closeTab(second.id); assert.equal(w.active.activeTab, third.id);
  w.closeTab(third.id); assert.equal(w.active.activeTab, home);
  assert.equal(w.closeTab(home), false); assert.equal(w.active.tabs.length, 1);
});
test('cross-profile and missing tab identifiers are rejected without state changes', () => {
  const w = new Workspace(), current = w.active.activeTab;
  assert.throws(() => w.selectTab('tg-hk-home')); assert.equal(w.active.activeTab, current);
  assert.throws(() => w.closeTab('missing')); assert.throws(() => w.select('missing')); assert.equal(w.activeId, 'wa-us');
});
test('invalid configuration is rejected atomically before any field is assigned', () => {
  const w = new Workspace(), original = structuredClone(w.active);
  for (const patch of [{proxy:'missing'}, {template:'missing'}, {name:' '}, {timezone:'not/a-zone',proxy:'de'}, {language:'invalid_language'}, {webrtc:'invalid'}, {canvas:'bad'}, {state:'connected'}]) {
    assert.throws(() => w.updateConfig(patch)); assert.deepEqual(w.active, original);
  }
  w.updateConfig({timezone:'Asia/Tokyo', language:'ja-JP', canvas:'real',webrtc:'block'});
  assert.equal(w.active.timezone,'Asia/Tokyo'); assert.equal(w.active.webrtc,'block');
});
test('same-platform accounts own distinct arrays, identifiers and configuration', () => {
  const w = new Workspace(); const p = w.addProfile('Second WhatsApp', 'whatsapp');
  w.addTab(); w.updateConfig({proxy:'hk'});
  w.select('wa-us'); assert.equal(w.active.tabs.length,1); assert.equal(w.active.proxy,'us');
  assert.notEqual(w.active.tabs,p.tabs);
});
test('a new workspace resets demo-only state', () => {
  const a = new Workspace(); a.addProfile('Transient account','telegram');
  const b = new Workspace(); assert.equal(b.profiles.length,4); assert.equal(b.active.draft,'');
});
