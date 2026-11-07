const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');

const source = fs.readFileSync(process.env.CUSTOMER_SEARCH_SOURCE || path.join(__dirname, '../content.js'), 'utf8');
function functionSource(name) {
  const start = source.indexOf(`  function ${name}(`);
  assert.ok(start >= 0, `production function ${name}`);
  return source.slice(start, source.indexOf('\n  }', start) + 4);
}
const functions = ['cleanConversationTitle', 'isPhoneTitle', 'normalizePhoneIdentity', 'canonicalSyncJid', 'normalizeContactKeyPart', 'contactRowKeys',
  'normalizeCustomerSearchText', 'customerSearchScope', 'customerSearchIndex', 'customerSearchNearWord',
  'matchCustomerSearch', 'searchSavedCustomers', 'selectSavedCustomer'];
function fixture() {
  const c = vm.createContext({
    contactSearchCache:null, customerSearchCache:null, customerSearchRevision:0, contactStoreModeReady:true,
    remoteSync:{enabled:true, ready:true, accountId:'10001@c.us', chats:[{id:'5218114663824@c.us',name:'Original Alice'}]},
    tagCatalog:[{id:'a',name:'重要客户'},{id:'b',name:'转介绍'}], customerSections:new Set(), customerSelection:{},
    contactProfiles:{
      'wa:5218114663824@c.us':{name:'José Alice',note:'张女士 墨西哥',stage:'已联系',source:'网站',tagIds:['a'],updatedAt:1},
      'wa:8613812349082@c.us':{name:'李先生',note:'需回访',stage:'新客户',tagIds:['b'],updatedAt:2},
      'wa:908212345678901@lid':{name:'刘先生',note:'内部会话标识不是手机号',tagIds:[],updatedAt:3},
      'wa:5218111111111-9082@g.us':{name:'测试群组',tagIds:[],updatedAt:4},
    },
  });
  vm.runInContext(functions.map(functionSource).join('\n'), c);
  return c;
}
const keys = results => Array.from(results, result => result.key);

test('姓名、备注、来源、阶段、标签与原名称均参与查询，忽略大小写和重音', () => {
  const c = fixture();
  for (const query of ['JOSE', 'Alice', '张女士', '网站', '已联系', '重要', 'Original']) {
    assert.deepEqual(keys(c.searchSavedCustomers(query)), ['wa:5218114663824@c.us'], query);
  }
  assert.deepEqual(keys(c.searchSavedCustomers('墨西哥 Alice')), ['wa:5218114663824@c.us']);
});

test('完整手机号忽略国际前缀符号和分隔符，支持连续片段与尾号4位', () => {
  const c = fixture();
  for (const query of ['+52 (1) 81-1466-3824', '5218114663824', '1466', '3824', '３８２４']) {
    assert.deepEqual(keys(c.searchSavedCustomers(query)), ['wa:5218114663824@c.us'], query);
  }
  assert.deepEqual(keys(c.searchSavedCustomers('9082')), ['wa:8613812349082@c.us'], 'LID和群组ID不能冒充手机号');
});

test('没有客户资料的 WhatsApp 会话仍按手机号、尾号和原生显示名搜索，并可稳定选中', () => {
  const c = fixture();
  c.remoteSync.chats = [...c.remoteSync.chats, {id:'8613999912344@c.us',name:'+86 13999912344'}];
  for (const query of ['8613999912344', '+86 139 9991 2344', '2344']) {
    assert.deepEqual(keys(c.searchSavedCustomers(query)), ['wa:8613999912344@c.us'], query);
  }
  assert.equal(c.searchSavedCustomers('2344', true).length, 1);
  assert.equal(c.searchSavedCustomers('13999').length, 1);
  assert.equal(c.selectSavedCustomer('wa:8613999912344@c.us'), true);
  assert.equal(c.customerSelection.key, 'wa:8613999912344@c.us');
  assert.equal(c.contactProfiles['wa:8613999912344@c.us'], undefined, 'search must not create a customer profile');
});

test('精准模式匹配整字段，4位手机号按尾号精准匹配', () => {
  const c = fixture();
  assert.equal(c.searchSavedCustomers('Alice', true).length, 0);
  assert.equal(c.searchSavedCustomers('Jose Alice', true).length, 1);
  assert.equal(c.searchSavedCustomers('3824', true).length, 1);
  assert.equal(c.searchSavedCustomers('1466', true).length, 0);
  assert.equal(c.searchSavedCustomers('+52 1 81 1466 3824', true).length, 1);
});

test('模糊姓名支持一次输入错误，手机号不进行相似数字猜测', () => {
  const c = fixture();
  assert.equal(c.searchSavedCustomers('Alic').length, 1);
  assert.equal(c.searchSavedCustomers('Alicf').length, 1);
  assert.equal(c.searchSavedCustomers('Alicf', true).length, 0);
  assert.equal(c.searchSavedCustomers('5218114663825').length, 0);
});

test('精准姓名和手机号尾号结果优先，标签筛选继续生效', () => {
  const c = fixture();
  c.contactProfiles['wa:1234567899082@c.us']={name:'李先生二',tagIds:['a'],updatedAt:99};
  c.customerSearchRevision++;
  assert.equal(c.searchSavedCustomers('李先生')[0].key, 'wa:8613812349082@c.us');
  assert.deepEqual(keys(c.searchSavedCustomers('9082', false, 'b')), ['wa:8613812349082@c.us']);
});

test('相同快照和查询复用索引与结果，资料编辑和远程快照替换使缓存失效', () => {
  const c = fixture(), index = c.customerSearchIndex(), results = c.searchSavedCustomers('Alice');
  assert.strictEqual(c.customerSearchIndex(), index);
  assert.strictEqual(c.searchSavedCustomers('Alice'), results);
  c.contactProfiles['wa:5218114663824@c.us'].note='新备注';
  c.customerSearchRevision++;
  assert.equal(c.searchSavedCustomers('新备注').length, 1);
  assert.notStrictEqual(c.customerSearchIndex(), index);
  c.contactProfiles={};
  c.remoteSync.chats=[];
  assert.equal(c.searchSavedCustomers('Alice').length, 0);
});

test('账号切换、未完成初始化和远程未就绪不返回旧账号资料', () => {
  const c = fixture();
  c.searchSavedCustomers('Alice');
  c.remoteSync.ready=false;
  assert.equal(c.searchSavedCustomers('Alice').length, 0);
  assert.equal(c.selectSavedCustomer('wa:5218114663824@c.us'), false);
  c.remoteSync.accountId='10002@c.us';c.remoteSync.ready=true;c.contactProfiles={};c.remoteSync.chats=[];
  assert.equal(c.searchSavedCustomers('Alice').length, 0);
  c.contactStoreModeReady=false;
  assert.equal(c.customerSearchIndex().entries.length, 0);
  c.remoteSync.enabled=false;
  c.contactProfiles={'chat:alice':{name:'Alice',tagIds:[]}};
  assert.equal(c.searchSavedCustomers('Alice').length, 0);
  c.contactStoreModeReady=true;
  assert.equal(c.searchSavedCustomers('Alice').length, 1, '初始化完成后相同数据对象也要解除空索引缓存');
});

test('选择搜索结果始终按稳定key绑定客户，不通过相同姓名合并', () => {
  const c = fixture();
  c.contactProfiles['wa:8613812349082@c.us'].name='José Alice';
  assert.equal(c.selectSavedCustomer('wa:8613812349082@c.us'), true);
  assert.equal(c.customerSelection.key, 'wa:8613812349082@c.us');
  assert.equal(c.customerSelection.account, '10001@c.us');
  assert.equal(c.selectSavedCustomer('missing'), false);
});

test('1万条客户的重复搜索不重建索引；连续查询测量', t => {
  const c = fixture();
  c.contactProfiles=Object.fromEntries(Array.from({length:10000}, (_, i) => [`wa:${8613800000000+i}@c.us`, {name:`客户${i}`,note:`备注 ${i}`,tagIds:['a'],updatedAt:i}]));
  const start = performance.now(), index=c.customerSearchIndex(), indexedAt=performance.now();
  for(const query of ['客户1','客户12','客户123','9999','+86 13800009999'])c.searchSavedCustomers(query);
  const searchedAt=performance.now(), result=c.searchSavedCustomers('9999');
  for(let i=0;i<100;i++)assert.strictEqual(c.searchSavedCustomers('9999'),result);
  assert.strictEqual(c.customerSearchIndex(),index);
  t.diagnostic(JSON.stringify({customers:10000,indexMs:+(indexedAt-start).toFixed(2),fiveQueriesMs:+(searchedAt-indexedAt).toFixed(2),cached100Ms:+(performance.now()-searchedAt).toFixed(2)}));
});

module.exports={functionSource,functions};
