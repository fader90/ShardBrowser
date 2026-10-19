#!/usr/bin/env node
// Offline restore targets must be new paths. No command overwrites an existing database.
import { mkdirSync, existsSync, renameSync, unlinkSync, linkSync, chmodSync, readFileSync, writeFileSync, createReadStream, createWriteStream } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const logicalTables = {
  license: ['licenses','activations','audit','service_settings','license_network_settings','network_nodes','network_node_usage'],
  chat: ['customer_records','customer_sequences','chat_messages','chat_conversations','cache_entries'],
};
const quote = value => '"'+value.replaceAll('"','""')+'"';
async function digest(file) { const hash=createHash('sha256'); for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest('hex'); }
async function connect(file,kind) {
  if(!existsSync(file))throw new Error('Source database does not exist: '+file);
  if(kind==='license') {
    const {DatabaseSync,backup}=await import('node:sqlite');const db=new DatabaseSync(file,{readOnly:true,timeout:5000});
    return {db,backup:target=>backup(db,target,{rate:256})};
  }
  const {default:Database}=await import('better-sqlite3');const db=new Database(file,{readonly:true,fileMustExist:true,timeout:5000});
  return {db,backup:target=>db.backup(target)};
}
function inspect(db,kind) {
  const integrity=db.prepare('PRAGMA integrity_check').all();
  if(integrity.length!==1 || Object.values(integrity[0])[0]!=='ok')throw new Error('SQLite integrity check failed');
  if(db.prepare('PRAGMA foreign_key_check').get())throw new Error('Foreign key integrity check failed');
  const required=kind==='license'?['licenses','activations','audit']:['customer_records','customer_sequences','chat_messages','chat_conversations'];
  const tables={};
  for(const name of logicalTables[kind]) {
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)) {
      if(required.includes(name))throw new Error('Missing required table: '+name);
      continue;
    }
    tables[name]=db.prepare(`SELECT count(*) AS rows,min(rowid) AS first_rowid,max(rowid) AS last_rowid FROM ${quote(name)}`).get();
  }
  const workspaces=kind==='chat'?db.prepare('SELECT DISTINCT workspace FROM customer_records UNION SELECT DISTINCT workspace FROM chat_messages UNION SELECT DISTINCT workspace FROM chat_conversations ORDER BY workspace').all().map(row=>row.workspace):[];
  return {tables,workspaces};
}
export async function verifyBundle(bundle) {
  const manifest=JSON.parse(readFileSync(join(bundle,'manifest.json'),'utf8'));
  if(manifest.format!=='niuniu-sqlite-snapshot-v1' || !logicalTables[manifest.kind])throw new Error('Unsupported snapshot manifest');
  const file=join(bundle,'database.sqlite');
  if(await digest(file)!==manifest.sha256)throw new Error('Snapshot SHA-256 mismatch');
  const {db}=await connect(file,manifest.kind);
  try {
    const actual=inspect(db,manifest.kind);
    if(JSON.stringify(actual)!==JSON.stringify(manifest.data))throw new Error('Snapshot table counts, row identifiers or workspaces mismatch');
  } finally { db.close(); }
  return manifest;
}
export async function backupBundle(source,bundle,kind) {
  if(!logicalTables[kind])throw new Error('kind must be license or chat');
  mkdirSync(bundle,{mode:0o700}); // Intentionally refuse an existing directory.
  const {db,backup}=await connect(source,kind);
  const temp=join(bundle,'database.partial.sqlite'),target=join(bundle,'database.sqlite');
  try { await backup(temp); } finally { db.close(); }
  const snapshot=await connect(temp,kind);let data;
  try {data=inspect(snapshot.db,kind);}finally{snapshot.db.close();}
  chmodSync(temp,0o600);renameSync(temp,target);
  const manifest={format:'niuniu-sqlite-snapshot-v1',kind,created_at:new Date().toISOString(),sha256:await digest(target),data};
  writeFileSync(join(bundle,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{mode:0o600,flag:'wx'});
  await verifyBundle(bundle);
  return manifest;
}
export async function restoreBundle(bundle,target) {
  const manifest=await verifyBundle(bundle);
  for(const suffix of ['','-wal','-shm'])if(existsSync(target+suffix))throw new Error('Restore target already exists; use a new database path: '+target+suffix);
  mkdirSync(dirname(target),{recursive:true,mode:0o700});
  const temp=target+'.restoring-'+process.pid;
  if(existsSync(temp))throw new Error('Temporary restore path already exists');
  const {db,backup}=await connect(join(bundle,'database.sqlite'),manifest.kind);
  try {await backup(temp);}finally{db.close();}
  const restored=await connect(temp,manifest.kind);
  try {
    if(JSON.stringify(inspect(restored.db,manifest.kind))!==JSON.stringify(manifest.data))throw new Error('Restored database verification failed');
  } finally {restored.db.close();}
  chmodSync(temp,0o600);
  // Hard-link publication fails if another process created the target meanwhile.
  linkSync(temp,target);unlinkSync(temp);
  return manifest;
}
export async function exportBundle(bundle,target) {
  const manifest=await verifyBundle(bundle); const {db}=await connect(join(bundle,'database.sqlite'),manifest.kind);
  const output=createWriteStream(target,{flags:'wx',mode:0o600});
  let streamError; output.on('error',error=>{streamError=error;});
  const write=async value=>{if(streamError)throw streamError;if(!output.write(JSON.stringify(value,(_,v)=>typeof v==='bigint'?{integer:String(v)}:v instanceof Uint8Array?{base64:Buffer.from(v).toString('base64')}:v)+'\n'))await once(output,'drain');};
  try {
    await write({format:'niuniu-logical-jsonl-v1',kind:manifest.kind,data:manifest.data});
    for(const table of Object.keys(manifest.data.tables)) {
      await write({table,schema:db.prepare('SELECT sql FROM sqlite_master WHERE name=?').get(table).sql});
      for(const row of db.prepare(`SELECT rowid AS _sqlite_rowid_,* FROM ${quote(table)} ORDER BY rowid`).iterate())await write({table,row});
    }
    output.end();await once(output,'finish');
  } finally {db.close();output.destroy();}
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const [action,...args]=process.argv.slice(2);
  try {
    if(action==='backup' && args.length===3)console.log(JSON.stringify(await backupBundle(resolve(args[1]),resolve(args[2]),args[0])));
    else if(action==='verify' && args.length===1)console.log(JSON.stringify(await verifyBundle(resolve(args[0]))));
    else if(action==='restore' && args.length===2)console.log(JSON.stringify(await restoreBundle(resolve(args[0]),resolve(args[1]))));
    else if(action==='export' && args.length===2){await exportBundle(resolve(args[0]),resolve(args[1]));console.log('Logical export verified and written');}
    else throw new Error('Usage: node scripts/data-transfer.mjs backup <license|chat> <source.db> <new-bundle-dir> | verify <bundle-dir> | restore <bundle-dir> <new-target.db> | export <bundle-dir> <new-output.jsonl>');
  } catch(error){console.error(error.message);process.exitCode=1;}
}
