import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createStore} from '../store.js';
import {createAdminStore} from '../admin-store.js';
import {backupBundle,restoreBundle,exportBundle} from '../scripts/data-transfer.mjs';
const a='10001@c.us',b='10002@c.us',chat='20001@c.us';
const msg=(id,text,extra={})=>({id,text,direction:'incoming',sender:'客户',time:'12:00',...extra});
function setup(t){const db=new Database(':memory:');t.after(()=>db.close());return {db,store:createStore(db,'team')};}
test('封号/网页清空/只传新消息不会移除旧账号或旧会话记录',t=>{
 const {db,store}=setup(t),now=Date.now();
 store.backup(a,chat,'旧客户',[msg('old','封号前正文')],now);
 store.backup(a,chat,'旧客户',[msg('new','新正文')],now+1);
 assert.throws(()=>store.backup(a,chat,'',[],now+2));
 store.backup(b,chat,'新账号',[msg('old','其他账号正文')],now+3);
 const admin=createAdminStore(db,'team',store);
 assert.equal(admin.accounts().total,2);assert.equal(store.messages(a,chat).total,2);
 assert.equal(store.messages(a,chat).messages[0].text,'封号前正文');
 assert.equal(store.messages(b,chat).messages[0].text,'其他账号正文');
});
test('空字段/重绘不抹除已备份正文、译文、元数据和附件；撤回仍保留已采集正文',t=>{
 const {store}=setup(t),now=Date.now();
 store.backup(a,chat,'客户',[msg('one','首次正文',{quote:'引用',originalText:'输入原文',translations:[{text:'Hola'}],attachments:[{type:'image',url:'https://example.test/a.jpg'}]})],now);
 store.backup(a,chat,'客户',[msg('one','',{sender:'',time:'',quote:'',originalText:'',translations:[],attachments:[]})],now+1);
 let m=store.messages(a,chat).messages[0];assert.equal(m.text,'首次正文');assert.equal(m.time,'12:00');assert.equal(m.translations[0].text,'Hola');assert.equal(m.attachments.length,1);
 store.backup(a,chat,'客户',[msg('one','[已撤回消息]',{isRevoked:true,attachments:[],translations:[]})],now+2);
 m=store.messages(a,chat).messages[0];assert.equal(m.isRevoked,true);assert.equal(m.text,'首次正文');assert.equal(m.attachments.length,1);
 store.backup(a,chat,'客户',[msg('one','误恢复')],now+3);assert.equal(store.messages(a,chat).messages[0].text,'首次正文');
});
test('消息编辑保留旧版本、附件和译文，可分页查询；幂等不膨胀；版本按三元组隔离',t=>{
 const {db,store}=setup(t),now=Date.now(),admin=createAdminStore(db,'team',store);
 store.backup(a,chat,'客户',[msg('one','旧正文',{translations:[{text:'Old'}]})],now);
 store.backup(a,chat,'客户',[msg('one','编辑后的正文')],now+1);
 assert.equal(store.messages(a,chat).messages[0].text,'编辑后的正文');assert.equal(store.messages(a,chat).messages[0].translations,undefined);
 const input={messageId:'one'},history=admin.messageHistory(a,chat,input);
 assert.equal(history.total,1);assert.equal(history.versions[0].message.text,'旧正文');assert.equal(history.versions[0].message.translations[0].text,'Old');
 assert.equal(admin.messages(a,chat).messages[0].historyCount,1);
 for(let i=0;i<5;i++)store.backup(a,chat,'客户',[msg('one','编辑后的正文')],now+2+i);
 assert.equal(admin.messageHistory(a,chat,input).total,1);
 store.backup(a,chat,'客户',[{id:'one',direction:'unknown',text:'',attachments:[],translations:[],sender:'',time:'',quote:'',status:'',originalText:''}],now+8);
 assert.equal(admin.messageHistory(a,chat,input).total,1);
 assert.equal(store.messages(a,chat).messages[0].attachments,undefined);
 assert.equal(store.messages(a,chat).messages[0].text,'编辑后的正文');
 assert.equal(admin.messageHistory(b,chat,input).total,0);
 assert.equal(createAdminStore(db,'other',createStore(db,'other')).messageHistory(a,chat,input).total,0);
 assert.throws(()=>admin.messageHistory(a,chat,{messageId:'one',after:-1}),/游标/);
 for(let i=0;i<102;i++)store.backup(a,chat,'客户',[msg('one','版本'+i)],now+20+i);
 const first=admin.messageHistory(a,chat,input),second=admin.messageHistory(a,chat,{...input,after:first.cursor});
 assert.equal(first.versions.length,100);assert.equal(second.versions.length,3);assert.equal(second.hasMore,false);
 assert.equal(new Set([...first.versions,...second.versions].map(v=>v.versionId)).size,103);
 assert.throws(()=>store.backup(a,chat,'客户',[msg('one','非法事务'),msg('','无ID')],now+300));
 assert.equal(admin.messageHistory(a,chat,input).total,103);
});
test('旧数据库原地升级不清空；备份、还原与逻辑导出包含版本和后台私有资料',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'retention-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'old.db');let db=new Database(file),store=createStore(db,'team'),now=Date.now();
 store.backup(a,chat,'客户',[msg('one','旧内容')],now);
 db.exec('DROP TABLE chat_message_versions');db.close();
 db=new Database(file);store=createStore(db,'team');assert.equal(store.messages(a,chat).messages[0].text,'旧内容');
 store.backup(a,chat,'客户',[msg('one','新版内容')],now+1);
 db.prepare('INSERT INTO admin_private_records VALUES(?,?,?,?,?,?)').run('team',a,'',JSON.stringify({note:'内部备注'}),1,now);db.close();
 const bundle=path.join(dir,'bundle'),restored=path.join(dir,'restored.db'),output=path.join(dir,'export.jsonl');
 const manifest=await backupBundle(file,bundle,'chat');assert.equal(manifest.data.tables.chat_message_versions.rows,1);assert.equal(manifest.data.tables.admin_private_records.rows,1);
 await restoreBundle(bundle,restored);await exportBundle(bundle,output);
 assert.match(fs.readFileSync(output,'utf8'),/旧内容/);
 db=new Database(restored);t.after(()=>db.close());store=createStore(db,'team');
 assert.equal(createAdminStore(db,'team',store).messageHistory(a,chat,{messageId:'one'}).versions[0].message.text,'旧内容');
});

test('真实HTTP：网页消失后旧账号仍可读取，版本接口管理鉴权、分页校验及重启持久化',async t=>{
 const {spawn}=await import('node:child_process'),{once}=await import('node:events'),{default:net}=await import('node:net');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'retention-http-')),file=path.join(dir,'cache.db');
 const listener=net.createServer();await new Promise(r=>listener.listen(0,'127.0.0.1',r));const port=listener.address().port;await new Promise(r=>listener.close(r));
 const token='test-only-archive-plugin-1234567890',admin='test-only-archive-admin-1234567890',url='http://127.0.0.1:'+port;
 let child;const stop=async()=>{if(child && child.exitCode===null){const ended=once(child,'exit');child.kill('SIGTERM');await ended;}};
 t.after(async()=>{await stop();fs.rmSync(dir,{recursive:true,force:true});});
 async function start(){
  child=spawn(process.execPath,['server.js'],{cwd:path.resolve(import.meta.dirname,'..'),env:{...process.env,DB_PATH:file,PORT:String(port),CACHE_API_TOKEN:token,BACKUP_ADMIN_TOKEN:admin,WORKSPACE_ID:'team',RUNTIME_CONFIG_PATH:'',RUNTIME_MODEL_CONFIG_PATH:''},stdio:'ignore'});
  for(let i=0;i<100;i++){try{if((await fetch(url+'/health')).ok)return;}catch{}await new Promise(r=>setTimeout(r,30));}throw Error('test service startup failed');
 }
 async function post(route,body,auth=token){const r=await fetch(url+route,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+auth},body:JSON.stringify(body)});return {status:r.status,data:await r.json()};}
 await start();const now=Date.now();
 for(const [offset,message] of [msg('old','封号前原文'),msg('old','编辑后正文'),msg('old','',{sender:'',time:''}),msg('new','新消息')].entries()){
  assert.equal((await post('/v1/chats/backup',{accountId:a,chatId:chat,capturedAt:now+offset,messages:[message]})).status,200);
 }
 assert.equal((await post('/v1/chats/backup',{accountId:b,chatId:chat,capturedAt:now,messages:[msg('old','另一个账号')]})).status,200);
 await stop();await start();
 const accounts=await post('/admin/api/accounts',{},admin);assert.equal(accounts.data.total,2);
 const saved=await post('/admin/api/messages',{accountId:a,chatId:chat},admin);assert.equal(saved.data.total,2);assert.equal(saved.data.messages[0].text,'编辑后正文');assert.equal(saved.data.messages[0].historyCount,1);
 const query={accountId:a,chatId:chat,messageId:'old'};
 assert.equal((await post('/admin/api/message-history',query)).status,401);
 const history=await post('/admin/api/message-history',query,admin);assert.equal(history.status,200);assert.equal(history.data.versions[0].message.text,'封号前原文');
 assert.equal((await post('/admin/api/message-history',{...query,accountId:b},admin)).data.total,0);
 assert.equal((await post('/admin/api/message-history',{...query,after:-1},admin)).status,400);
});

test('旧格式快照清单未登记可选表时仍可校验还原，逻辑导出不遗漏实际已有表',async t=>{
 const {verifyBundle}=await import('../scripts/data-transfer.mjs');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'retention-legacy-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'source.db'),db=new Database(file),store=createStore(db,'team'),now=Date.now();
 store.backup(a,chat,'客户',[msg('one','以前的正文')],now);store.backup(a,chat,'客户',[msg('one','编辑后')],now+1);db.close();
 const bundle=path.join(dir,'snapshot');await backupBundle(file,bundle,'chat');
 const manifestFile=path.join(bundle,'manifest.json'),manifest=JSON.parse(fs.readFileSync(manifestFile));delete manifest.data.tables.chat_message_versions;delete manifest.data.tables.admin_private_records;fs.writeFileSync(manifestFile,JSON.stringify(manifest));
 await verifyBundle(bundle);await restoreBundle(bundle,path.join(dir,'restored.db'));await exportBundle(bundle,path.join(dir,'logical.jsonl'));
 assert.match(fs.readFileSync(path.join(dir,'logical.jsonl'),'utf8'),/chat_message_versions/);
});
