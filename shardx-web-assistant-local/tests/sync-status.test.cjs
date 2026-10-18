const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const {SyncClient,BackupQueue} = require('../sync-client.js');
const source = fs.readFileSync(path.join(__dirname,'../content.js'),'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const record = (key, deleted=false) => ({key,revision:1,value:{name:key},deleted});

test('已保存统计只计算服务器记录，不把待上传新增/删除或冲突当作成功上传', async () => {
  const state={cursor:1,initialized:true,records:{
    'contact:1@c.us':record('contact:1@c.us'),
    'tag:old':record('tag:old',true),
    'settings:customer':record('settings:customer'),
  },pending:{}};
  const client=new SyncClient({state,save:async()=>{},request:async(route)=>{
    if(route.endsWith('/pull'))return {records:[],cursor:1,hasMore:false};
    return {results:[{key:'contact:2@c.us',conflict:true,current:record('contact:2@c.us')}]};
  }});
  await client.stage('contact:2@c.us',{name:'local'});
  await client.stage('contact:1@c.us',{},true);
  assert.deepEqual(client.snapshot().confirmed,{customers:1,tags:0,settings:1});
  assert.equal(client.snapshot().uploaded,0);
  await client.sync();
  assert.equal(client.snapshot().uploaded,0);
  assert.deepEqual(client.snapshot().confirmed,{customers:2,tags:0,settings:1});
  assert.equal(client.snapshot().pending,2);
});

test('部分批次失败保留已确认上传数，重启不把历史重新算作本次上传', async () => {
  let pushes=0;
  const client=new SyncClient({save:async()=>{},request:async(route,body)=>{
    if(route.endsWith('/pull'))return {records:[],cursor:0,hasMore:false};
    if(++pushes===2)throw Error('offline');
    return {results:body.changes.map(change=>({key:change.key,record:record(change.key)}))};
  }});
  for(let i=0;i<101;i++)await client.stage('tag:'+i,{name:'sample'});
  await assert.rejects(client.sync(),/offline/);
  const snapshot=client.snapshot();
  assert.equal(snapshot.uploaded,100);assert.equal(snapshot.confirmed.tags,100);assert.equal(snapshot.pending,1);
  assert.equal(snapshot.lastSyncedAt,0);
  const restarted=new SyncClient({state:plain(client.state),save:async()=>{},request:async()=>{throw Error('offline');}});
  assert.equal(restarted.snapshot().uploaded,0);assert.equal(restarted.snapshot().confirmed.tags,100);
});

test('同步成功记录完成时间且下一次同步不重复计数', async () => {
  const client=new SyncClient({save:async()=>{},request:async(route,body)=>route.endsWith('/pull')
    ? {records:[],cursor:0,hasMore:false}
    : {results:body.changes.map(change=>({key:change.key,record:record(change.key)}))}});
  await client.stage('contact:1@c.us',{name:'sample'});await client.sync();
  assert.equal(client.snapshot().uploaded,1);assert.ok(client.snapshot().lastSyncedAt>0);
  await client.sync();assert.equal(client.snapshot().uploaded,0);assert.equal(client.snapshot().confirmed.customers,1);
});

test('聊天备份后续批次失败时仍显示此前批次已确认的上传量',async()=>{
  let requests=0;
  const queue=new BackupQueue({save:async()=>{},fingerprint:async x=>x,request:async()=>{if(++requests===2)throw Error('offline');}});
  await queue.stage('1@c.us','SAMPLE',Array.from({length:3},(_,i)=>({id:String(i),text:'SAMPLE'})),1);
  await assert.rejects(queue.flush({batchSize:2}),/offline/);
  assert.equal(queue.snapshot().uploaded,2);assert.equal(queue.snapshot().pending,1);
  const restarted=new BackupQueue({state:plain(queue.state),save:async()=>{},fingerprint:async x=>x,request:async()=>{}});
  assert.equal(restarted.snapshot().uploaded,0);await restarted.flush();assert.equal(restarted.snapshot().uploaded,1);
});

test('后台同步响应保留备份部分成功的计数与剩余队列',async()=>{
  const crypto=require('node:crypto').webcrypto;
  const connection={enabled:true,url:'https://example.test',token:'SAMPLE-token-12345678901234567890'};
  const values={'shardx.sync.connection.v1':connection};
  const digest=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(connection.url+'|'+connection.token))).toString('hex');
  const key='shardx.sync.state.v1:'+digest+':1@c.us';
  values[key+':ai-cache-reset.v1']={completed:true};
  let requests=0;
  const context=vm.createContext({crypto,TextEncoder,URL,AbortSignal,ShardXSync:{SyncClient,BackupQueue},
    chrome:{runtime:{},storage:{local:{
      get(name,cb){cb({[name]:values[name]});},set(data,cb){Object.assign(values,plain(data));cb();},
    }}},fetch:async(url)=>{
      if(url.endsWith('/v1/chats/backup') && ++requests===2)throw Error('offline');
      return {ok:true,json:async()=>url.endsWith('/v1/sync/pull')
        ? {records:[],cursor:0,hasMore:false}
        : {config:{backup:{batchSize:2}}}};
    }});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../sync-background.js'),'utf8'),context);
  const queue=new BackupQueue({save:async state=>{values[key+':backup']=plain(state);},fingerprint:async x=>x});
  await queue.stage('2@c.us','SAMPLE',Array.from({length:3},(_,i)=>({id:String(i),text:'SAMPLE'})),1);
  const result=await context.syncHandle({type:'shardx-sync-run',accountId:'1@c.us'});
  assert.deepEqual(plain(result.backup),{pending:1,uploaded:2,error:'offline'});
});

function uiFixture() {
  const dom=new JSDOM('<body><div id="host"></div></body>');
  const c=vm.createContext({remoteSync:{configured:true,tokenVerifiedAt:0,url:'https://example.test',accountId:'1@c.us',requested:true,status:'已同步',metrics:null},
    document:dom.window.document,panel:dom.window.document.getElementById('host'),legacyContactProfiles:{},ASSISTANT_VERSION:'sample'});
  for(const name of ['escapeHtml','syncTokenState','syncMetricsMarkup','remoteSyncForm','updateSyncStatus']) {
    const start=source.indexOf(`  function ${name}(`);
    vm.runInContext(source.slice(start,source.indexOf('\n  }',start)+4),c);
  }
  c.panel.innerHTML=c.remoteSyncForm();
  return {dom,c};
}

test('客户管理以已配置状态解释空密码框，令牌不回填明文', () => {
  const {dom,c}=uiFixture();
  try {
    assert.equal(c.panel.querySelector('[data-sync-token]').value,'');
    assert.match(c.panel.querySelector('[data-sync-token-state]').textContent,/已配置在扩展后台/);
    assert.match(c.panel.querySelector('[data-sync-token]').placeholder,/留空保持/);
    c.remoteSync.tokenVerifiedAt=Date.now();c.updateSyncStatus();
    assert.match(c.panel.querySelector('[data-sync-token-state]').textContent,/已通过服务认证/);
    c.remoteSync.configured=false;c.updateSyncStatus();
    assert.match(c.panel.querySelector('[data-sync-token-state]').textContent,/尚未配置/);
  } finally {dom.window.close();}
});

test('统计实时更新且按登录账号隔离，未知数量不伪装为零', () => {
  const {dom,c}=uiFixture();
  try {
    assert.match(c.panel.querySelector('[data-sync-metrics]').textContent,/等待当前账号/);
    c.remoteSync.metrics={accountId:'1@c.us',confirmed:{customers:3,tags:6,settings:4},uploaded:2,pending:1,backupUploaded:8,backupPending:5,lastSyncedAt:Date.now()};
    c.updateSyncStatus();
    const metrics=c.panel.querySelector('[data-sync-metrics]').textContent;
    assert.match(metrics,/客户 3 位 · 标签 6 个 · 配置 4 项/);
    assert.match(metrics,/资料变更 2 条 · 聊天消息 8 条/);
    assert.match(metrics,/资料 1 条 · 聊天消息 5 条/);
    c.remoteSync.accountId='2@c.us';c.updateSyncStatus();
    assert.doesNotMatch(c.panel.querySelector('[data-sync-metrics]').textContent,/客户 3/);
    c.remoteSync.accountId='1@c.us';c.remoteSync.metrics.confirmed=null;c.updateSyncStatus();
    assert.match(c.panel.querySelector('[data-sync-metrics]').textContent,/等待服务器确认/);
  } finally {dom.window.close();}
});

test('首次离线采集无配置缓存也先持久化聊天，不先发网络；重启后应用最新策略再上传',async()=>{
 const connection={enabled:true,url:'https://example.test',token:'test-only-offline-sync-token-1234567890'},values={'shardx.sync.connection.v1':connection};let requests=0,online=false;
 const make=()=>{
  const c=vm.createContext({crypto:require('node:crypto').webcrypto,TextEncoder,URL,AbortSignal,ShardXSync:{SyncClient,BackupQueue},chrome:{runtime:{},storage:{local:{get(key,cb){cb({[key]:values[key]});},set(data,cb){Object.assign(values,plain(data));cb();}}}},fetch:async(url,opts)=>{
   requests++;if(!online)throw Error('offline');
   const body=JSON.parse(opts.body);
   if(url.endsWith('/v1/config'))return {ok:true,json:async()=>({config:{backup:{enabled:true,includeOriginal:false}}})};
   assert.equal(body.messages[0].originalText,undefined,'上传前重新应用服务端策略');return {ok:true,json:async()=>({ok:true,written:1})};
  }});vm.runInContext(fs.readFileSync(path.join(__dirname,'../sync-background.js'),'utf8'),c);return c;
 };
 const staged=await make().syncHandle({type:'shardx-backup-stage',accountId:'1@c.us',chatId:'2@c.us',name:'SAMPLE',capturedAt:1,messages:[{id:'m',direction:'incoming',text:'离线正文',originalText:'本地原文'}]});
 assert.equal(staged.pending,1);assert.equal(requests,0);assert.ok(Object.keys(values).some(key=>key.endsWith(':backup')));
 online=true;const done=await make().syncHandle({type:'shardx-backup-flush',accountId:'1@c.us'});assert.equal(done.pending,0);assert.equal(done.uploaded,1);assert.equal(requests,2);
});

test('同步正在进行时的新保存请求会安排后续同步，不丢到下一次15秒轮询',async()=>{
 const start=source.indexOf('  async function runRemoteSync('),body=source.slice(start,source.indexOf('\n  }',start)+4);let finish,requests=0;const scheduled=[];
 const c=vm.createContext({remoteSync:{enabled:true,busy:false,ready:true,accountId:'1@c.us',url:'https://example.test',dirty:{},status:''},refreshSyncIdentity:async()=>{},applyRemoteSnapshot(){},chatExporter:{backupStatus(){}},updateSyncStatus(){},clearTimeout(){},setTimeout(fn,ms){scheduled.push({fn,ms});return 1;},extensionRequest:async()=>{requests++;return requests===1?new Promise(r=>{finish=r;}):{ok:true,initialized:true,pending:0};}});
 vm.runInContext(body,c);const active=c.runRemoteSync();for(let i=0;i<20 && !finish;i++)await new Promise(r=>setTimeout(r,0));assert.ok(finish);
 await c.runRemoteSync();assert.equal(c.remoteSync.rerun,true);finish({ok:true,initialized:true,pending:0});await active;
 assert.equal(scheduled.length,1);assert.equal(scheduled[0].ms,1000);assert.equal(c.remoteSync.busy,false);await scheduled[0].fn();assert.equal(requests,2);
});

test('勾选Docker不冒充备份完成，失效/未识别/待上传/成功分别显示',()=>{
 const c=vm.createContext({runtimeState:{invalidated:true},remoteSync:{requested:true,configured:true,enabled:true,ready:true,accountId:'1@c.us',busy:false,metrics:{accountId:'1@c.us',pending:0,backupPending:0,lastSyncedAt:1}}});
 const s=source.indexOf('  function syncConnectionSummary(');vm.runInContext(source.slice(s,source.indexOf('\n  }',s)+4),c);
 assert.match(c.syncConnectionSummary(),/连接失效/);c.runtimeState.invalidated=false;c.remoteSync.ready=false;assert.match(c.syncConnectionSummary(),/识别账号/);
 c.remoteSync.ready=true;c.remoteSync.metrics.backupPending=2;assert.equal(c.syncConnectionSummary(),'待上传 2 项');
 c.remoteSync.metrics.backupPending=0;c.remoteSync.lastError='offline';assert.match(c.syncConnectionSummary(),/异常/);
 c.remoteSync.lastError='';assert.equal(c.syncConnectionSummary(),'最近同步成功');
 c.remoteSync.metrics.accountId='2@c.us';assert.match(c.syncConnectionSummary(),/等待首次同步/);
});
