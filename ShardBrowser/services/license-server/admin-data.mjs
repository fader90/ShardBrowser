import { DatabaseSync } from 'node:sqlite';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { LicenseError } from './store.mjs';

const columns = 'l.id,l.hint,l.label,l.days,l.expires_at,l.max_devices,l.disabled,l.created_at,l.activated_at,l.revision';
export function migrateAdminData(db) {
  db.exec(`CREATE INDEX IF NOT EXISTS license_created ON licenses(created_at DESC,id DESC);
    CREATE INDEX IF NOT EXISTS license_expiry ON licenses(expires_at,id);
    CREATE INDEX IF NOT EXISTS license_expiry_sort ON licenses(coalesce(expires_at,253402300800),id);
    CREATE INDEX IF NOT EXISTS license_label ON licenses(label,id);
    CREATE INDEX IF NOT EXISTS license_state_expiry ON licenses(disabled,expires_at);
    CREATE INDEX IF NOT EXISTS license_pending_created ON licenses(disabled,activated_at,created_at DESC,id DESC);
    CREATE INDEX IF NOT EXISTS activation_bound ON activations(license_id,unbound);
    CREATE INDEX IF NOT EXISTS activation_device ON activations(device_id,license_id);
    CREATE INDEX IF NOT EXISTS activation_history ON activations(license_id,created_at,id);`);
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='license_search_v1'").get()) return;
  db.exec(`BEGIN IMMEDIATE;
    CREATE VIRTUAL TABLE license_search_v1 USING fts5(label,hint,tokenize='trigram');
    CREATE VIRTUAL TABLE device_search_v1 USING fts5(device_name,device_id,tokenize='trigram');
    INSERT INTO license_search_v1(rowid,label,hint) SELECT rowid,label,hint FROM licenses;
    INSERT INTO device_search_v1(rowid,device_name,device_id) SELECT rowid,device_name,device_id FROM activations;
    CREATE TRIGGER license_search_insert AFTER INSERT ON licenses BEGIN
      INSERT INTO license_search_v1(rowid,label,hint) VALUES(new.rowid,new.label,new.hint); END;
    CREATE TRIGGER license_search_update AFTER UPDATE OF label,hint ON licenses BEGIN
      DELETE FROM license_search_v1 WHERE rowid=old.rowid;
      INSERT INTO license_search_v1(rowid,label,hint) VALUES(new.rowid,new.label,new.hint); END;
    CREATE TRIGGER license_search_delete AFTER DELETE ON licenses BEGIN DELETE FROM license_search_v1 WHERE rowid=old.rowid; END;
    CREATE TRIGGER device_search_insert AFTER INSERT ON activations BEGIN
      INSERT INTO device_search_v1(rowid,device_name,device_id) VALUES(new.rowid,new.device_name,new.device_id); END;
    CREATE TRIGGER device_search_update AFTER UPDATE OF device_name,device_id ON activations BEGIN
      DELETE FROM device_search_v1 WHERE rowid=old.rowid;
      INSERT INTO device_search_v1(rowid,device_name,device_id) VALUES(new.rowid,new.device_name,new.device_id); END;
    CREATE TRIGGER device_search_delete AFTER DELETE ON activations BEGIN DELETE FROM device_search_v1 WHERE rowid=old.rowid; END;
    COMMIT;`);
}
export class AdminData {
  constructor(db) { this.db = db; this.summaryCache = null; }
  summary() {
    if (this.summaryCache && Date.now() < this.summaryCache.until) return this.summaryCache.value;
    const now = Math.floor(Date.now()/1000);
    const value = this.db.prepare(`SELECT count(*) AS "all",
      coalesce(sum(disabled=0 AND (expires_at IS NULL OR expires_at>?) AND activated_at IS NOT NULL),0) AS active,
      coalesce(sum(disabled=0 AND activated_at IS NULL AND (expires_at IS NULL OR expires_at>?)),0) AS pending,
      coalesce(sum(disabled=0 AND activated_at IS NOT NULL AND expires_at>? AND expires_at<=?),0) AS expiring,
      coalesce(sum(disabled<>0),0) AS disabled FROM licenses`).get(now,now,now,now+7*86400);
    value.devices = this.db.prepare('SELECT count(*) AS n FROM activations WHERE unbound=0').get().n;
    value.as_of = now;
    this.summaryCache = { until: Date.now()+30000, value };
    return value;
  }
  page(input = {}) {
    const limit = Number(input.limit ?? 25);
    if (!Number.isSafeInteger(limit) || limit<1 || limit>100) throw new LicenseError('invalid_value');
    const filter = input.filter || 'all', type = input.type || 'all', sort = input.sort || 'created';
    if (!['all','active','pending','expired','expiring','disabled'].includes(filter) || !['all','timed','permanent'].includes(type) || !['created','expiry','name'].includes(sort)) throw new LicenseError('invalid_value');
    const query = String(input.query || '').trim();
    if (query.length>120 || (query && [...query].length<3 && !/^[a-f0-9-]{36}$/i.test(query))) throw new LicenseError('search_too_short');
    const now = Math.floor(Date.now()/1000), where = [], args = [];
    if (filter==='disabled') where.push('l.disabled<>0');
    if (filter!=='all' && filter!=='disabled') where.push('l.disabled=0');
    if (filter==='active') { where.push('l.activated_at IS NOT NULL AND (l.expires_at IS NULL OR l.expires_at>?)'); args.push(now); }
    if (filter==='pending') { where.push('l.activated_at IS NULL AND (l.expires_at IS NULL OR l.expires_at>?)'); args.push(now); }
    if (filter==='expired') { where.push('l.expires_at<=?'); args.push(now); }
    if (filter==='expiring') { where.push('l.activated_at IS NOT NULL AND l.expires_at>? AND l.expires_at<=?'); args.push(now,now+7*86400); }
    if (type!=='all') where.push(type==='timed'?'l.days IS NOT NULL':'l.days IS NULL');
    if (query) {
      where.push(`l.id IN (SELECT id FROM licenses WHERE rowid IN (SELECT rowid FROM license_search_v1 WHERE license_search_v1 MATCH ?)
        UNION SELECT license_id FROM activations WHERE rowid IN (SELECT rowid FROM device_search_v1 WHERE device_search_v1 MATCH ?)
        UNION SELECT id FROM licenses WHERE id=?)`);
      const phrase='"'+query.replaceAll('"','""')+'"'; args.push(phrase,phrase,query);
    }
    const field = sort==='created'?'l.created_at':sort==='name'?'l.label':"coalesce(l.expires_at,253402300800)";
    const direction=sort==='created'?'DESC':'ASC', comparison=sort==='created'?'<':'>';
    const signature=JSON.stringify([filter,type,sort,query,limit]);
    if (input.cursor) {
      let cursor; try { cursor=JSON.parse(Buffer.from(input.cursor,'base64url').toString()); } catch { throw new LicenseError('invalid_value'); }
      if (!cursor || cursor.signature!==signature || typeof cursor.id!=='string' || (sort==='name'?typeof cursor.value!=='string':!Number.isSafeInteger(cursor.value))) throw new LicenseError('invalid_value');
      where.push(`(${field},l.id) ${comparison} (?,?)`); args.push(cursor.value,cursor.id);
    }
    const rows=this.db.prepare(`SELECT ${columns},${field} AS sort_value,
      (SELECT count(*) FROM activations a WHERE a.license_id=l.id AND a.unbound=0) AS bound_count
      FROM licenses l ${where.length?'WHERE '+where.join(' AND '):''} ORDER BY ${field} ${direction},l.id ${direction} LIMIT ?`).all(...args,limit+1);
    const has_more=rows.length>limit, items=rows.slice(0,limit), last=items.at(-1);
    return {licenses:items.map(({sort_value,...row})=>({...row,activations:[]})),has_more,
      next_cursor:has_more?Buffer.from(JSON.stringify({signature,id:last.id,value:last.sort_value})).toString('base64url'):null,
      limit,server_time:now};
  }
  legacy() {
    const page=this.page({limit:100});
    return {licenses:page.licenses.map(row=>this.detail({id:row.id}).license),
      total:this.db.prepare('SELECT count(*) AS n FROM licenses').get().n,server_time:page.server_time};
  }
  detail(input) {
    const row=this.db.prepare(`SELECT ${columns},(SELECT count(*) FROM activations a WHERE a.license_id=l.id AND a.unbound=0) AS bound_count FROM licenses l WHERE l.id=?`).get(input.id);
    if (!row) throw new LicenseError('not_found',404);
    const after=Number(input.after || 0); if (!Number.isSafeInteger(after) || after<0) throw new LicenseError('invalid_value');
    const devices=this.db.prepare('SELECT rowid AS cursor,id,device_id,device_name,created_at,last_seen,unbound,confirmed FROM activations WHERE license_id=? AND rowid>? ORDER BY rowid LIMIT 101').all(input.id,after);
    row.activations=devices.slice(0,100); row.devices_has_more=devices.length>100; row.devices_cursor=row.activations.at(-1)?.cursor || after;
    row.details_loaded=true;
    return {license:row};
  }
}
export class AdminReader {
  constructor(file) {
    this.next=0; this.pending=new Map(); this.worker=new Worker(new URL(import.meta.url),{workerData:{file}});
    this.worker.on('message',({id,result,error})=>{const item=this.pending.get(id);if(!item)return;this.pending.delete(id);if(error)item.reject(new LicenseError(error.code,error.status));else item.resolve(result);});
    this.worker.on('error',()=>this.fail()); this.worker.on('exit',()=>{this.closed=true;this.fail();});
  }
  fail() { for(const item of this.pending.values())item.reject(new LicenseError('internal_error',503));this.pending.clear(); }
  query(method,input={}) {
    if(this.closed || this.pending.size>=8)return Promise.reject(new LicenseError('rate_limited',503));
    return new Promise((resolve,reject)=>{const id=++this.next;this.pending.set(id,{resolve,reject});this.worker.postMessage({id,method,input});});
  }
  invalidateSummary() { if (!this.closed) this.worker.postMessage({method:'invalidate_summary'}); }
  close(){this.closed=true;this.fail();return this.worker.terminate();}
}
if (!isMainThread) {
  const db=new DatabaseSync(workerData.file,{readOnly:true,timeout:5000}); db.exec('PRAGMA query_only=ON');
  const data=new AdminData(db);
  parentPort.on('message',({id,method,input})=>{
    if (method==='invalidate_summary') { data.summaryCache=null; return; }
    try { if(!['page','summary','detail','legacy'].includes(method))throw new LicenseError('invalid_value');parentPort.postMessage({id,result:data[method](input)}); }
    catch(error){parentPort.postMessage({id,error:{code:error instanceof LicenseError?error.message:'internal_error',status:error.status || 500}});}
  });
}
