import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Workspace, Layout, regionLabels, platforms, templates } from '../single-window-model.mjs';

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
test('creating a configured account applies all fields before selecting it', () => {
  const w = new Workspace();
  const p = w.addProfile('独立客服', 'telegram', { proxy:'de', template:'mac', timezone:'Europe/Berlin', language:'de-DE', webrtc:'block', canvas:'real' });
  assert.equal(w.activeId, p.id);
  assert.equal(p.state, 'qr'); assert.equal(p.proxy, 'de'); assert.equal(p.template, 'mac');
  assert.equal(p.timezone, 'Europe/Berlin'); assert.equal(p.webrtc, 'block');
  assert.equal(w.profiles[0].proxy, 'us');
});
test('invalid new account configuration does not create a profile or switch the active account', () => {
  const w = new Workspace(), original = structuredClone(w.profiles), active = w.activeId;
  for (const patch of [{timezone:'not/a-zone'}, {proxy:'missing'}, {template:'__proto__'}, {language:''}, {webrtc:'invalid'}, {id:'collision'}]) {
    assert.throws(() => w.addProfile('Invalid', 'whatsapp', patch));
    assert.deepEqual(w.profiles, original); assert.equal(w.activeId, active);
  }
  assert.throws(() => w.addProfile('Invalid', '__proto__'));
});
test('custom platforms have isolated catalogs, profiles and valid tab navigation', () => {
  const w = new Workspace(), key = w.addService('客服中心', 'https://example.com/support');
  const p = w.addProfile('客服一组', key, {proxy:'hk'});
  assert.equal(p.state,'login'); assert.equal(p.tabs[0].url,'https://example.com/support');
  assert.equal(w.addTab().url, p.tabs[0].url);
  w.setState('connected'); assert.equal(p.state,'connected');
  assert.throws(() => w.setState('qr'));
  assert.equal(new Workspace().platforms[key], undefined);
  assert.equal(platforms[key], undefined);
  assert.throws(() => w.addService('重复网站', 'https://example.com/other'));
});
test('invalid custom service URLs and duplicate preset origins are rejected atomically', () => {
  const w = new Workspace(), before = structuredClone(w.platforms);
  for (const url of ['javascript:alert(1)', 'data:text/html,test', 'http://example.com', 'https://user:pass@example.com', 'not-a-url', 'https://web.whatsapp.com/path']) {
    assert.throws(() => w.addService('测试', url)); assert.deepEqual(w.platforms, before);
  }
  assert.throws(() => w.addService(' ', 'https://example.com'));
});
test('all surrounding regions can be independently hidden and focus mode restores exact preferences', () => {
  const l = new Layout();
  for (const key of Object.keys(regionLabels)) { l.setRegion(key, false); assert.equal(l.visible(key),false); }
  l.setRegion('profiles', true); l.resize('profiles', 316);
  const before = l.snapshot(); l.focus = true;
  assert(Object.keys(regionLabels).every(key => !l.visible(key)));
  assert.deepEqual(l.columns(1458), {rail:0,profiles:0,inspector:0});
  l.focus = false; assert.deepEqual(l.snapshot(),before); assert.equal(l.visible('profiles'), true);
  l.focus = true; l.setRegion('inspector',true); assert.equal(l.focus, false);
});
test('persisted layout accepts only known typed preferences and never restores focus mode', () => {
  const l = new Layout({version:1, regions:{profiles:false,inspector:'false',extra:true}, widths:{profiles:800,inspector:NaN}, density:'compact', focus:true});
  assert.equal(l.regions.profiles,false); assert.equal(l.regions.inspector,true);
  assert.equal(l.regions.extra,undefined); assert.equal(l.widths.profiles,420); assert.equal(l.widths.inspector,288);
  assert.equal(l.density,'compact'); assert.equal(l.focus,false);
  const saved = l.snapshot(); saved.regions.header = false; assert.equal(l.regions.header,true);
  for (const bad of [null, [], 'invalid', {version:2}]) assert.deepEqual(new Layout(bad).snapshot(),new Layout().snapshot());
});
test('resizing clamps widths and responsive layouts preserve at least 320 pixels for the page', () => {
  const l = new Layout(); l.resize('profiles',999); l.resize('inspector',999);
  for (const width of [760,900,1119,1120,1280,1458,1920]) {
    const c = l.columns(width);
    const dividers = (c.profiles ? 6 : 0) + (c.inspector ? 6 : 0);
    assert(width - c.rail - c.profiles - c.inspector - dividers >= 320, String(width));
  }
  assert.deepEqual(l.columns(375),{rail:56,profiles:0,inspector:0});
  l.resize('profiles',-100); assert.equal(l.widths.profiles,190);
  assert.throws(() => l.resize('profiles',NaN)); assert.throws(() => l.setRegion('invalid', true));
  l.reset(); assert.deepEqual(l.snapshot(),new Layout().snapshot());
});
