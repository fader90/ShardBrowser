import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import {cleanupSnapshots,retentionSettings} from './snapshot-retention.js';
import {backupBundle,compactBundle,verifyBundle} from './scripts/data-transfer.mjs';
import {CHUNK_FORMAT,validateChunks,chunkPath} from './scripts/snapshot-chunks.mjs';

export function snapshotSettings(env={},file='/data/cache.db') {
  const enabled=String(env.BACKUP_SNAPSHOT_ENABLED ?? 'true').trim().toLowerCase();
  if(!['true','false','1','0'].includes(enabled))throw new Error('BACKUP_SNAPSHOT_ENABLED 必须为 true 或 false');
  const minutes=Number(env.BACKUP_SNAPSHOT_INTERVAL_MINUTES || 60);
  if(!Number.isInteger(minutes) || minutes<1 || minutes>10080)throw new Error('BACKUP_SNAPSHOT_INTERVAL_MINUTES 必须为1至10080的整数');
  return {enabled:['true','1'].includes(enabled),intervalMs:minutes*60000,cleanup:retentionSettings(env),directory:path.resolve(env.BACKUP_SNAPSHOT_DIR || path.join(path.dirname(file),'snapshots'))};
}
const unavailable=()=>Object.assign(new Error('快照服务未就绪，请查看 Docker 快照日志。'),{statusCode:503});
export class SnapshotService {
  constructor(file,settings,log=()=>{}) {
    this.settings=settings;this.pending=new Map();this.next=0;this.closed=false;
    if(!settings.enabled)return;
    this.worker=new Worker(new URL(import.meta.url),{workerData:{snapshotWorker:true,file,settings}});
    this.worker.on('message',({id,result,error,event,details})=>{
      if(event){log(event,details);return;}
      const request=this.pending.get(id);if(!request)return;this.pending.delete(id);
      if(error)request.reject(Object.assign(new Error('快照失败：'+error),{statusCode:503}));else request.resolve(result);
    });
    this.worker.on('error',()=>{log('snapshot_worker_failed',{code:'WORKER_ERROR'});this.fail();});
    this.worker.on('exit',()=>{this.closed=true;this.fail();});
  }
  fail(){for(const p of this.pending.values())p.reject(unavailable());this.pending.clear();}
  request(method){
    if(this.closed || !this.worker || this.pending.size>=16)return Promise.reject(unavailable());
    return new Promise((resolve,reject)=>{const id=++this.next;this.pending.set(id,{resolve,reject});this.worker.postMessage({id,method});});
  }
  start(){return this.settings.enabled?this.request('start'):Promise.resolve(this.disabled());}
    disabled(){return {enabled:false,running:false,intervalMinutes:this.settings.intervalMs/60000,directory:this.settings.directory,recent:[],total:0};}
  status(){return this.settings.enabled?this.request('status'):Promise.resolve(this.disabled());}
  run(){return this.request('manual');}
  recordBackup({accountId,written,count}){
    if(!this.closed && this.worker)this.worker.postMessage({method:'backup',details:{accountId:String(accountId),written,count}});
  }
  async close(){
    if(this.closed || !this.worker)return;
    let timer;
    try{await Promise.race([this.request('stop'),new Promise(resolve=>{timer=setTimeout(resolve,20000);})]);}
    finally{clearTimeout(timer);this.closed=true;this.fail();await this.worker.terminate();}
  }
}

// Metadata-only journal. Rotation never touches database snapshots.
export function createEventJournal(directory,maxBytes=10*1024*1024,keep=5) {
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  const file=path.join(directory,'backup-events.jsonl');
  return event=>{
    for(let i=0;i<=keep;i++){
      const candidate=i?file+'.'+i:file;
      if(fs.existsSync(candidate) && !fs.lstatSync(candidate).isFile())throw Object.assign(new Error('Invalid journal file'),{code:'INVALID_LOG_FILE'});
    }
    const line=JSON.stringify(event)+'\n';
    if(fs.existsSync(file) && fs.statSync(file).size+Buffer.byteLength(line)>maxBytes){
      if(fs.existsSync(file+'.'+keep))fs.unlinkSync(file+'.'+keep);
      for(let i=keep-1;i>=1;i--)if(fs.existsSync(file+'.'+i))fs.renameSync(file+'.'+i,file+'.'+(i+1));
      fs.renameSync(file,file+'.1');
    }
    fs.appendFileSync(file,line,{mode:0o600,flag:'a'});
  };
}
if(!isMainThread && workerData?.snapshotWorker){
  const {file,settings}=workerData,{directory,intervalMs}=settings;
  let journal,timer,cleanupTimer,active,started=false,stopped=false,lastErrorCode='',logErrorCode='',latest=null,total=0,firstBackupTaken=false;
  let recent=[],lastCleanup=null,cleanupErrorCode='',activeReason='';
  const cleanupSettings=settings.cleanup || retentionSettings();
  const code=error=>/^[A-Z][A-Z0-9_]{1,63}$/.test(error?.code || '')?error.code:'SNAPSHOT_ERROR';
  function event(name,details={}){
    const record={time:new Date().toISOString(),event:name,...details};
    try{journal ||= createEventJournal(path.join(directory,'events'));journal(record);logErrorCode='';}
    catch(error){logErrorCode=code(error);parentPort.postMessage({event:'backup_event_log_failed',details:{code:logErrorCode}});}
    parentPort.postMessage({event:name,details});
  }
  function status(){return {storageMode:'compressed-dedup',enabled:true,running:Boolean(active),intervalMinutes:intervalMs/60000,directory,eventLog:path.join(directory,'events','backup-events.jsonl'),total,latest,recent,logErrorCode,lastErrorCode,cleanup:{...cleanupSettings,intervalHours:cleanupSettings.intervalMs/3600000,lastRun:lastCleanup,errorCode:cleanupErrorCode}};}
  function loadExisting(){
    fs.mkdirSync(directory,{recursive:true,mode:0o700});
    // Only completed, uniquely named bundles are listed. Interrupted .partial dirs remain diagnostic artifacts.
    const names=fs.readdirSync(directory,{withFileTypes:true}).filter(entry=>entry.isDirectory() && /^snapshot-\d{4}-.*-[a-f0-9-]{36}$/.test(entry.name)).map(entry=>entry.name).sort().reverse();
    recent=[];total=0;
    for(const name of names){
      try{
        const manifest=JSON.parse(fs.readFileSync(path.join(directory,name,'manifest.json'),'utf8'));
        if(manifest.kind!=='chat')continue;
        let bytes;
        if(manifest.format===CHUNK_FORMAT){
          validateChunks(manifest);if(manifest.chunks.some(chunk=>!fs.existsSync(chunkPath(path.join(directory,name),chunk.sha256))))continue;
          bytes=manifest.databaseBytes;
        }else if(manifest.format==='niuniu-sqlite-snapshot-v1'){
          const stat=fs.lstatSync(path.join(directory,name,'database.sqlite'));if(!stat.isFile())continue;bytes=stat.size;
        }else continue;
        total++;
        if(recent.length<10)recent.push({name,createdAt:manifest.created_at,sha256:manifest.sha256,bytes,addedBytes:manifest.addedBytes,format:manifest.format});
      }catch{/* Incomplete bundles are not listed; restore always rechecks SQLite and SHA256. */}
    }
    latest=recent[0] || null;
  }
  async function maintain(force=false){
    if(!cleanupSettings.enabled || (!force && lastCleanup && Date.now()-Date.parse(lastCleanup.time)<cleanupSettings.intervalMs))return;
    const begin=Date.now();
    event('snapshot_cleanup_started');
    try{
      const result=await cleanupSnapshots(directory,cleanupSettings);
      lastCleanup={time:new Date().toISOString(),...result};cleanupErrorCode='';loadExisting();
      event('snapshot_cleanup_completed',{...lastCleanup,durationMs:Date.now()-begin});
    }catch(error){
      cleanupErrorCode=code(error);lastCleanup={time:new Date().toISOString(),failed:true};
      event('snapshot_cleanup_failed',{code:cleanupErrorCode,durationMs:Date.now()-begin});
    }
  }
  function run(reason){
    if(active){const previous=active;return reason!=='cleanup'&&activeReason==='cleanup'?previous.then(()=>run(reason)):previous;}
    if(stopped)return Promise.resolve(status());
    const name='snapshot-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+crypto.randomUUID();
    const partial=path.join(directory,'.'+name+'.partial'),target=path.join(directory,name),begin=Date.now();
    activeReason=reason;
    active=Promise.resolve().then(async()=>{
      let ownedPartial=false;
      try{
        if(reason==='cleanup'){await maintain();return status();}
        fs.mkdirSync(directory,{recursive:true,mode:0o700});event('snapshot_started',{name,reason});
        const full=await backupBundle(file,partial,'chat',{onCreate:()=>{ownedPartial=true;}});
        if(latest?.sha256===full.sha256){
          // A hash match is only reused after the previous recovery point verifies.
          await verifyBundle(path.join(directory,latest.name));
          fs.rmSync(partial,{recursive:true});ownedPartial=false;lastErrorCode='';
          event('snapshot_skipped',{reason,outcome:'unchanged',name:latest.name});
          if(reason!=='startup')await maintain();return;
        }
        const manifest=await compactBundle(partial);
        for(const file of ['manifest.json','']){
          const fd=fs.openSync(path.join(partial,file),'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
        }
        // Atomic publication: a killed worker never publishes a partial database as a snapshot.
        fs.renameSync(partial,target);
        const fd=fs.openSync(directory,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
        latest={name,createdAt:manifest.created_at,sha256:manifest.sha256,bytes:manifest.databaseBytes,addedBytes:manifest.addedBytes,format:manifest.format};
        recent=[latest,...recent].slice(0,10);total++;lastErrorCode='';
        event('snapshot_completed',{...latest,reason,durationMs:Date.now()-begin});
        if(reason!=='startup')await maintain();
      }catch(error){
        lastErrorCode=code(error);event('snapshot_failed',{name,reason,code:lastErrorCode});
        // Remove only this worker's failed temporary full copy, never completed snapshots/objects.
        if(ownedPartial)try{fs.rmSync(partial,{recursive:true,force:true});}catch(cleanup){event('snapshot_temporary_cleanup_failed',{name,code:code(cleanup)});}
      }
      finally{active=null;activeReason='';}
      return status();
    }).then(()=>status());
    return active;
  }
  parentPort.on('message',async({id,method,details})=>{
    try{
      let result;
      if(method==='start'){
        if(!started){
          started=true;
          try{loadExisting();}catch(error){lastErrorCode=code(error);event('snapshot_initialization_failed',{code:lastErrorCode});}
          await run('startup');timer=setInterval(()=>{void run('scheduled');},intervalMs);timer.unref();
          if(cleanupSettings.enabled){void run('cleanup');cleanupTimer=setInterval(()=>{void run('cleanup');},cleanupSettings.intervalMs);cleanupTimer.unref();}
        }
        result=status();
      }else if(method==='status')result=status();
      else if(method==='manual'){
        result=await run('manual');if(result.lastErrorCode)throw Object.assign(new Error(),{code:result.lastErrorCode});
      }else if(method==='backup'){
        // No message bodies, tokens, URLs, or prompts enter the persistent journal.
        event('chat_backup_committed',{accountId:details.accountId,written:details.written,received:details.count});
        if(!firstBackupTaken && details.written>0 && !stopped){
          firstBackupTaken=true;
          // Even if startup/manual backup is active, capture the first committed upload afterwards.
          const previous=active;if(previous)await previous;
          const result=await run('first_upload');if(result.lastErrorCode)firstBackupTaken=false;
        }
        return;
      }else if(method==='stop'){
        stopped=true;clearInterval(timer);clearInterval(cleanupTimer);if(active)await active;event('snapshot_service_stopped');result=status();
      }else throw Object.assign(new Error(),{code:'INVALID_SNAPSHOT_COMMAND'});
      if(id)parentPort.postMessage({id,result});
    }catch(error){if(id)parentPort.postMessage({id,error:code(error)});}
  });
}
