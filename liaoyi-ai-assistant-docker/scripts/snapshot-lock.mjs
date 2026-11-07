// SQLite's OS locks release on process death; unlike PID files they cannot stay stale.
import fs from 'node:fs';
import path from 'node:path';
import {AsyncLocalStorage} from 'node:async_hooks';
import {setTimeout as delay} from 'node:timers/promises';
import Database from 'better-sqlite3';
const held=new AsyncLocalStorage(),connections=new Set();
export async function withSnapshotLock(directory,callback){
 const root=path.resolve(directory),parents=held.getStore();if(parents?.get(root)?.active)return callback();
 fs.mkdirSync(root,{recursive:true,mode:0o700});
 if(!fs.lstatSync(root).isDirectory())throw Object.assign(Error('Snapshot directory is not a directory'),{code:'SNAPSHOT_UNEXPECTED_DIRECTORY'});
 const file=path.join(root,'.snapshot-lock.sqlite');
 try{const fd=fs.openSync(file,'wx',0o600);fs.closeSync(fd);}catch(error){if(error.code!=='EEXIST')throw error;}
 if(!fs.lstatSync(file).isFile())throw Object.assign(Error('Invalid snapshot lock'),{code:'SNAPSHOT_UNEXPECTED_FILE'});
 const db=new Database(file,{timeout:0}),lease={active:true};let locked=false;connections.add(db);
 try{
  const until=Date.now()+30000;
  for(;;){
   try{db.exec('CREATE TABLE IF NOT EXISTS snapshot_lock (id INTEGER PRIMARY KEY); BEGIN IMMEDIATE; INSERT OR REPLACE INTO snapshot_lock VALUES (1)');locked=true;break;}
   catch(error){if(!['SQLITE_BUSY','SQLITE_LOCKED'].includes(error.code)||Date.now()>=until)throw error;await delay(25);}
  }
  return await held.run(new Map([...(parents||[]),[root,lease]]),callback);
 }finally{lease.active=false;if(locked)db.exec('ROLLBACK');db.close();connections.delete(db);}
}
