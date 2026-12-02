/* Shared, DOM-free sync engine. The extension worker owns durable per-account state. */
(function (root) {
  "use strict";
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
  function merge(base, local, remote) {
    if (equal(local, base)) return { value: remote };
    if (equal(remote, base) || equal(local, remote)) return { value: local };
    if (!base || !local || !remote || [base,local,remote].some(Array.isArray) || [base,local,remote].some(v => typeof v !== "object")) return { conflict: true };
    const value = {}, conflicts = [];
    for (const key of new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)])) {
      if (key === "updatedAt" && [local[key],remote[key]].every(v=>typeof v === "number")) { value[key] = Math.max(local[key],remote[key]); continue; }
      const result = merge(base[key], local[key], remote[key]);
      if (result.conflict) conflicts.push(key);
      else if (result.value !== undefined) value[key] = result.value;
    }
    return conflicts.length ? { conflict: true, fields: conflicts } : { value };
  }
  class SyncClient {
    constructor({ state, save, request }) {
      this.state = state || { cursor: 0, records: {}, pending: {}, initialized: false };
      this.save = save;
      this.request = request;
      this.uploaded = 0;
    }
    async stage(key, value, deleted = false) {
      const previous = this.state.pending[key];
      const record = this.state.records[key];
      if (!previous && equal(record?.value, value) && Boolean(record?.deleted) === deleted) return;
      this.state.pending[key] = { baseRevision: previous?.baseRevision ?? record?.revision ?? 0, base: previous?.base ?? record?.value ?? {}, value: clone(value), deleted };
      await this.save(this.state);
    }
    async resolve(choice) {
      for (const [key, item] of Object.entries(this.state.pending)) {
        if (!item.conflict) continue;
        if (choice === "remote") delete this.state.pending[key];
        else { item.baseRevision = this.state.records[key]?.revision || 0; item.base = this.state.records[key]?.value || {}; delete item.conflict; }
      }
      await this.save(this.state);
    }
    async sync() {
      this.uploaded = 0;
      let page;
      do {
        page = await this.request("/v1/sync/pull", { since: this.state.cursor });
        for (const record of page.records) this.state.records[record.key] = record;
        this.state.cursor = page.cursor;
        await this.save(this.state);
      } while (page.hasMore);
      this.state.initialized = true;
      // Rebase non-overlapping edits; same-field conflicts require an explicit choice.
      for (const [key, item] of Object.entries(this.state.pending)) {
        const remote = this.state.records[key];
        if ((remote?.revision || 0) === item.baseRevision || item.conflict) continue;
        const result = (item.deleted || remote?.deleted) ? { conflict: true } : merge(item.base, item.value, remote?.value || {});
        if (result.conflict) item.conflict = true;
        else { item.value = result.value; item.base = remote?.value || {}; item.baseRevision = remote?.revision || 0; }
      }
      const pending = Object.entries(this.state.pending).filter(([,item]) => !item.conflict);
      for (let i = 0; i < pending.length; i += 100) {
        const batch = pending.slice(i, i + 100);
        await this.save(this.state);
        const response = await this.request("/v1/sync/push", { changes: batch.map(([key,item]) => ({key, baseRevision:item.baseRevision, value:item.value, deleted:item.deleted})) });
        for (const result of response.results) {
          if (result.conflict) {
            if (result.current) this.state.records[result.key] = result.current;
            this.state.pending[result.key].conflict = true;
          } else {
            this.state.records[result.key] = result.record;
            delete this.state.pending[result.key];
            this.uploaded++;
          }
        }
        await this.save(this.state);
      }
      this.state.lastSyncedAt = Date.now();
      await this.save(this.state);
      return this.snapshot();
    }
    snapshot() {
      const records = {};
      const confirmed = { customers: 0, tags: 0, settings: 0 };
      for (const [key, record] of Object.entries(this.state.records)) {
        if (record.deleted) continue;
        if (key.startsWith("contact:")) confirmed.customers++;
        else if (key.startsWith("tag:")) confirmed.tags++;
        else if (key.startsWith("settings:")) confirmed.settings++;
      }
      for (const [key, record] of Object.entries(this.state.records)) if (!record.deleted) records[key] = clone(record.value);
      for (const [key, item] of Object.entries(this.state.pending)) {
        if (item.deleted) delete records[key]; else records[key] = clone(item.value);
      }
      return { records, initialized: this.state.initialized, pending: Object.keys(this.state.pending).length, conflicts: Object.entries(this.state.pending).filter(([,v]) => v.conflict).map(([key]) => key), confirmed, uploaded: this.uploaded, lastSyncedAt: this.state.lastSyncedAt || 0 };
    }
  }
  const BACKUP_DEFAULTS = {enabled:true,autoBackup:true,intervalSeconds:5,batchSize:50,includeText:true,includeSender:true,includeTime:true,includeQuote:true,includeStatus:true,includeOriginal:true,includeTranslations:true,includeAiResults:true,includeAttachments:true};
  function backupMessage(raw, config) {
    const value=clone(raw);delete value.index;
    const fields={includeText:["text"],includeSender:["sender"],includeTime:["time"],includeQuote:["quote"],includeStatus:["operator","status"],includeOriginal:["originalText"],includeTranslations:["translations","translationText"],includeAiResults:["contextNote","replySuggestion"],includeAttachments:["attachments"]};
    for(const [setting,keys] of Object.entries(fields)) if(!config[setting])for(const key of keys)delete value[key];
    return value;
  }
  class BackupQueue {
    constructor({state,save,request,fingerprint}) {
      this.state=state || {pending:{},seen:{}};
      this.save=save;this.request=request;this.fingerprint=fingerprint;
      this.uploaded=0;
    }
    async stage(chatId,name,messages,capturedAt,policy = {}) {
      const config={...BACKUP_DEFAULTS,...policy};
      if (!config.enabled) throw new Error("Docker 已关闭聊天备份。");
      let next=null;
      const latest=new Map();
      for(const item of Object.values(this.state.pending))latest.set(item.chatId+"\n"+item.value.id,item);
      for (const raw of messages) {
        if (!raw.id) continue; // A text/index fallback would merge unrelated messages.
        const value=backupMessage(raw,config);
        const key=chatId+"\n"+value.id, hash=await this.fingerprint(JSON.stringify(value));
        const state=next || this.state;
        if (latest.get(key)?.hash===hash || (!latest.has(key) && state.seen[key]===hash)) continue;
        next ||= clone(this.state);
        // Preserve every unacknowledged snapshot; a later redraw/edit must not
        // overwrite an original that has never reached the server.
        let pendingKey=key;
        if(next.pending[pendingKey]){
          let suffix=0;
          do {pendingKey=key+"\nversion:"+capturedAt+":"+(++suffix);}while(next.pending[pendingKey]);
        }
        next.pending[pendingKey]={chatId,name,value,capturedAt,hash};latest.set(key,next.pending[pendingKey]);
      }
      if (!next) return this.snapshot();
      if (Object.keys(next.pending).length>2000 || JSON.stringify(next).length>4*1024*1024) throw new Error("离线备份队列已满，请联网完成备份后再重试；本次采集未入队。");
      await this.save(next);this.state=next;
      return this.snapshot();
    }
    async flush(policy = {}) {
      this.uploaded=0;
      const config={...BACKUP_DEFAULTS,...policy};
      if (!config.enabled) return {...this.snapshot(),paused:true};
      // Bound one worker invocation; later sync ticks continue the durable queue.
      for (let round=0;round<5;round++) {
        const first=Object.values(this.state.pending)[0];if (!first) break;
        const batch=[];let batchBytes=0;
        for(const entry of Object.entries(this.state.pending)){
          if(entry[1].chatId!==first.chatId || entry[1].capturedAt!==first.capturedAt || batch.length>=Math.max(1,Math.min(100,config.batchSize)))break;
          const bytes=JSON.stringify(entry).length;
          if(batch.length && batchBytes+bytes>3*1024*1024)break;
          batch.push(entry);batchBytes+=bytes;
        }
        const messages=batch.map(([,v])=>backupMessage(v.value,config));
        await this.request("/v1/chats/backup",{chatId:first.chatId,name:first.name,capturedAt:first.capturedAt,messages});
        const next=clone(this.state);
        for (const [index,[key,item]] of batch.entries()) {const seenKey=item.chatId+"\n"+item.value.id;delete next.pending[key];delete next.seen[seenKey];next.seen[seenKey]=await this.fingerprint(JSON.stringify(messages[index]));}
        const keys=Object.keys(next.seen);for (const key of keys.slice(0,Math.max(0,keys.length-5000))) delete next.seen[key];
        await this.save(next);this.state=next;this.uploaded+=batch.length;
      }
      return this.snapshot();
    }
    snapshot() {return {pending:Object.keys(this.state.pending).length,uploaded:this.uploaded};}
  }
  root.ShardXSync = { SyncClient, BackupQueue, BACKUP_DEFAULTS, merge, equal, own };
  if (typeof module !== "undefined") module.exports = root.ShardXSync;
})(globalThis);
