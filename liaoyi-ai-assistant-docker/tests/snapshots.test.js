import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import Database from 'better-sqlite3';
import {createStore} from '../store.js';
import {verifyBundle,restoreBundle} from '../scripts/data-transfer.mjs';
const account='10001@c.us',chat='20001@c.us';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn){for(let i=0;i<200;i++){if(await fn())return;await sleep(20);}throw Error('snapshot test timed out');}
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'snapshots-')),file=path.join(dir,'cache.db');
 const db=new Database(file);db.pragma('journal_mode=WAL');const store=createStore(db,'team');
 t.after(()=>{if(db.open)db.close();fs.rmSync(dir,{recursive:true,force:true});});
 return {dir,file,db,store};
}
const message=(text)=>({id:'one',direction:'incoming',text});
test('快照配置默认开启并安全定时清理；显式关闭与错误参数',async()=>{
 const {snapshotSettings}=await import('../snapshots.js');
 assert.deepEqual(snapshotSettings({},'/data/cache.db'),{enabled:true,intervalMs:3600000,cleanup:{enabled:true,intervalMs:21600000,keepHours:24,keepDays:30,objectGraceHours:24},directory:'/data/snapshots'});
 assert.equal(snapshotSettings({BACKUP_SNAPSHOT_ENABLED:'false'}).enabled,false);
 for(const env of [{BACKUP_SNAPSHOT_ENABLED:'maybe'},{BACKUP_SNAPSHOT_INTERVAL_MINUTES:'0'},{BACKUP_SNAPSHOT_INTERVAL_MINUTES:'1.5'}])assert.throws(()=>snapshotSettings(env));
});
test('WAL在线快照：启动/首次上传/定时/手动；保留旧快照；校验恢复旧正文及历史版本',async t=>{
 const {SnapshotService}=await import('../snapshots.js');const {dir,file,db,store}=fixture(t),events=[],directory=path.join(dir,'snapshots');
 store.backup(account,chat,'客户',[message('封号前正文')],Date.now());
 const service=new SnapshotService(file,{enabled:true,directory,intervalMs:300},(event,details)=>events.push({event,...details}));t.after(()=>service.close());
 const start=await service.start();assert.equal(start.total,1);assert.equal(start.lastErrorCode,'');const original=path.join(directory,start.latest.name);
 store.backup(account,chat,'客户',[message('编辑后的正文')],Date.now()+1);
 service.recordBackup({accountId:account,written:1,count:1,text:'绝不能写入日志的正文',token:'绝不能写入日志的令牌'});
 await until(()=>events.some(e=>e.event==='snapshot_completed'&&e.reason==='first_upload'));
 await until(()=>events.some(e=>['snapshot_completed','snapshot_skipped'].includes(e.event)&&e.reason==='scheduled'));
 const [manual,coalesced]=await Promise.all([service.run(),service.run()]);assert.equal(manual.latest.name,coalesced.latest.name);
 assert.ok(manual.total>=2);assert.equal(fs.existsSync(original),true);
 await verifyBundle(original);const restored=path.join(dir,'restore.db');await restoreBundle(original,restored);
 const old=new Database(restored);assert.equal(createStore(old,'team').messages(account,chat).messages[0].text,'封号前正文');old.close();
 const latest=path.join(directory,manual.latest.name);const m=await verifyBundle(latest);assert.equal(m.data.tables.chat_message_versions.rows,1);
 const journal=fs.readFileSync(path.join(directory,'events/backup-events.jsonl'),'utf8');
 assert.match(journal,/chat_backup_committed|snapshot_completed/);assert.doesNotMatch(journal,/封号前正文|编辑后的正文|绝不能|token/);
 await service.close();db.close();
 const incomplete=path.join(directory,'snapshot-2099-01-01T00-00-00-000Z-00000000-0000-0000-0000-000000000000');fs.mkdirSync(incomplete);const broken=JSON.parse(fs.readFileSync(path.join(original,'manifest.json'),'utf8'));broken.chunks=[];fs.writeFileSync(path.join(incomplete,'manifest.json'),JSON.stringify(broken));
 const partial=path.join(directory,'.snapshot-interrupted.partial');fs.mkdirSync(partial);fs.writeFileSync(path.join(partial,'database.partial.sqlite'),'interrupted');
 const persisted=fs.readdirSync(directory).filter(name=>name.startsWith('snapshot-')&&name!==path.basename(incomplete)).length;
 const reopened=new SnapshotService(file,{enabled:true,directory,intervalMs:60000});t.after(()=>reopened.close());
 const restarted=await reopened.start();assert.equal(restarted.total,persisted);assert.equal(fs.existsSync(original),true);assert.equal(fs.existsSync(partial),true);
 const chunk=m.chunks[0],object=path.join(directory,'objects',chunk.sha256.slice(0,2),chunk.sha256+'.gz');fs.appendFileSync(object,'tamper');await assert.rejects(verifyBundle(latest),/mismatch/);
});
test('快照失败明确可见且不删除旧快照；目录修复后可重试；关闭不创建文件',async t=>{
 const {SnapshotService}=await import('../snapshots.js');const {dir,file,store}=fixture(t);store.backup(account,chat,'客户',[message('正文')],Date.now());
 const blocked=path.join(dir,'blocked');fs.writeFileSync(blocked,'do not overwrite');
 const events=[],service=new SnapshotService(file,{enabled:true,directory:blocked,intervalMs:60000},(event,details)=>events.push({event,...details}));t.after(()=>service.close());
 assert.notEqual((await service.start()).lastErrorCode,'');await assert.rejects(service.run(),/快照失败/);
 assert.equal(fs.readFileSync(blocked,'utf8'),'do not overwrite');
 fs.renameSync(blocked,blocked+'.original');const recovered=await service.run();assert.equal(recovered.total,1);assert.equal(recovered.lastErrorCode,'');
 assert.ok(events.some(e=>e.event==='snapshot_failed'));
 const oldSnapshot=path.join(blocked,recovered.latest.name);await verifyBundle(oldSnapshot);
 // A journal path failure is visible but does not destroy or disable valid snapshots.
 const eventsDir=path.join(blocked,'events');fs.renameSync(eventsDir,eventsDir+'.saved');fs.writeFileSync(eventsDir,'blocked journal');
 const withLogFailure=await service.run();assert.equal(withLogFailure.lastErrorCode,'');assert.notEqual(withLogFailure.logErrorCode,'');
 await verifyBundle(oldSnapshot);fs.unlinkSync(eventsDir);fs.renameSync(eventsDir+'.saved',eventsDir);
 assert.equal((await service.run()).logErrorCode,'');
 const disabled=new SnapshotService(file,{enabled:false,directory:path.join(dir,'disabled'),intervalMs:60000});
 assert.equal((await disabled.start()).enabled,false);await assert.rejects(disabled.run());assert.equal(fs.existsSync(path.join(dir,'disabled')),false);
});
test('事件日志轮转只影响日志，保留所有快照目录；异常日志路径不覆盖',async t=>{
 const {createEventJournal}=await import('../snapshots.js');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'snapshot-journal-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const snapshot=path.join(dir,'snapshot-preserved');fs.mkdirSync(snapshot);fs.writeFileSync(path.join(snapshot,'database.sqlite'),'database sentinel');
 const events=path.join(dir,'events'),write=createEventJournal(events,100,2);
 for(let i=0;i<20;i++)write({event:'snapshot_completed',count:i});
 assert.ok(fs.existsSync(path.join(events,'backup-events.jsonl.2')));assert.equal(fs.existsSync(path.join(events,'backup-events.jsonl.3')),false);
 assert.equal(fs.readFileSync(path.join(snapshot,'database.sqlite'),'utf8'),'database sentinel');
 fs.unlinkSync(path.join(events,'backup-events.jsonl'));fs.symlinkSync(path.join(snapshot,'database.sqlite'),path.join(events,'backup-events.jsonl'));
 assert.throws(()=>write({event:'test'}));assert.equal(fs.readFileSync(path.join(snapshot,'database.sqlite'),'utf8'),'database sentinel');
});
test('HTTP：管理鉴权、手动创建、重启持久化；网页新消息不删除封号前快照',async t=>{
 const {dir,file,store}=fixture(t);store.backup(account,chat,'客户',[message('封号前旧记录')],Date.now());
 const listener=net.createServer();await new Promise(r=>listener.listen(0,'127.0.0.1',r));const port=listener.address().port;await new Promise(r=>listener.close(r));
 const token='test-only-snapshot-plugin-1234567890',admin='test-only-snapshot-admin-1234567890',url='http://127.0.0.1:'+port,directory=path.join(dir,'snapshots');
 let child;const stop=async()=>{if(child && child.exitCode===null){const exit=once(child,'exit');child.kill('SIGTERM');await exit;}};t.after(stop);
 async function start(){child=spawn(process.execPath,['server.js'],{cwd:path.resolve(import.meta.dirname,'..'),env:{...process.env,DB_PATH:file,PORT:String(port),CACHE_API_TOKEN:token,BACKUP_ADMIN_TOKEN:admin,WORKSPACE_ID:'team',BACKUP_SNAPSHOT_ENABLED:'true',BACKUP_SNAPSHOT_DIR:directory,BACKUP_SNAPSHOT_INTERVAL_MINUTES:'60',RUNTIME_CONFIG_PATH:'',RUNTIME_MODEL_CONFIG_PATH:''},stdio:'ignore'});await until(async()=>{try{return (await fetch(url+'/health')).ok;}catch{return false;}});}
 const post=async(route,body={},auth=admin,extra={})=>{const r=await fetch(url+route,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+auth,...extra},body:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
 await start();
 assert.equal((await post('/admin/api/snapshots',{},token)).status,401);
 assert.equal((await post('/admin/api/snapshots',{},admin,{Origin:'https://untrusted.test'})).status,403);
 const before=await post('/admin/api/snapshots');assert.equal(before.status,200);assert.equal(before.data.total,1);assert.equal(before.data.enabled,true);
 const original=path.join(directory,before.data.latest.name);await verifyBundle(original);
 assert.equal((await post('/v1/chats/backup',{accountId:account,chatId:chat,capturedAt:Date.now(),messages:[{...message('网页新消息'),id:'new'}]},token)).status,200);
 const manual=await post('/admin/api/snapshots',{create:true});assert.equal(manual.status,200);assert.ok(manual.data.total>=2);
 const saved=await post('/admin/api/messages',{accountId:account,chatId:chat});assert.equal(saved.data.total,2);
 await stop();await start();const after=await post('/admin/api/snapshots');assert.equal(after.data.total,manual.data.total);
 assert.equal(fs.existsSync(original),true);const manifest=await verifyBundle(original);assert.equal(manifest.data.tables.chat_messages.rows,1);
 const unsafe=await fetch(url+'/snapshots/'+before.data.latest.name+'/database.sqlite',{headers:{Authorization:'Bearer '+token}});assert.equal(unsafe.status,404);
 await stop();assert.match(fs.readFileSync(path.join(directory,'events/backup-events.jsonl'),'utf8'),/snapshot_service_stopped/);
});
