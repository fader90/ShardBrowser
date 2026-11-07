const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(process.env.PHONE_IDENTITY_SOURCE || path.join(__dirname, '..', 'content.js'), 'utf8');
function production(name) {
  const start = source.indexOf(`  function ${name}(`);
  assert.notEqual(start, -1, `missing ${name}`);
  const end = source.indexOf('\n  }', start) + 4;
  assert.ok(end > start, `unterminated ${name}`);
  return source.slice(start, end);
}
function fixture(overrides = {}) {
  const context = vm.createContext({
    cleanConversationTitle: value => String(value || '').trim(),
    remoteSync: {activeId: '', ...overrides.remoteSync},
    contactProfiles: overrides.contactProfiles || {},
    document: {querySelector: () => null},
  });
  vm.runInContext([
    production('normalizePhoneIdentity'),
    production('isPhoneTitle'),
    production('canonicalSyncJid'),
    production('conversationPhoneIdentity'),
  ].join('\n'), context);
  return context;
}

test('phone identity removes presentation characters and rejects incomplete or oversized values', () => {
  const c = fixture();
  assert.equal(c.normalizePhoneIdentity('+52 (55) 1234-5678'), '525512345678');
  assert.equal(c.normalizePhoneIdentity('123456'), '');
  assert.equal(c.normalizePhoneIdentity('1234567890123456'), '');
  assert.equal(c.normalizePhoneIdentity('abc525512345678'), '');
});

test('historical matching derives phone from real c.us identity but never treats LID digits as phone', () => {
  const c = fixture();
  assert.equal(c.conversationPhoneIdentity({key: 'wa:525512345678@c.us', name: '客户甲'}), '525512345678');
  assert.equal(c.conversationPhoneIdentity({key: 'wa:987654321012345@lid', name: '客户甲'}), '');
  assert.equal(c.conversationPhoneIdentity({key: 'wa:987654321012345@lid', name: '+52 (55) 1234-5678'}), '525512345678');
});

test('saved customer phone is the stable identifier even when WhatsApp currently exposes a LID', () => {
  const key = 'wa:987654321012345@lid';
  const c = fixture({contactProfiles: {[key]: {phone: '+52 55 1234 5678'}}});
  assert.equal(c.conversationPhoneIdentity({key, name: '客户甲'}), '525512345678');
});

test('native phone JID wins over stale profile and group IDs never identify an individual customer', () => {
  const key='wa:525512345678@c.us';
  const c=fixture({contactProfiles:{[key]:{phone:'525500000000'}},remoteSync:{activeId:'525599999999@c.us'}});
  assert.equal(c.conversationPhoneIdentity({key,name:'客户甲'}),'525512345678');
  assert.equal(c.conversationPhoneIdentity({key:'wa:120363456789@g.us',name:'+52 55 1234 5678'}),'');
  assert.equal(c.conversationPhoneIdentity({key:'wa:987654321012345@lid',name:'客户乙'}),'');
});

function historyFixture() {
  const c=fixture();
  Object.assign(c,{
    remoteSync:{enabled:true,ready:true,accountId:'525500000001@c.us',url:'https://sample.test',activeId:''},
    conversation:{key:'wa:987654321012345@lid',name:'同名客户'},requests:[],
    archivedHistory:null,archivedHistoryBusy:false,archivedHistoryError:'',archivedHistoryRequestKey:'',
    archivedConversationKey:'',archivedAccountKey:'',archivedIdentityKey:'',
    currentConversation(){return c.conversation;},renderArchivedHistory(){},scheduleScan(){},
    extensionRequest:async request=>{c.requests.push(request);return c.respond(request);},
    respond:async()=>({ok:true,matches:[]}),
  });
  const start=source.indexOf('  async function loadArchivedHistoryPage(');
  assert.ok(start>=0);
  vm.runInContext(source.slice(start,source.indexOf('\n  }',start)+4),c);
  return c;
}

test('history never falls back to a name match when full phone or exact JID has no result', async () => {
  const c=historyFixture();
  await c.loadArchivedHistoryPage();
  assert.equal(c.requests.length,1);
  assert.equal(c.requests[0].query,'987654321012345@lid');
  assert.equal(c.requests[0].accountId,c.remoteSync.accountId,'历史匹配必须携带当前账号，通过后台稳定账号校验');
  assert.equal(c.archivedHistory.matched,false);
});

test('LID history queries by saved full phone and retains the original backup account for reading', async () => {
  const c=historyFixture();
  c.contactProfiles[c.conversation.key]={phone:'+52 55 1234 5678'};
  c.respond=async request=>request.type==='shardx-backup-match'
    ? {ok:true,matches:[{accountId:'525500000002@c.us',chatId:'525512345678@c.us',phone:'525512345678',messageCount:1}]}
    : {ok:true,messages:[{id:'old-1',text:'历史消息'}],hasMore:false,cursor:1};
  await c.loadArchivedHistoryPage();
  assert.equal(c.requests[0].query,'525512345678');
  assert.equal(c.requests[1].accountId,'525500000002@c.us');
  assert.equal(c.archivedHistory.messages[0].text,'历史消息');
});

test('phone edits and service changes discard an in-flight history response', async () => {
  for(const change of [c=>{c.contactProfiles[c.conversation.key].phone='525599999999';},c=>{c.remoteSync.url='https://other.test';}]){
    const c=historyFixture();
    c.contactProfiles[c.conversation.key]={phone:'525512345678'};
    let finish;
    c.respond=()=>new Promise(resolve=>{finish=resolve;});
    const pending=c.loadArchivedHistoryPage();
    change(c);
    finish({ok:true,matches:[{accountId:'525500000002@c.us',chatId:'525512345678@c.us',phone:'525512345678'}]});
    await pending;
    assert.equal(c.requests.length,1,'stale response must not start reading another backup');
    assert.equal(c.archivedHistory,null);
  }
});

test('a newly backed-up current account does not hide pre-ban history for the same phone', async () => {
  const c=historyFixture();
  c.contactProfiles[c.conversation.key]={phone:'525512345678'};
  c.respond=async request=>request.type==='shardx-backup-match'
    ? {ok:true,matches:[
      {accountId:c.remoteSync.accountId,chatId:'525512345678@c.us',phone:'525512345678',messageCount:1},
      {accountId:'525500000002@c.us',chatId:'525512345678@c.us',phone:'525512345678',messageCount:200},
    ]}
    : {ok:true,messages:[],hasMore:false};
  await c.loadArchivedHistoryPage();
  assert.equal(c.requests[1].accountId,'525500000002@c.us');
  assert.equal(c.archivedHistory.sources.length,2,'retain both sources for viewing');
});
