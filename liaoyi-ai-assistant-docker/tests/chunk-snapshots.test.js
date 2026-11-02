import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import Database from 'better-sqlite3';
import {createStore} from '../store.js';
import {backupBundle,verifyBundle,restoreBundle,exportBundle} from '../scripts/data-transfer.mjs';
const account='10001@c.us',chat='20001@c.us';
function setup(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'chunk-snapshots-')),file=path.join(dir,'source.db');const db=new Database(file);db.pragma('journal_mode=WAL');const store=createStore(db,'team');t.after(()=>{if(db.open)db.close();fs.rmSync(dir,{recursive:true,force:true});});return {dir,file,db,store};}
const msg=text=>({id:'one',direction:'incoming',text});
const allocated=dir=>fs.statSync(dir).blocks*512+fs.readdirSync(dir,{withFileTypes:true}).reduce((n,e)=>n+(e.isDirectory()?allocated(path.join(dir,e.name)):fs.statSync(path.join(dir,e.name)).blocks*512),0);
const bytes=dir=>fs.readdirSync(dir,{withFileTypes:true}).reduce((n,e)=>n+(e.isDirectory()?bytes(path.join(dir,e.name)):fs.statSync(path.join(dir,e.name)).size),0);

test('压缩分块可独立选择任意时间点恢复，不依赖前一快照；相同块只存一次',async t=>{
 const {compactBundle}=await import('../scripts/data-transfer.mjs');const {dir,file,store}=setup(t),root=path.join(dir,'snapshots');fs.mkdirSync(root);
 const bundles=[];for(let i=0;i<3;i++){
  store.backup(account,chat,'客户',[msg('历史正文'+i)],Date.now()+i);
  const bundle=path.join(root,'s'+i);await backupBundle(file,bundle,'chat');const old=fs.readFileSync(path.join(bundle,'database.sqlite'));
  const manifest=await compactBundle(bundle);assert.equal(manifest.format,'niuniu-sqlite-chunks-v2');assert.equal(fs.existsSync(path.join(bundle,'database.sqlite')),false);
  const restored=path.join(dir,'restored'+i+'.db');await restoreBundle(bundle,restored);const db=new Database(restored);assert.equal(createStore(db,'team').messages(account,chat).messages[0].text,'历史正文'+i);db.close();
  assert.equal((await verifyBundle(bundle)).sha256,manifest.sha256);bundles.push({bundle,manifest,old});
 }
 // Deleting another snapshot's index does not break this snapshot's full block map.
 fs.rmSync(bundles[1].bundle,{recursive:true});await verifyBundle(bundles[0].bundle);await verifyBundle(bundles[2].bundle);
 const before=bytes(path.join(root,'objects')),same=path.join(root,'unchanged');await backupBundle(file,same,'chat');const packed=await compactBundle(same);
 assert.equal(packed.addedBytes,0);assert.equal(bytes(path.join(root,'objects')),before);
 const output=path.join(dir,'logical.jsonl');await exportBundle(bundles[2].bundle,output);assert.match(fs.readFileSync(output,'utf8'),/历史正文0|历史正文1/);
});

test('旧版全量兼容、转换幂等、独立下载包在共享块移走后仍能恢复',async t=>{
 const {compactBundle,portableBundle}=await import('../scripts/data-transfer.mjs');const {dir,file,store}=setup(t);store.backup(account,chat,'客户',[msg('封号前正文')],Date.now());
 const bundle=path.join(dir,'legacy');await backupBundle(file,bundle,'chat');const original=await verifyBundle(bundle);assert.equal(original.format,'niuniu-sqlite-snapshot-v1');
 const packed=await compactBundle(bundle);assert.equal(packed.sha256,original.sha256);assert.deepEqual(packed.data,original.data);
 assert.equal((await compactBundle(bundle)).sha256,packed.sha256);
 const portable=path.join(dir,'portable');await portableBundle(bundle,portable);
 fs.renameSync(path.join(dir,'objects'),path.join(dir,'objects.saved'));
 await assert.rejects(verifyBundle(bundle));const standalone=await verifyBundle(portable);assert.equal(standalone.format,'niuniu-sqlite-snapshot-v1');
 const restored=path.join(dir,'restored.db');await restoreBundle(portable,restored);const db=new Database(restored);assert.equal(createStore(db,'team').messages(account,chat).messages[0].text,'封号前正文');db.close();
 await assert.rejects(restoreBundle(portable,restored),/already exists/);
});

test('损坏/缺块/路径篡改拒绝恢复；旧副本保留；损坏共享块不静默覆盖',async t=>{
 const {compactBundle}=await import('../scripts/data-transfer.mjs');const {dir,file,store}=setup(t);store.backup(account,chat,'客户',[msg('不可丢失')],Date.now());
 const original=path.join(dir,'original');await backupBundle(file,original,'chat');const independent=path.join(dir,'independent');await backupBundle(file,independent,'chat');
 const packed=await compactBundle(original);const c=packed.chunks[0],object=path.join(dir,'objects',c.sha256.slice(0,2),c.sha256+'.gz'),good=fs.readFileSync(object);
 fs.appendFileSync(object,'bad');await assert.rejects(verifyBundle(original),/mismatch/);await assert.rejects(compactBundle(independent),/mismatch/);assert.equal(fs.existsSync(path.join(independent,'database.sqlite')),true);await verifyBundle(independent);
 fs.writeFileSync(object,good);await verifyBundle(original);const manifest=path.join(original,'manifest.json');const raw=fs.readFileSync(manifest);
 fs.writeFileSync(manifest,JSON.stringify({...packed,objectStore:'../../private'}));await assert.rejects(verifyBundle(original),/Invalid/);fs.writeFileSync(manifest,raw);
 fs.renameSync(object,object+'.saved');const target=path.join(dir,'missing.db');await assert.rejects(restoreBundle(original,target));assert.equal(fs.existsSync(target),false);
});

test('12份时间点快照的真实磁盘测量与逐份恢复核对，不清理唯一历史',async t=>{
 const {compactBundle}=await import('../scripts/data-transfer.mjs');const {dir,file,store}=setup(t),root=path.join(dir,'snapshots');fs.mkdirSync(root);
 for(let offset=0;offset<1000;offset+=100){store.backup(account,chat,'客户',Array.from({length:100},(_,i)=>({id:'m'+(offset+i),direction:'incoming',text:('SAMPLE '+(offset+i)+' 患者历史聊天 contenido conversación ').repeat(10)+randomBytes(20).toString('hex')})),Date.now());}
 let fullBytes=0,fullAllocatedBytes=0;const bundles=[];
 for(let i=0;i<12;i++){
  store.backup(account,chat,'客户',[msg('时间点'+i)],Date.now()+i);
  const bundle=path.join(root,'snapshot'+i);await backupBundle(file,bundle,'chat');fullBytes+=fs.statSync(path.join(bundle,'database.sqlite')).size;fullAllocatedBytes+=fs.statSync(path.join(bundle,'database.sqlite')).blocks*512;
  await compactBundle(bundle);bundles.push(bundle);
 }
 const compressedBytes=bytes(root);assert.ok(compressedBytes<fullBytes*0.7,'storage reduction on actual fixture');
 for(const [i,bundle] of bundles.entries()){
  const target=path.join(dir,'verify'+i+'.db');await restoreBundle(bundle,target);const db=new Database(target);const row=db.prepare("SELECT value FROM chat_messages WHERE message_id='one'").get();assert.equal(JSON.parse(row.value).text,'时间点'+i);assert.equal(db.prepare('SELECT count(*) n FROM chat_messages').get().n,1001);db.close();
 }
 console.log('STORAGE_SAMPLE '+JSON.stringify({snapshots:12,messagesPerSnapshot:1001,fullBytes,compressedBytes,fullAllocatedBytes,allocatedBytes:allocated(root),allocatedSavedPercent:Number((100*(1-allocated(root)/fullAllocatedBytes)).toFixed(2)),savedPercent:Number((100*(1-compressedBytes/fullBytes)).toFixed(2)),allSnapshotsRestored:true}));
});

test('HTTP存储模式：旧版全量问题复现，新版报告压缩去重',async t=>{
 const {dir,file,store}=setup(t);store.backup(account,chat,'客户',[msg('原文')],Date.now());
 const listener=net.createServer();await new Promise(r=>listener.listen(0,'127.0.0.1',r));const port=listener.address().port;await new Promise(r=>listener.close(r));
 const token='test-only-chunk-snapshot-1234567890';const child=spawn(process.execPath,['server.js'],{cwd:path.resolve(import.meta.dirname,'..'),env:{...process.env,DB_PATH:file,CACHE_API_TOKEN:token,BACKUP_ADMIN_TOKEN:token,PORT:String(port),BACKUP_SNAPSHOT_DIR:path.join(dir,'snapshots'),RUNTIME_CONFIG_PATH:'',RUNTIME_MODEL_CONFIG_PATH:''},stdio:'ignore'});
 t.after(async()=>{if(child.exitCode===null){const ended=once(child,'exit');child.kill('SIGTERM');await ended;}});
 const url='http://127.0.0.1:'+port;let ready=false;for(let i=0;i<200;i++){try{if((await fetch(url+'/health')).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,20));}assert.equal(ready,true);
 const r=await fetch(url+'/admin/api/snapshots',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:'{}'});assert.equal(r.status,200);const result=await r.json();assert.equal(result.storageMode,'compressed-dedup');assert.equal(result.latest.format,'niuniu-sqlite-chunks-v2');assert.ok(result.latest.addedBytes<result.latest.bytes);
});
