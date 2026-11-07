import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import Database from 'better-sqlite3';
import {createStore} from '../store.js';
import {backupBundle,compactBundle,restoreBundle,verifyBundle} from '../scripts/data-transfer.mjs';
import {SnapshotService,snapshotSettings} from '../snapshots.js';
const HOUR=3600000,now=Date.UTC(2026,10,7,12),account='10001@c.us',chat='20001@c.us';
function setup(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'retention-')),file=path.join(dir,'source.db'),directory=path.join(dir,'snapshots');fs.mkdirSync(directory);
 const db=new Database(file);db.pragma('journal_mode=WAL');const store=createStore(db,'team');
 db.exec('CREATE TABLE cache_entries (key TEXT PRIMARY KEY,value TEXT)');
 t.after(()=>{if(db.open)db.close();fs.rmSync(dir,{recursive:true,force:true});});
 return {dir,file,directory,db,store};
}
async function snapshot(f,hours,{legacy=false}={}){
 const date=new Date(now-hours*HOUR),name='snapshot-'+date.toISOString().replace(/[:.]/g,'-')+'-'+randomUUID(),bundle=path.join(f.directory,name);
 await backupBundle(f.file,bundle,'chat');if(!legacy)await compactBundle(bundle);
 const file=path.join(bundle,'manifest.json'),manifest=JSON.parse(fs.readFileSync(file));manifest.created_at=date.toISOString();fs.writeFileSync(file,JSON.stringify(manifest));return bundle;
}
const options={enabled:true,intervalMs:6*HOUR,keepHours:24,keepDays:30,objectGraceHours:24};
async function cleanup(f,extra={}){const {cleanupSnapshots}=await import('../snapshot-retention.js');return cleanupSnapshots(f.directory,{...options,...extra},{now});}
const files=dir=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(path.join(dir,e.name)):[path.join(dir,e.name)]);
const hashes=dir=>Object.fromEntries(files(dir).map(file=>[path.relative(dir,file),createHash('sha256').update(fs.readFileSync(file)).digest('hex')]));

test('默认开启定时清理，拒绝危险/无效保留参数',()=>{
 const settings=snapshotSettings({});assert.equal(settings.cleanup.enabled,true);assert.equal(settings.cleanup.intervalMs,6*HOUR);assert.equal(settings.cleanup.keepHours,24);assert.equal(settings.cleanup.keepDays,30);
 assert.equal(snapshotSettings({BACKUP_SNAPSHOT_CLEANUP_ENABLED:'false'}).cleanup.enabled,false);
 for(const env of [{BACKUP_SNAPSHOT_CLEANUP_ENABLED:'yes'},{BACKUP_SNAPSHOT_CLEANUP_INTERVAL_HOURS:'0'},{BACKUP_SNAPSHOT_KEEP_HOURS:'0'},{BACKUP_SNAPSHOT_KEEP_DAYS:'-1'},{BACKUP_SNAPSHOT_KEEP_DAYS:'1.2'}])assert.throws(()=>snapshotSettings(env));
});

test('相同数据库不再产生重复快照，手动/首次上传/重启均复用验证过的恢复点',async t=>{
 const f=setup(t),events=[],settings={enabled:true,directory:f.directory,intervalMs:60000,cleanup:{...options,enabled:false}};
 const service=new SnapshotService(f.file,settings,(event,details)=>events.push({event,...details}));t.after(()=>service.close());
 const first=await service.start(),second=await service.run();assert.equal(first.total,1);assert.equal(second.total,1);assert.equal(first.latest.name,second.latest.name);
 assert.ok(events.some(e=>e.event==='snapshot_skipped'&&e.reason==='manual'));
 await service.close();const reopened=new SnapshotService(f.file,settings);t.after(()=>reopened.close());assert.equal((await reopened.start()).total,1);
});

test('清理重复/被覆盖恢复点和无人引用块，逐份恢复保留点；缓存变化不锁死旧快照',async t=>{
 const f=setup(t);f.store.backup(account,chat,'客户',[{id:'one',direction:'incoming',text:'必须保留的封号前正文'}],Date.now());
 f.db.prepare('INSERT INTO cache_entries VALUES (?,?)').run('cache','旧缓存'.repeat(10000));
 const old=await snapshot(f,51,{legacy:true});
 f.db.prepare('UPDATE cache_entries SET value=?').run('新缓存'.repeat(10000));
 const daily=await snapshot(f,49),latest=await snapshot(f,1);
 const manifest=await verifyBundle(daily),used=manifest.chunks[0],shared=path.join(f.directory,'objects',used.sha256.slice(0,2),used.sha256+'.gz');
 const orphanHash='a'.repeat(64),orphan=path.join(f.directory,'objects','aa',orphanHash+'.gz');fs.mkdirSync(path.dirname(orphan),{recursive:true});fs.writeFileSync(orphan,'unreferenced');fs.utimesSync(orphan,new Date(now-48*HOUR),new Date(now-48*HOUR));
 const freshHash='b'.repeat(64),fresh=path.join(f.directory,'objects','bb',freshHash+'.gz');fs.mkdirSync(path.dirname(fresh),{recursive:true});fs.writeFileSync(fresh,'young');fs.utimesSync(fresh,new Date(now),new Date(now));
 const result=await cleanup(f);assert.equal(result.removedSnapshots,1);assert.ok(result.removedObjects>=1);assert.ok(result.reclaimedBytes>0);
 assert.equal(fs.existsSync(old),false);assert.equal(fs.existsSync(daily),true);assert.equal(fs.existsSync(shared),true);assert.equal(fs.existsSync(orphan),false);assert.equal(fs.existsSync(fresh),true);
 for(const [i,bundle] of [daily,latest].entries()){
  const target=path.join(f.dir,'restored-'+i+'.db');await restoreBundle(bundle,target);const db=new Database(target);assert.equal(JSON.parse(db.prepare('SELECT value FROM chat_messages').get().value).text,'必须保留的封号前正文');assert.equal(db.pragma('integrity_check',{simple:true}),'ok');db.close();
 }
 assert.equal((await cleanup(f)).removedSnapshots,0);
 console.log('CLEANUP_RESULT '+JSON.stringify(result));
});

test('删库/封号后新快照为空仍保护旧消息、旧客户、私人备注和未知业务表；保留跨工作空间数据',async t=>{
 const f=setup(t);f.store.backup(account,chat,'客户',[{id:'one',direction:'incoming',text:'唯一旧消息'}],Date.now());
 f.store.push(account,[{key:'contact:'+chat,baseRevision:0,value:{note:'旧客户备注'}}]);
 f.db.prepare('INSERT INTO admin_private_records VALUES (?,?,?,?,?,?)').run('team',account,chat,'{"note":"仅管理可见"}',1,1);
 f.db.exec('CREATE TABLE future_business (id INTEGER PRIMARY KEY,value BLOB)');f.db.prepare('INSERT INTO future_business VALUES (?,?)').run(1,Buffer.from('未来业务数据'));
 const legacy=await snapshot(f,51,{legacy:true});
 for(const table of ['chat_messages','customer_records','admin_private_records','future_business'])f.db.exec('DELETE FROM '+table);
 await snapshot(f,49);await snapshot(f,1);
 const result=await cleanup(f);assert.equal(result.removedSnapshots,0);assert.ok(result.retainedUnique>=1);assert.equal(fs.existsSync(legacy),true);assert.equal((await verifyBundle(legacy)).format,'niuniu-sqlite-chunks-v2');
 const target=path.join(f.dir,'recovered.db');await restoreBundle(legacy,target);const db=new Database(target);
 assert.equal(JSON.parse(db.prepare('SELECT value FROM chat_messages').get().value).text,'唯一旧消息');assert.equal(JSON.parse(db.prepare('SELECT value FROM customer_records').get().value).note,'旧客户备注');assert.match(db.prepare('SELECT value FROM admin_private_records').get().value,/仅管理/);assert.equal(db.prepare('SELECT value FROM future_business').get().value.toString(),'未来业务数据');db.close();
});

test('损坏清单/缺块/临时目录/符号链接均中止清理，已有文件逐字节保持',async t=>{
 const {cleanupSnapshots}=await import('../snapshot-retention.js');
 assert.equal(typeof cleanupSnapshots,'function');
 for(const fault of ['manifest','chunk','partial','symlink']){
  const f=setup(t),old=await snapshot(f,51),daily=await snapshot(f,49);await snapshot(f,1);
  if(fault==='manifest')fs.writeFileSync(path.join(old,'manifest.json'),'{broken');
  if(fault==='chunk'){const m=await verifyBundle(old);fs.unlinkSync(path.join(f.directory,'objects',m.chunks[0].sha256.slice(0,2),m.chunks[0].sha256+'.gz'));}
  if(fault==='partial')fs.mkdirSync(path.join(f.directory,'.snapshot-interrupted.partial'));
  if(fault==='symlink')fs.symlinkSync(f.dir,path.join(f.directory,'external-link'));
  const before=fault==='symlink'?null:hashes(f.directory);await assert.rejects(cleanup(f));
  if(before)assert.deepEqual(hashes(f.directory),before);assert.equal(fs.existsSync(old),true);assert.equal(fs.existsSync(daily),true);
 }
});

test('保留最新、近24小时全部、近30天每日点、长期每月点；旧缓存冗余点可清理',async t=>{
 const f=setup(t);const bundles=[];
 for(const hours of [24*70+5,24*70+1,24*40,51,49,12,1])bundles.push(await snapshot(f,hours));
 const result=await cleanup(f);assert.equal(result.removedSnapshots,2);
 for(const i of [0,3])assert.equal(fs.existsSync(bundles[i]),false);
 for(const i of [1,2,4,5,6]){assert.equal(fs.existsSync(bundles[i]),true);await verifyBundle(bundles[i]);}
});

test('定时维护独立于快照周期运行，关闭服务后停止调度',async t=>{
 const f=setup(t),events=[],service=new SnapshotService(f.file,{enabled:true,directory:f.directory,intervalMs:60000,cleanup:{...options,intervalMs:100}},(event,details)=>events.push({event,...details}));t.after(()=>service.close());
 await service.start();await new Promise(r=>setTimeout(r,350));await service.close();const count=events.filter(e=>e.event==='snapshot_cleanup_completed').length;assert.ok(count>=2);await new Promise(r=>setTimeout(r,150));assert.equal(events.filter(e=>e.event==='snapshot_cleanup_completed').length,count);
});

test('重复采集的心跳时间不制造永久历史，真实消息时间/正文/翻译变更仍受保护',async t=>{
 const f=setup(t),input={id:'same',direction:'outgoing',text:'封号前正文',time:'2026-10-01 12:00',translationText:'Texto guardado'};
 f.store.backup(account,chat,'客户',[input],Date.now()-1000);const redundant=await snapshot(f,53);
 // Re-upload only changes capture/heartbeat times, not any user-visible message field.
 f.db.exec('UPDATE chat_messages SET captured_at=captured_at+1,updated_at=updated_at+1; UPDATE chat_conversations SET updated_at=updated_at+1');
 const unique=await snapshot(f,51);
 f.store.backup(account,chat,'客户',[{...input,time:'2026-10-02 12:00',translationText:'Nueva traducción'}],Date.now());
 await snapshot(f,49);await snapshot(f,1);
 const result=await cleanup(f);assert.equal(fs.existsSync(redundant),false);assert.equal(fs.existsSync(unique),true);assert.ok(result.retainedUnique>=1);
 const target=path.join(f.dir,'old-time.db');await restoreBundle(unique,target);const old=new Database(target);const value=JSON.parse(old.prepare('SELECT value FROM chat_messages').get().value);assert.equal(value.time,input.time);assert.equal(value.translationText,input.translationText);old.close();
});

test('业务记录比对跨工作空间，消息旧版本和未来同名前缀业务表均不丢失',async t=>{
 const f=setup(t);const other=createStore(f.db,'another-team');other.backup(account,chat,'其他工作空间',[{id:'private',direction:'incoming',text:'另一工作空间消息'}],Date.now());
 f.store.backup(account,chat,'客户',[{id:'old',direction:'incoming',text:'修改前'}],Date.now()-2000);
 f.store.backup(account,chat,'客户',[{id:'old',direction:'incoming',text:'修改后'}],Date.now()-1000);
 f.db.exec('CREATE TABLE chat_message_search_v1_business (id INTEGER PRIMARY KEY,value TEXT)');f.db.prepare('INSERT INTO chat_message_search_v1_business VALUES (?,?)').run(1,'未知新业务');
 const old=await snapshot(f,51);f.db.exec('DELETE FROM chat_messages; DELETE FROM chat_message_versions; DELETE FROM chat_message_search_v1_business');await snapshot(f,49);await snapshot(f,1);
 await cleanup(f);assert.equal(fs.existsSync(old),true);const target=path.join(f.dir,'all-workspaces.db');await restoreBundle(old,target);const db=new Database(target);
 assert.equal(db.prepare("SELECT count(*) n FROM chat_messages WHERE workspace='another-team'").get().n,1);assert.equal(JSON.parse(db.prepare('SELECT value FROM chat_message_versions').get().value).text,'修改前');assert.equal(db.prepare('SELECT value FROM chat_message_search_v1_business').get().value,'未知新业务');db.close();
});

test('备份/恢复持有同一进程间锁；崩溃自动释放，等待期间事件循环可响应',async t=>{
 const f=setup(t),{withSnapshotLock}=await import('../scripts/snapshot-lock.mjs');
 const {spawn}=await import('node:child_process');const {once}=await import('node:events');
 const moduleUrl=new URL('../scripts/snapshot-lock.mjs',import.meta.url).href;
 const child=spawn(process.execPath,['--input-type=module','-e',`import {withSnapshotLock} from ${JSON.stringify(moduleUrl)};await withSnapshotLock(process.argv[1],async()=>{console.log('LOCKED');await new Promise(()=>setInterval(()=>{},1000));});`,f.directory],{stdio:['ignore','pipe','pipe']});
 t.after(()=>{if(child.exitCode===null)child.kill('SIGKILL');});await once(child.stdout,'data');
 let entered=false,ticked=false;const pending=withSnapshotLock(f.directory,async()=>{entered=true;});await new Promise(r=>setTimeout(()=>{ticked=true;r();},50));assert.equal(entered,false);assert.equal(ticked,true);
 const exit=once(child,'exit');child.kill('SIGKILL');await exit;await pending;assert.equal(entered,true);
 await withSnapshotLock(f.directory,()=>withSnapshotLock(f.directory,()=>assert.ok(true)));
});
