// Lossless business-data retention: age alone never authorizes deleting a snapshot.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import Database from 'better-sqlite3';
import {withSnapshotLock} from './scripts/snapshot-lock.mjs';
import {withVerifiedBundle,compactBundle} from './scripts/data-transfer.mjs';
import {CHUNK_FORMAT,validateChunks,syncFile} from './scripts/snapshot-chunks.mjs';
const HOUR=3600000;
const SNAPSHOT=/^snapshot-\d{4}-.*-[a-f0-9-]{36}$/;
const error=code=>Object.assign(new Error(code),{code});
export function retentionSettings(env={}){
 const enabled=String(env.BACKUP_SNAPSHOT_CLEANUP_ENABLED ?? 'true').trim().toLowerCase();
 if(!['true','false','1','0'].includes(enabled))throw Error('BACKUP_SNAPSHOT_CLEANUP_ENABLED 必须为 true 或 false');
 const integer=(name,fallback,max)=>{const value=Number(env[name] ?? fallback);if(!Number.isInteger(value)||value<1||value>max)throw Error(name+' 必须为1至'+max+'的整数');return value;};
 return {enabled:['true','1'].includes(enabled),intervalMs:integer('BACKUP_SNAPSHOT_CLEANUP_INTERVAL_HOURS',6,8760)*HOUR,keepHours:integer('BACKUP_SNAPSHOT_KEEP_HOURS',24,8760),keepDays:integer('BACKUP_SNAPSHOT_KEEP_DAYS',30,36500),objectGraceHours:24};
}
function regular(file){if(!fs.lstatSync(file).isFile())throw error('SNAPSHOT_UNEXPECTED_FILE');}
function directory(file){if(!fs.lstatSync(file).isDirectory())throw error('SNAPSHOT_UNEXPECTED_DIRECTORY');}
function inventory(root){
 directory(root);const bundles=[];
 for(const entry of fs.readdirSync(root,{withFileTypes:true})){
  const file=path.join(root,entry.name);
  if(entry.isSymbolicLink())throw error('SNAPSHOT_SYMLINK_PRESENT');
  if(!entry.isDirectory())continue;
  if(['events','objects'].includes(entry.name))continue;
  // An interrupted backup may hold the only full copy of some data. Do not guess.
  if(entry.name.startsWith('.') || !fs.existsSync(path.join(file,'manifest.json')))throw error('SNAPSHOT_PARTIAL_PRESENT');
  regular(path.join(file,'manifest.json'));
  const raw=fs.readFileSync(path.join(file,'manifest.json'),'utf8'),manifest=JSON.parse(raw);
  const created=Date.parse(manifest.created_at);if(!Number.isFinite(created))throw error('SNAPSHOT_INVALID_DATE');
  if(manifest.format===CHUNK_FORMAT)validateChunks(manifest);
  else if(manifest.format==='niuniu-sqlite-snapshot-v1')regular(path.join(file,'database.sqlite'));
  else throw error('SNAPSHOT_UNKNOWN_FORMAT');
  const children=fs.readdirSync(file);
  for(const name of children){regular(path.join(file,name));if(['database.sqlite-wal','database.partial.sqlite-wal'].includes(name)&&fs.statSync(path.join(file,name)).size>0)throw error('SNAPSHOT_UNEXPECTED_WAL');}
  const managed=SNAPSHOT.test(entry.name)&&manifest.kind==='chat'&&children.every(name=>['manifest.json','database.sqlite','database.sqlite-wal','database.sqlite-shm','database.partial.sqlite-wal','database.partial.sqlite-shm'].includes(name));
  bundles.push({name:entry.name,file,manifest,raw,created,managed});
 }
 return bundles.sort((a,b)=>b.created-a.created||b.name.localeCompare(a.name));
}
function objects(root){
 const store=path.join(root,'objects'),found=[];if(!fs.existsSync(store))return found;directory(store);
 for(const prefix of fs.readdirSync(store,{withFileTypes:true})){
  if(prefix.isSymbolicLink())throw error('SNAPSHOT_SYMLINK_PRESENT');
  if(!prefix.isDirectory()||!/^[a-f0-9]{2}$/.test(prefix.name))continue;
  const dir=path.join(store,prefix.name);
  for(const item of fs.readdirSync(dir,{withFileTypes:true})){
   if(item.isSymbolicLink())throw error('SNAPSHOT_SYMLINK_PRESENT');
   if(!item.isFile()||!new RegExp('^'+prefix.name+'[a-f0-9]{62}\\.gz$').test(item.name))continue;
   const file=path.join(dir,item.name),stat=fs.lstatSync(file);found.push({file,hash:item.name.slice(0,-3),bytes:stat.size,mtimeMs:stat.mtimeMs});
  }
 }
 return found;
}
const quote=value=>'"'+value.replaceAll('"','""')+'"';
// Integer and blob encodings are distinct from user text; no lossy Number conversion.
const encode=value=>typeof value==='bigint'?['integer',String(value)]:Buffer.isBuffer(value)?['blob',value.toString('base64')]:[typeof value,value];
function* fingerprints(db){
 const derived=name=>name==='cache_entries'||name==='chat_message_search_v1';
 const schemas=db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type,name").all();
 const types=new Map(db.pragma('table_list').map(row=>[row.name,row.type]));
 for(const schema of schemas){
  if(derived(schema.name)||derived(schema.tbl_name)||types.get(schema.tbl_name)==='shadow')continue;
  if(schema.name.startsWith('sqlite_')&&schema.name!=='sqlite_sequence')continue;
  // Unknown virtual-table engines cannot be compared safely using SELECT *.
  if(types.get(schema.name)==='virtual')throw error('SNAPSHOT_UNKNOWN_VIRTUAL_TABLE');
  yield createHash('sha256').update(JSON.stringify(['schema',schema])).digest();
  if(schema.type!=='table')continue;
  const withoutRowid=/\bWITHOUT\s+ROWID\b/i.test(schema.sql);
  // Re-capturing the same loaded messages updates these heartbeat timestamps.
  // Message time/sender/body/translations, row identity and all unknown fields stay exact.
  const heartbeat=schema.name==='chat_messages'?new Set(['captured_at','updated_at']):schema.name==='chat_conversations'?new Set(['updated_at']):new Set();
  const columns=db.pragma(`table_xinfo(${quote(schema.name)})`).filter(column=>column.hidden!==1&&!heartbeat.has(column.name)).map(column=>quote(column.name));
  const query=db.prepare(`SELECT ${withoutRowid?'':'rowid,'}${columns.join(',')} FROM ${quote(schema.name)}`).raw(true).safeIntegers(true);
  for(const row of query.iterate())yield createHash('sha256').update(JSON.stringify([schema.name,row.map(encode)])).digest();
 }
}
function anchors(bundles,settings,now){
 const keep=new Set(),daily=new Set(),monthly=new Set();
 for(const [i,bundle] of bundles.entries()){
  const date=new Date(bundle.created).toISOString(),age=now-bundle.created;
  if(i===0||!bundle.managed||age<=settings.keepHours*HOUR)keep.add(bundle.name);
  else if(age<=settings.keepDays*24*HOUR){const key=date.slice(0,10);if(!daily.has(key)){daily.add(key);keep.add(bundle.name);}}
  else {const key=date.slice(0,7);if(!monthly.has(key)){monthly.add(key);keep.add(bundle.name);}}
  // A recent point also satisfies that day's/month's checkpoint.
  daily.add(date.slice(0,10));monthly.add(date.slice(0,7));
 }
 return keep;
}
export async function cleanupSnapshots(root,settings=retentionSettings(),options={}){
 if(!settings.enabled)return {checked:0,removedSnapshots:0,removedObjects:0,reclaimedBytes:0,retainedUnique:0,disabled:true};
 return withSnapshotLock(root,()=>maintainSnapshots(root,settings,options));
}
async function maintainSnapshots(root,settings,{now=Date.now()}={}){
 const result={checked:0,removedSnapshots:0,removedObjects:0,reclaimedBytes:0,retainedUnique:0};
 if(!settings.enabled)return {...result,disabled:true};
 // Preflight rejects incomplete/unknown bundles before any destructive operation.
 const bundles=inventory(root);objects(root);if(!bundles.length)return result;
 const keep=anchors(bundles,settings,now),remove=[];
 const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'niuniu-snapshot-retention-'));
 let index;
 try{
  // Disk-backed membership avoids loading millions of message bodies into RAM.
  index=new Database(path.join(temporary,'coverage.db'));index.pragma('journal_mode=OFF');index.pragma('cache_size=-8192');
  index.exec('CREATE TABLE covered (hash BLOB PRIMARY KEY) WITHOUT ROWID; CREATE TABLE candidate (hash BLOB PRIMARY KEY) WITHOUT ROWID');
  const insert=index.prepare('INSERT OR IGNORE INTO candidate VALUES (?)');
  for(const bundle of bundles){
   // Whole SHA, every compressed block, SQLite integrity and declared table counts.
   await withVerifiedBundle(bundle.file,(manifest,db)=>{
    index.exec('DELETE FROM candidate');index.transaction(()=>{for(const hash of fingerprints(db))insert.run(hash);})();
   });
   result.checked++;
   const unique=Boolean(index.prepare('SELECT 1 FROM candidate c WHERE NOT EXISTS (SELECT 1 FROM covered k WHERE k.hash=c.hash) LIMIT 1').get());
   if(keep.has(bundle.name)||unique){
    if(unique&&!keep.has(bundle.name))result.retainedUnique++;
    keep.add(bundle.name);index.exec('INSERT OR IGNORE INTO covered SELECT hash FROM candidate');
   }else remove.push(bundle);
  }
  // Migrate full legacy backups only after ALL existing snapshots passed verification.
  // Only this format conversion removes a full database; the reconstructed SHA is identical.
  for(const bundle of bundles){
   if(keep.has(bundle.name)&&bundle.managed&&bundle.manifest.format==='niuniu-sqlite-snapshot-v1'){
    bundle.manifest=await compactBundle(bundle.file);bundle.raw=fs.readFileSync(path.join(bundle.file,'manifest.json'),'utf8');
   }
  }
  // Detect new/changed manifests from an external writer; do not act on a stale graph.
  const current=inventory(root);
  if(current.length!==bundles.length||current.some((b,i)=>b.name!==bundles[i].name||b.raw!==bundles[i].raw))throw error('SNAPSHOT_DIRECTORY_CHANGED');
  const allObjects=objects(root),referenced=new Set();
  for(const bundle of bundles)if(keep.has(bundle.name)&&bundle.manifest.format===CHUNK_FORMAT)for(const chunk of bundle.manifest.chunks)referenced.add(chunk.sha256);
  for(const bundle of remove){
   const bytes=fs.readdirSync(bundle.file).reduce((sum,name)=>{const file=path.join(bundle.file,name);regular(file);return sum+fs.statSync(file).size;},0);
   fs.rmSync(bundle.file,{recursive:true});syncFile(root);result.removedSnapshots++;result.reclaimedBytes+=bytes;
  }
  // Re-read every remaining manifest. A damaged/unknown graph stops GC, never guesses.
  const remaining=inventory(root);
  if(remaining.some(b=>!keep.has(b.name)||b.raw!==bundles.find(original=>original.name===b.name)?.raw)||remaining.length!==keep.size)throw error('SNAPSHOT_DIRECTORY_CHANGED');
  for(const object of allObjects){
   // Grace protects blocks from recent/interrupted writes, even when unreferenced.
   if(referenced.has(object.hash)||object.mtimeMs>now-settings.objectGraceHours*HOUR)continue;
   regular(object.file);fs.unlinkSync(object.file);syncFile(path.dirname(object.file));result.removedObjects++;result.reclaimedBytes+=object.bytes;
  }
  return result;
 }finally{if(index)index.close();fs.rmSync(temporary,{recursive:true,force:true});}
}
