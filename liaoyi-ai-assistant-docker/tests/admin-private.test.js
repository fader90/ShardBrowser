import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createStore} from '../store.js';
import {createAdminStore,createAdminWriter} from '../admin-store.js';

const accountId='10001@c.us',chatId='20001@c.us';
function fixture(t){
  const db=new Database(':memory:');t.after(()=>db.close());
  const store=createStore(db,'a');store.backup(accountId,chatId,'插件客户',[{id:'m1',direction:'incoming',text:'聊天正文'}],Date.now());
  store.push(accountId,[{key:'contact:'+chatId,baseRevision:0,value:{name:'插件姓名',note:'插件备注'}}]);
  return {db,store,admin:createAdminStore(db,'a',store),writer:createAdminWriter(db,'a')};
}
test('后台私有备注和客户资料按工作空间、账号、客户隔离，支持搜索且不进入插件同步',t=>{
  const {db,store,admin,writer}=fixture(t);
  const initial=store.pull(accountId,0);
  writer.account({accountId,baseRevision:0,value:{note:'销售甲 <b>仅后台</b>'}});
  const saved=writer.customer({accountId,chatId,baseRevision:0,value:{name:'内部称呼',note:'内部跟进策略',tags:'审核、重点',important:true}});
  assert.equal(saved.privateRecord.revision,1);
  assert.equal(admin.accounts({query:'销售甲'}).accounts[0].privateNote,'销售甲 <b>仅后台</b>');
  assert.equal(admin.customers(accountId,{query:'内部跟进策略'}).total,1);
  assert.equal(admin.customer(accountId,chatId).adminPrivate.value.name,'内部称呼');
  assert.equal(admin.customer(accountId,chatId).profile.note,'插件备注');
  assert.equal(admin.customer('10002@c.us',chatId).adminPrivate.revision,0);
  assert.equal(createAdminStore(db,'b',createStore(db,'b')).customer(accountId,chatId).adminPrivate.revision,0);
  assert.deepEqual(store.pull(accountId,0),initial);
  assert.doesNotMatch(JSON.stringify(store.messages(accountId,chatId)),/内部称呼|内部跟进策略|销售甲/);
  assert.equal(admin.overview().privateRevision,2);
  store.push(accountId,[{key:'contact:'+chatId,baseRevision:1,value:{name:'插件更新',note:'新的插件备注'}}]);
  assert.equal(admin.customer(accountId,chatId).adminPrivate.value.note,'内部跟进策略');
});
test('后台私有资料拒绝过期写入、未知字段、无效类型和不存在的目标；清空备注保留版本',t=>{
  const {writer,admin}=fixture(t);
  writer.account({accountId,baseRevision:0,value:{note:'旧备注'}});
  assert.throws(()=>writer.account({accountId,baseRevision:0,value:{note:'覆盖'}}),e=>e.statusCode===409);
  assert.throws(()=>writer.account({accountId,baseRevision:1,value:{note:'x'.repeat(2001)}}),e=>e.statusCode===400);
  assert.throws(()=>writer.customer({accountId,chatId,baseRevision:0,value:{important:'false'}}),e=>e.statusCode===400);
  assert.throws(()=>writer.customer({accountId,chatId,baseRevision:0,value:{apiKey:'private'}}),e=>e.statusCode===400);
  assert.throws(()=>writer.customer({accountId,chatId:'99999@c.us',baseRevision:0,value:{note:'孤立'}}),e=>e.statusCode===404);
  writer.account({accountId,baseRevision:1,value:{note:''}});
  assert.equal(admin.accounts().accounts[0].privateNote,'');
  assert.equal(admin.accounts().accounts[0].privateRevision,2);
});
test('真实HTTP：独立管理令牌才能编辑、冲突返回409、跨域拦截、重启保留、插件读取不泄漏',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'private-admin-')),file=path.join(dir,'cache.db');
  const db=new Database(file),store=createStore(db,'a');
  store.backup(accountId,chatId,'插件客户',[{id:'m1',direction:'incoming',text:'聊天正文'}],Date.now());db.close();
  const listener=net.createServer();await new Promise(r=>listener.listen(0,'127.0.0.1',r));const port=listener.address().port;await new Promise(r=>listener.close(r));
  const plugin='test-only-plugin-token-1234567890',admin='test-only-admin-token-1234567890',url='http://127.0.0.1:'+port;
  let child;
  const stop=async()=>{if(child && child.exitCode===null){const ended=once(child,'exit');child.kill('SIGTERM');await ended;}};
  t.after(async()=>{await stop();fs.rmSync(dir,{recursive:true,force:true});});
  async function start(){
    child=spawn(process.execPath,['server.js'],{cwd:path.resolve(import.meta.dirname,'..'),env:{...process.env,PORT:String(port),DB_PATH:file,WORKSPACE_ID:'a',CACHE_API_TOKEN:plugin,BACKUP_ADMIN_TOKEN:admin,RUNTIME_CONFIG_PATH:'',RUNTIME_MODEL_CONFIG_PATH:''},stdio:'ignore'});
    for(let i=0;i<100;i++){try{if((await fetch(url+'/health')).ok)return;}catch{}await new Promise(r=>setTimeout(r,30));}
    throw new Error('service did not start');
  }
  async function post(route,body,token=admin,origin){
    const response=await fetch(url+route,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,...(origin?{Origin:origin}:{})},body:JSON.stringify(body)});
    return {status:response.status,data:await response.json()};
  }
  await start();
  const input={accountId,baseRevision:0,value:{note:'仅管理后台的账号备注'}};
  assert.equal((await post('/admin/api/account-note',input,plugin)).status,401);
  assert.equal((await post('/admin/api/account-note',input,admin,'https://evil.example')).status,403);
  assert.equal((await post('/admin/api/account-note',input)).status,200);
  assert.equal((await post('/admin/api/account-note',input)).status,409);
  const customer={accountId,chatId,baseRevision:0,value:{name:'私有客户',note:'客户私有内容'}};
  assert.equal((await post('/admin/api/customer-private',customer)).status,200);
  assert.equal((await post('/admin/api/customer-private',customer,plugin)).status,401);
  assert.equal((await post('/v1/customer-private',customer,plugin)).status,404);
  for(const [route,body] of [['/v1/sync/pull',{accountId}],['/v1/chats/list',{accountId}],['/v1/chats/messages',{accountId,chatId}]]){
    const result=await post(route,body,plugin);assert.equal(result.status,200);assert.doesNotMatch(JSON.stringify(result.data),/私有客户|客户私有内容|仅管理后台/);
  }
  await stop();await start();
  assert.equal((await post('/admin/api/accounts',{})).data.accounts[0].privateNote,input.value.note);
  assert.equal((await post('/admin/api/customer',{accountId,chatId})).data.customer.adminPrivate.value.note,customer.value.note);
});
