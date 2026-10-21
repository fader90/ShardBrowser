import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { LicenseStore } from '../store.mjs';
import { AdminData, migrateAdminData } from '../admin-data.mjs';
import { createLicenseServer } from '../server.mjs';
import { backupBundle, verifyBundle, restoreBundle, exportBundle } from '../scripts/data-transfer.mjs';
const key=generateKeyPairSync('ed25519').privateKey;
function fixture(t,n=225){
  const dir=mkdtempSync(join(tmpdir(),'niuniu-scale-')); const file=join(dir,'licenses.sqlite');
  const store=new LicenseStore(file,key); const now=Math.floor(Date.now()/1000);
  const insert=store.db.prepare('INSERT INTO licenses(id,code_hash,hint,label,days,max_devices,created_at) VALUES(?,?,?,?,?,?,?)');
  store.transaction(()=>{for(let i=0;i<n;i++)insert.run(randomUUID(),'hash-'+i,'NN-TEST-'+i,'客户 Customer '+String(i).padStart(4,'0'),30,3,now);});
  migrateAdminData(store.db); const data=new AdminData(store.db);
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  return {dir,file,store,data};
}
test('cursor pages cover every record once across equal sort values without loading device history',t=>{
  const {data}=fixture(t);
  for(const sort of ['created','name','expiry']){
    const found=[];let cursor;
    do{const page=data.page({sort,limit:17,cursor});assert.ok(page.licenses.length<=17);found.push(...page.licenses.map(row=>row.id));cursor=page.next_cursor;assert.ok(page.licenses.every(row=>row.activations.length===0));}while(cursor);
    assert.equal(found.length,225);assert.equal(new Set(found).size,225);
  }
  const first=data.page({limit:10});assert.throws(()=>data.page({limit:11,cursor:first.next_cursor}),/invalid_value/);
  assert.throws(()=>data.page({limit:101}),/invalid_value/);
  assert.throws(()=>data.page({query:'客户'}),/search_too_short/);
});
test('search indexes follow edits, device registration and deletion; detail history is bounded',t=>{
  const {data,store}=fixture(t);const row=data.page().licenses[0];
  store.update(row.id,{action:'edit',label:'Unique needle label',max_devices:3,validity:'unchanged'});
  assert.equal(data.page({query:'needle'}).licenses[0].id,row.id);
  store.bind(row.id,{device_id:'b'.repeat(64),device_name:'设备 office needle'});
  assert.equal(data.page({query:'office'}).licenses[0].id,row.id);
  assert.equal(data.summary().devices,1);
  assert.equal(data.page({query:row.id}).licenses[0].id,row.id);
  assert.equal(data.page({query:'" OR 1=1 --'}).licenses.length,0);
  const insert=store.db.prepare('INSERT INTO activations(id,license_id,device_id,device_name,token_hash,unbound,created_at,last_seen) VALUES(?,?,?,?,?,?,?,?)');
  store.transaction(()=>{for(let i=0;i<205;i++)insert.run(randomUUID(),row.id,String(i).padStart(64,'0'),'History '+i,'hash',1,1,1);});
  const first=data.detail({id:row.id});assert.equal(first.license.activations.length,100);assert.equal(first.license.bound_count,1);assert.equal(first.license.devices_has_more,true);
  const second=data.detail({id:row.id,after:first.license.devices_cursor});assert.equal(second.license.activations.length,100);
  assert.equal(new Set([...first.license.activations,...second.license.activations].map(x=>x.id)).size,200);
});
test('HTTP paging authenticates queries and returns validation errors without interrupting health',async t=>{
  const {dir}=fixture(t,0);const token='isolated-scale-token-'+ 'x'.repeat(32);
  const server=createLicenseServer({dataDir:dir,privateKey:key.export({type:'pkcs8',format:'pem'}),adminToken:token});
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  assert.equal((await fetch(base+'/v1/admin/licenses?paged=1')).status,401);
  assert.equal((await fetch(base+'/v1/admin/licenses?paged=1&limit=101',{headers:{authorization:'Bearer '+token}})).status,400);
  const [health,list]=await Promise.all([fetch(base+'/health'),fetch(base+'/v1/admin/licenses?paged=1',{headers:{authorization:'Bearer '+token}})]);
  assert.equal(health.status,200);assert.equal(list.status,200);assert.deepEqual((await list.json()).licenses,[]);
});
test('snapshot restore preserves row identifiers, credentials and indexes and refuses overwrites/corruption',async t=>{
  const {dir,file,store}=fixture(t,12);const bundle=join(dir,'backup');
  const before=store.db.prepare('SELECT rowid,* FROM licenses ORDER BY rowid').all();
  await backupBundle(file,bundle,'license');await verifyBundle(bundle);
  const target=join(dir,'restored.sqlite');await restoreBundle(bundle,target);
  const restored=new LicenseStore(target,key);try{assert.deepEqual(restored.db.prepare('SELECT rowid,* FROM licenses ORDER BY rowid').all(),before);assert.equal(new AdminData(restored.db).page({query:'Customer'}).licenses.length,12);}finally{restored.close();}
  await assert.rejects(()=>restoreBundle(bundle,target),/already exists/);
  await exportBundle(bundle,join(dir,'logical.jsonl'));
  assert.equal(readFileSync(join(dir,'logical.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line)).filter(entry=>entry.table==='licenses' && entry.row).length,12);
  const manifest=join(bundle,'manifest.json');const content=JSON.parse(readFileSync(manifest));content.sha256='0'.repeat(64);writeFileSync(manifest,JSON.stringify(content));
  await assert.rejects(()=>verifyBundle(bundle),/SHA-256/);
});

test('migrated activation credentials continue refreshing with the same owner signing key',async t=>{
  const {dir,file,store}=fixture(t,0);
  const issued=store.create({label:'Migration activation',days:30});
  const activated=store.activate({code:issued.code,device_id:'c'.repeat(64),device_name:'Migration device',nonce:'d'.repeat(64)});
  const claims=JSON.parse(Buffer.from(activated.certificate.split('.')[1],'base64url').toString());
  const bundle=join(dir,'active-snapshot');await backupBundle(file,bundle,'license');
  const target=join(dir,'active-restored.sqlite');await restoreBundle(bundle,target);
  const restored=new LicenseStore(target,key);
  try{
    const reply=restored.refresh({activation_id:claims.activation_id,activation_token:activated.activation_token,device_id:'c'.repeat(64),nonce:'e'.repeat(64)});
    const next=JSON.parse(Buffer.from(reply.certificate.split('.')[1],'base64url').toString());
    assert.equal(next.status,'active');assert.equal(next.sub,issued.id);assert.equal(next.activation_id,claims.activation_id);
  }finally{restored.close();}
});

test('pending pages use an ordered index and exclude activated, disabled or expired licenses',t=>{
  const {data,store}=fixture(t,225);
  const rows=data.page({limit:100}).licenses;
  store.db.prepare('UPDATE licenses SET activated_at=? WHERE id=?').run(Math.floor(Date.now()/1000),rows[0].id);
  store.db.prepare('UPDATE licenses SET disabled=1 WHERE id=?').run(rows[1].id);
  store.db.prepare('UPDATE licenses SET expires_at=1 WHERE id=?').run(rows[2].id);
  const result=data.page({filter:'pending',limit:100});
  assert.ok(result.licenses.length>0);
  assert.ok(result.licenses.every(row=>row.activated_at===null && !row.disabled && (row.expires_at===null || row.expires_at>Date.now()/1000)));
  const plan=store.db.prepare('EXPLAIN QUERY PLAN SELECT id FROM licenses WHERE disabled=0 AND activated_at IS NULL AND (expires_at IS NULL OR expires_at>?) ORDER BY created_at DESC,id DESC LIMIT 15').all(Math.floor(Date.now()/1000));
  assert.doesNotMatch(JSON.stringify(plan),/TEMP B-TREE/,'pending pages must not sort every matching row');
  assert.match(JSON.stringify(plan),/USING INDEX/);
});
