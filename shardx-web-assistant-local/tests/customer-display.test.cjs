const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../content.js'), 'utf8');
// Run the production functions without booting WhatsApp or starting network work.
function functionSource(name) {
  const start = source.indexOf(`  function ${name}(`);
  assert.ok(start >= 0, name);
  const end = source.indexOf('\n  }', start);
  return source.slice(start, end + 4);
}
function fixture() {
  const defaults = Object.fromEntries(['showTags', 'showNote', 'showStage', 'showIntent', 'showSource', 'showStats', 'showImportant', 'floatingEnabled'].map(key => [key, true]));
  const personal={customer:{}};
  const context = vm.createContext({
    personal,personalSettings:()=>JSON.parse(JSON.stringify(personal)),savePersonalFields(){ },
    DEFAULT_CONTACT_DISPLAY_CONFIG: defaults,
    TAG_COLORS: ['#1677ff'], CONTACT_STAGES: ['新客户'], CONTACT_INTENTS: ['未评估'],
    CONTACT_STATUS_CLASSES: { stage: { '新客户': 'stage-new', '已联系': 'stage-contacted', '跟进中': 'stage-follow-up', '已成交': 'stage-won', '已流失': 'stage-lost' }, intent: { '未评估': 'intent-unassessed', '低意向': 'intent-low', '中意向': 'intent-medium', '高意向': 'intent-high' } },
    copy: { note: '联系人备注', stage: '阶段', intent: '意向', source: '来源', important: '重点' },
    remoteSync: { enabled: false, ready: true, accountId: 'account', managed: {} },
    runtimeState: { invalidated: false }, contactDisplayConfig: { ...defaults },
    contactProfiles: {}, contactTags:{}, deletedTagIds:[], tagCatalog: [], selectedKey: 'a', writes: [],
    scanContactList() {}, renderCustomerManagement() {}, customerQuickController: { refresh() {} },
    formatContactTime() { return '刚刚'; },
  });
  vm.runInContext(`
    function customerConversation() { return { key: selectedKey }; }
    function customerProfile() { return contactProfiles[selectedKey]; }
    function persistContactStore() { writes.push(JSON.parse(JSON.stringify({ profiles: contactProfiles, tags: tagCatalog }))); }
    ${['cleanConversationTitle', 'normalizePhoneIdentity', 'normalizeContactKeyPart', 'normalizeContactDisplayConfig', 'personalCustomerFields', 'normalizeContactProfiles', 'contactDisplayConfigForProfile', 'saveCustomerDisplaySetting', 'normalizeDeletedTagIds', 'normalizeTagCatalog', 'customerTagId', 'customerTagCatalog', 'migrateCustomerTagOwnership', 'moveTagCatalog', 'escapeHtml', 'contactTitleForProfile', 'contactStatusClass', 'contactMetaMarkup', 'profileForKey'].map(functionSource).join('\n')}
    contactProfiles = normalizeContactProfiles({a:{note:'客户甲'},b:{note:'客户乙'}}, contactDisplayConfig);
  `, context);
  return context;
}
const plain = value => JSON.parse(JSON.stringify(value));

test('阶段与意向状态颜色类互不混淆，已成交使用绿色状态类', () => {
  const c = fixture();
  assert.deepEqual(plain(['新客户', '已联系', '跟进中', '已成交', '已流失'].map(value => c.contactStatusClass('stage', value))), ['stage-new', 'stage-contacted', 'stage-follow-up', 'stage-won', 'stage-lost']);
  assert.deepEqual(plain(['未评估', '低意向', '中意向', '高意向'].map(value => c.contactStatusClass('intent', value))), ['intent-unassessed', 'intent-low', 'intent-medium', 'intent-high']);
  c.contactProfiles.a.stage = '已成交';
  c.contactProfiles.a.intent = '高意向';
  const markup = c.contactMetaMarkup(c.contactProfiles.a);
  assert.match(markup, /shardx-contact-profile-item stage stage-won/);
  assert.match(markup, /shardx-contact-profile-item intent intent-high/);
});

test('关闭甲的标签、备注和悬浮球仅影响甲，乙及默认配置保持开启', () => {
  const c = fixture();
  for (const key of ['showTags', 'showNote', 'floatingEnabled']) {
    assert.equal(c.saveCustomerDisplaySetting({key:'a',account:'local'}, key, false), true);
    assert.equal(c.contactProfiles.a.displayConfig[key], false);
    assert.equal(c.contactProfiles.b.displayConfig[key], true);
    assert.equal(c.contactDisplayConfig[key], true);
  }
  assert.equal(c.contactTitleForProfile(c.contactProfiles.a, '+12345678'), '+12345678');
  assert.equal(c.contactTitleForProfile(c.contactProfiles.b, '+23456789'), '客户乙');
});

test('切换客户、账号变化、身份未就绪或无客户时拒绝旧表单写入', () => {
  const c = fixture();
  c.selectedKey = 'b';
  assert.equal(c.saveCustomerDisplaySetting({key:'a',account:'local'}, 'showTags', false), false);
  c.selectedKey = '';
  assert.equal(c.saveCustomerDisplaySetting({key:'',account:'local'}, 'showTags', false), false);
  c.selectedKey = 'a'; c.remoteSync.enabled = true;
  assert.equal(c.saveCustomerDisplaySetting({key:'a',account:'local'}, 'showTags', false), false);
  c.remoteSync.ready = false;
  assert.equal(c.saveCustomerDisplaySetting({key:'a',account:'account'}, 'showTags', false), false);
  assert.equal(c.writes.length, 0);
});

test('客户独立开关经保存及重新归一化后恢复', () => {
  const c = fixture();
  c.saveCustomerDisplaySetting({key:'a',account:'local'}, 'showStage', false);
  const saved = c.writes.at(-1);
  const reloaded = c.normalizeContactProfiles(saved.profiles, { showStage: true });
  assert.equal(reloaded.a.displayConfig.showStage, false);
  assert.equal(reloaded.b.displayConfig.showStage, true);
  assert.notEqual(reloaded.a.displayConfig, reloaded.b.displayConfig);
});

test('旧资料继承Docker默认值，个人客户显示开关仍可覆盖', () => {
  const c = fixture();
  const migrated = c.normalizeContactProfiles({a:{}, b:{}}, {showTags:false});
  assert.equal(migrated.a.displayConfig.showTags, false);
  assert.equal(migrated.b.displayConfig.showTags, false);
  c.remoteSync.enabled = true; c.remoteSync.managed.customer = ['showTags'];
  c.contactDisplayConfig.showTags = false;
  c.personal.customer['account|b']={showTags:true};
  assert.equal(c.personalCustomerFields('b').showTags, true);
  assert.equal(c.contactDisplayConfigForProfile(c.contactProfiles.b).showTags, true);
  assert.equal(c.saveCustomerDisplaySetting({key:'a',account:'account'}, 'showTags', true), true);
});

test('远程客户资料未关联登录账号或会话 JID 时不进行隐式名称绑定',()=>{
  const c=fixture();
  c.remoteSync.enabled=true;c.remoteSync.accountId='10001@c.us';c.remoteSync.ready=true;
  c.contactProfiles={'wa:20001@c.us':{name:'同名客户',nameKey:'同名客户'},'wa:20002@c.us':{name:'同名客户',nameKey:'同名客户'}};
  c.selectedKey='wa:20001@c.us';
  assert.equal(c.profileForKey('wa:20001@c.us','同名客户'),c.contactProfiles['wa:20001@c.us']);
  assert.equal(c.profileForKey('wa:20003@c.us','同名客户'),null);
  assert.equal(c.profileForKey('wa:20003@c.us','另一个客户'),null);
});

test('上下移动与拖动排序经序列化、远程乱序返回后仍能恢复', () => {
  const c = fixture();
  c.tagCatalog = c.normalizeTagCatalog(null).map(tag=>({...tag,customerKey:'a'}));
  c.moveTagCatalog('won', 'up');
  assert.deepEqual(plain(c.tagCatalog.map(t=>t.id)), ['priority','won','follow-up','high-priority']);
  c.moveTagCatalog('priority', '', 'high-priority');
  assert.deepEqual(plain(c.tagCatalog.map(t=>t.id)), ['won','follow-up','high-priority','priority']);
  const saved = c.writes.at(-1).tags;
  assert.deepEqual(plain(c.normalizeTagCatalog([...saved].reverse()).map(t=>t.id)), plain(saved.map(t=>t.id)));
});

test('边界、无效排序及远程未就绪不改变目录', () => {
  const c = fixture(); c.tagCatalog = c.normalizeTagCatalog(null).map(tag=>({...tag,customerKey:'a'}));
  const before = plain(c.tagCatalog);
  c.moveTagCatalog('priority','up'); c.moveTagCatalog('missing','down'); c.moveTagCatalog('priority','invalid');
  c.remoteSync.enabled = true; c.remoteSync.ready = false; c.moveTagCatalog('priority','down');
  assert.deepEqual(plain(c.tagCatalog), before);
  assert.equal(c.writes.length, 0);
});

test('列表按目录顺序显示标签且尊重各自客户的显示开关', () => {
  const c = fixture(); c.tagCatalog = c.normalizeTagCatalog(null).map(tag=>({...tag,customerKey:'a'}));
  c.tagCatalog.push({id:'b-priority',name:'重点客户',color:'#1677ff',customerKey:'b',order:4},{id:'b-won',name:'已成交',color:'#1677ff',customerKey:'b',order:5});
  c.contactProfiles.a.tagIds = ['priority','won']; c.contactProfiles.b.tagIds = ['b-priority','b-won'];
  const bBefore=plain(c.tagCatalog.filter(tag=>tag.customerKey==='b'));
  c.moveTagCatalog('won','', 'priority');
  const markup = c.contactMetaMarkup(c.contactProfiles.a);
  assert.ok(markup.indexOf('已成交') < markup.indexOf('重点客户'));
  c.saveCustomerDisplaySetting({key:'a',account:'local'}, 'showTags', false);
  assert.ok(!c.contactMetaMarkup(c.contactProfiles.a).includes('已成交'));
  assert.ok(c.contactMetaMarkup(c.contactProfiles.b).includes('已成交'));
  assert.deepEqual(plain(c.tagCatalog.filter(tag=>tag.customerKey==='b')),bBefore);
});

test('已删除的默认标签不会因排序恢复', () => {
  const c = fixture();
  const tags = c.normalizeTagCatalog([{id:'x',name:'自定义',order:0}], ['priority','follow-up','won','high-priority']);
  assert.deepEqual(plain(tags.map(t=>t.id)), ['x']);
});

test('已同步客户的联系统计变化立即入队，未变更不重复写，未就绪或未绑定客户不新建空记录',()=>{
  const a={name:'客户甲',note:'甲备注',tagIds:['t1'],messageCount:2,lastContactAt:1},b={name:'客户乙',note:'乙备注',tagIds:['t2'],messageCount:8,lastContactAt:2};
  const c=vm.createContext({remoteSync:{enabled:true,ready:true,records:{'contact:20001@c.us':{name:'客户甲'}}},contactTags:{},profile:a,other:b,selectedKey:'wa:20001@c.us',writes:[]});
  vm.runInContext(`function currentConversation(){return {key:selectedKey};} function currentContactProfile(){return profile;} function persistContactStore(){writes.push(JSON.parse(JSON.stringify(profile)));} ${functionSource('updateCurrentContactStats')}`,c);
  c.updateCurrentContactStats([{},{}],false);assert.equal(c.writes.length,0);
  c.updateCurrentContactStats([],true);assert.equal(c.writes.length,1);assert.equal(c.writes[0].messageCount,0);assert.ok(c.writes[0].lastContactAt>1);assert.equal(c.writes[0].note,'甲备注');assert.deepEqual(plain(c.writes[0].tagIds),['t1']);assert.equal(c.other.messageCount,8);
  c.updateCurrentContactStats([],false);assert.equal(c.writes.length,1);
  c.remoteSync.ready=false;c.updateCurrentContactStats([{}],true);assert.equal(c.writes.length,1);
  c.remoteSync.ready=true;c.remoteSync.records={};c.updateCurrentContactStats([{}],true);assert.equal(c.writes.length,1);
});

test('刷新时等待资料来源确定，远程初始化期间不闪现旧本地客户资料；连接失败仍解除启动等待',async()=>{
  const start=source.indexOf('  async function initializeRemoteSync(');
  const initialize=source.slice(start,source.indexOf('\n  }',start)+4);
  for(const remote of [false,true]){
    let resolveStatus,resolveSnapshot,syncStarted;
    const status=new Promise(resolve=>{resolveStatus=resolve;});
    const snapshot=new Promise(resolve=>{resolveSnapshot=resolve;});
    const started=new Promise(resolve=>{syncStarted=resolve;});
    const c=vm.createContext({contactStoreModeReady:false,remoteSync:{enabled:false},contactProfiles:{legacy:{note:'SAMPLE legacy'}},contactTags:{},
      extensionRequest:()=>status,runRemoteSync:()=>{syncStarted();return snapshot;},rowsRead:0,
      contactListRows:()=>{c.rowsRead++;return [];},updateContactListLayout(){},renderConversationHeaderTitle(){},
      panel:{querySelector:()=>({classList:{contains:()=>true}})},updateSyncStatus(){},setInterval(){},window:{addEventListener(){}}});
    vm.runInContext(functionSource('scanContactList')+'\n'+initialize,c);
    c.scanContactList();assert.equal(c.rowsRead,0);
    const pending=c.initializeRemoteSync();
    resolveStatus({ok:true,enabled:remote,configured:remote});
    if(remote){
      await started;
      assert.equal(Object.keys(c.contactProfiles).length,0,'legacy profiles must not be rendered as remote account data');
      c.scanContactList();assert.equal(c.rowsRead,0);
      resolveSnapshot();
    }
    await pending;
    assert.equal(c.contactStoreModeReady,true);assert.equal(c.rowsRead,1);
  }
  const c=vm.createContext({contactStoreModeReady:false,remoteSync:{},extensionRequest:async()=>{throw Error('SAMPLE offline');},scanContactList(){c.scanned=true;},setInterval(){},window:{addEventListener(){}}});
  vm.runInContext(initialize,c);await c.initializeRemoteSync();assert.equal(c.contactStoreModeReady,true);assert.equal(c.scanned,true);
});
