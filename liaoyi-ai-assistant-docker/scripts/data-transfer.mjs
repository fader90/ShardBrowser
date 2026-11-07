#!/usr/bin/env node
// Offline restore targets must be new paths. No command overwrites an existing database.
import { mkdirSync, existsSync, renameSync, unlinkSync, linkSync, chmodSync, readFileSync, writeFileSync, createReadStream, createWriteStream, mkdtempSync, rmSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import {withSnapshotLock} from './snapshot-lock.mjs';
import { CHUNK_FORMAT, chunkDatabase, materializeChunks, syncFile } from './snapshot-chunks.mjs';

const logicalTables = {
  license: ['licenses','activations','audit'],
  chat: ['customer_records','customer_sequences','chat_messages','chat_conversations','cache_entries','chat_message_versions','admin_private_records'],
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
async function useVerifiedBundle(bundle,callback) {
  const manifest=JSON.parse(readFileSync(join(bundle,'manifest.json'),'utf8'));
  if(!['niuniu-sqlite-snapshot-v1',CHUNK_FORMAT].includes(manifest.format) || !logicalTables[manifest.kind])throw new Error('Unsupported snapshot manifest');
  let temporary,file=join(bundle,'database.sqlite');
  try {
    if(manifest.format===CHUNK_FORMAT){temporary=mkdtempSync(join(tmpdir(),'niuniu-snapshot-read-'));file=join(temporary,'database.sqlite');await materializeChunks(bundle,manifest,file);}
    else if(await digest(file)!==manifest.sha256)throw new Error('Snapshot SHA-256 mismatch');
    const {db,backup}=await connect(file,manifest.kind);
    try {
      if(!matchesSnapshot(inspect(db,manifest.kind),manifest.data))throw new Error('Snapshot table counts, row identifiers or workspaces mismatch');
      return await callback(manifest,db,backup);
    }finally{db.close();}
  }finally{if(temporary)rmSync(temporary,{recursive:true,force:true});}
}
export async function withVerifiedBundle(bundle,callback) {return withSnapshotLock(dirname(resolve(bundle)),()=>useVerifiedBundle(bundle,callback));}
export async function verifyBundle(bundle) {return withVerifiedBundle(bundle,manifest=>manifest);}
function matchesSnapshot(actual,expected) {
  // Older manifests did not list optional history/private tables, though their
  // SQLite snapshot may contain them. Verify every declared table unchanged.
  const tables={};for(const name of Object.keys(expected.tables))tables[name]=actual.tables[name];
  return JSON.stringify({...actual,tables})===JSON.stringify(expected);
}
export async function backupBundle(source,bundle,kind,options={}) {return withSnapshotLock(dirname(resolve(bundle)),()=>createBundle(source,bundle,kind,options));}
async function createBundle(source,bundle,kind,{onCreate}={}) {
  if(!logicalTables[kind])throw new Error('kind must be license or chat');
  mkdirSync(bundle,{mode:0o700}); // Intentionally refuse an existing directory.
  onCreate?.();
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
export async function compactBundle(bundle) {return withSnapshotLock(dirname(resolve(bundle)),()=>packBundle(bundle));}
async function packBundle(bundle) {
  const manifest=await verifyBundle(bundle);
  if(manifest.format===CHUNK_FORMAT){
    const redundant=join(bundle,'database.sqlite');
    if(existsSync(redundant) && await digest(redundant)===manifest.sha256){unlinkSync(redundant);syncFile(bundle);}
    return manifest;
  }
  const packed={...manifest,...await chunkDatabase(bundle,join(bundle,'database.sqlite')),format:CHUNK_FORMAT};
  if(packed.sha256!==manifest.sha256)throw new Error('Source changed while packing snapshot');
  // Verify the complete reconstruction before changing an existing snapshot.
  const check=join(dirname(resolve(bundle)),'.snapshot-check-'+randomUUID());mkdirSync(check,{mode:0o700});
  try{writeFileSync(join(check,'manifest.json'),JSON.stringify(packed),{flag:'wx',mode:0o600});await verifyBundle(check);}
  finally{rmSync(check,{recursive:true,force:true});}
  const temp=join(bundle,'.manifest-'+randomUUID()+'.partial');
  writeFileSync(temp,JSON.stringify(packed,null,2)+'\n',{flag:'wx',mode:0o600});syncFile(temp);
  renameSync(temp,join(bundle,'manifest.json'));syncFile(bundle);
  // Only remove the byte-identical redundant full copy, after durable publication.
  // A crash before this point leaves either the old full bundle or both copies.
  unlinkSync(join(bundle,'database.sqlite'));syncFile(bundle);
  return packed;
}
export async function portableBundle(bundle,target) {
  mkdirSync(target,{mode:0o700});
  const source=await restoreBundle(bundle,join(target,'database.sqlite'));
  const manifest={format:'niuniu-sqlite-snapshot-v1',kind:source.kind,created_at:source.created_at,sha256:await digest(join(target,'database.sqlite')),data:source.data};
  writeFileSync(join(target,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o600});
  await verifyBundle(target);return manifest;
}
export async function restoreBundle(bundle,target) {
  for(const suffix of ['','-wal','-shm'])if(existsSync(target+suffix))throw new Error('Restore target already exists; use a new database path: '+target+suffix);
  mkdirSync(dirname(target),{recursive:true,mode:0o700});
  const temp=target+'.restoring-'+process.pid;
  if(existsSync(temp))throw new Error('Temporary restore path already exists');
  return withVerifiedBundle(bundle,async(manifest,db,backup)=>{
    await backup(temp);
    const restored=await connect(temp,manifest.kind);
    try {if(!matchesSnapshot(inspect(restored.db,manifest.kind),manifest.data))throw new Error('Restored database verification failed');}
    finally {restored.db.close();}
    chmodSync(temp,0o600);linkSync(temp,target);unlinkSync(temp);return manifest;
  });
}
export async function exportBundle(bundle,target) {
  return withVerifiedBundle(bundle,async(manifest,db)=>{
  const output=createWriteStream(target,{flags:'wx',mode:0o600});
  let streamError; output.on('error',error=>{streamError=error;});
  const write=async value=>{if(streamError)throw streamError;if(!output.write(JSON.stringify(value,(_,v)=>typeof v==='bigint'?{integer:String(v)}:v instanceof Uint8Array?{base64:Buffer.from(v).toString('base64')}:v)+'\n'))await once(output,'drain');};
  try {
    const data=inspect(db,manifest.kind);
    await write({format:'niuniu-logical-jsonl-v1',kind:manifest.kind,data});
    for(const table of Object.keys(data.tables)) {
      await write({table,schema:db.prepare('SELECT sql FROM sqlite_master WHERE name=?').get(table).sql});
      for(const row of db.prepare(`SELECT rowid AS _sqlite_rowid_,* FROM ${quote(table)} ORDER BY rowid`).iterate())await write({table,row});
    }
    output.end();await once(output,'finish');
  } finally {output.destroy();}
  });
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const [action,...args]=process.argv.slice(2);
  try {
    if(action==='backup' && args.length===3)console.log(JSON.stringify(await backupBundle(resolve(args[1]),resolve(args[2]),args[0])));
    else if(action==='compact' && args.length===1)console.log(JSON.stringify(await compactBundle(resolve(args[0]))));
    else if(action==='portable' && args.length===2)console.log(JSON.stringify(await portableBundle(resolve(args[0]),resolve(args[1]))));
    else if(action==='verify' && args.length===1)console.log(JSON.stringify(await verifyBundle(resolve(args[0]))));
    else if(action==='restore' && args.length===2)console.log(JSON.stringify(await restoreBundle(resolve(args[0]),resolve(args[1]))));
    else if(action==='export' && args.length===2){await exportBundle(resolve(args[0]),resolve(args[1]));console.log('Logical export verified and written');}
    else throw new Error('Usage: node scripts/data-transfer.mjs backup <license|chat> <source.db> <new-bundle-dir> | compact <bundle-dir> | portable <bundle-dir> <new-full-bundle-dir> | verify <bundle-dir> | restore <bundle-dir> <new-target.db> | export <bundle-dir> <new-output.jsonl>');
  } catch(error){console.error(error.message);process.exitCode=1;}
}
