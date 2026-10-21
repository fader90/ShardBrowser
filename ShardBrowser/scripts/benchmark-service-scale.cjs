const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {pathToFileURL}=require('node:url');
const {generateKeyPairSync}=require('node:crypto');
const root=path.resolve(__dirname,'../..');
(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'niuniu-million-'));const now=Math.floor(Date.now()/1000);
 console.log('FIXTURE',dir);const report={rows:1000000};
 try{
  const {LicenseStore}=await import(pathToFileURL(root+'/ShardBrowser/services/license-server/store.mjs'));
  const {migrateAdminData,AdminData}=await import(pathToFileURL(root+'/ShardBrowser/services/license-server/admin-data.mjs'));
  const store=new LicenseStore(path.join(dir,'license.sqlite'),generateKeyPairSync('ed25519').privateKey);
  const insert=store.db.prepare('INSERT INTO licenses(id,code_hash,hint,label,days,max_devices,created_at,activated_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?)');
  let start=performance.now();store.transaction(()=>{for(let i=0;i<1000000;i++){let hex=i.toString(16).padStart(32,'0');let id=hex.slice(0,8)+'-'+hex.slice(8,12)+'-'+hex.slice(12,16)+'-'+hex.slice(16,20)+'-'+hex.slice(20);insert.run(id,'hash'+i,'NN-'+String(i).padStart(10,'0'),'Customer '+String(i).padStart(10,'0'),30,3,now-i,now-3600,now+86400*(i%40+1));}});
  report.license_seed_ms=Math.round(performance.now()-start);console.log('LICENSE_SEEDED',report.license_seed_ms);
  start=performance.now();migrateAdminData(store.db);report.license_index_build_ms=Math.round(performance.now()-start);
  const data=new AdminData(store.db);const measure=(label,fn)=>{const start=performance.now();const value=fn();report[label]=Math.round((performance.now()-start)*100)/100;return value;};
  const first=measure('license_first_page_ms',()=>data.page({limit:50}));
  let cursor=first.next_cursor;for(let i=0;i<200;i++)cursor=data.page({limit:50,cursor}).next_cursor;
  measure('license_cursor_page_202_ms',()=>data.page({limit:50,cursor}));
  const search=measure('license_search_ms',()=>data.page({limit:50,query:'0000999999'}));if(search.licenses.length!==1)throw Error('million license search failed');
  measure('license_summary_ms',()=>data.summary());measure('license_summary_cached_ms',()=>data.summary());
  report.license_page_bytes=Buffer.byteLength(JSON.stringify(first));
  report.license_plan=store.db.prepare('EXPLAIN QUERY PLAN SELECT id FROM licenses WHERE (created_at,id)<(?,?) ORDER BY created_at DESC,id DESC LIMIT 51').all(now,'ffffffff');store.close();
  const {default:Database}=await import(pathToFileURL(root+'/liaoyi-ai-assistant-docker/node_modules/better-sqlite3/lib/index.js'));
  const {createStore}=await import(pathToFileURL(root+'/liaoyi-ai-assistant-docker/store.js'));
  const db=new Database(path.join(dir,'chat.sqlite'));db.pragma('journal_mode=WAL');db.pragma('synchronous=NORMAL');const chatStore=createStore(db,'million');
  const msg=db.prepare('INSERT INTO chat_messages VALUES(?,?,?,?,?,?,?)');const conv=db.prepare('INSERT INTO chat_conversations VALUES(?,?,?,?,?)');
  start=performance.now();db.transaction(()=>{for(let c=0;c<100;c++)conv.run('million','10001@c.us',String(20000+c)+'@c.us','Customer '+c,now*1000);for(let i=0;i<1000000;i++)msg.run('million','10001@c.us',String(20000+i%100)+'@c.us','msg'+i,JSON.stringify({id:'msg'+i,text:'message content '+String(i).padStart(10,'0'),direction:i%2?'incoming':'outgoing',translationText:'translated value'}),now*1000,now*1000);})();
  report.chat_seed_ms=Math.round(performance.now()-start);console.log('CHAT_SEEDED',report.chat_seed_ms);
  const latest=measure('chat_latest_page_ms',()=>chatStore.messages('10001@c.us','20099@c.us',0,{latest:true}));
  const matching=measure('chat_indexed_search_ms',()=>chatStore.messages('10001@c.us','20099@c.us',0,{query:'0000999999'}));if(matching.total!==1)throw Error('million message search failed');
  report.chat_page_bytes=Buffer.byteLength(JSON.stringify(latest));report.chat_plan=db.prepare('EXPLAIN QUERY PLAN SELECT rowid,value FROM chat_messages WHERE workspace=? AND account=? AND chat=? AND rowid<? ORDER BY rowid DESC LIMIT 101').all('million','10001@c.us','20099@c.us',Number.MAX_SAFE_INTEGER);db.close();
  if(process.env.NIUNIU_SCALE_REPORT)fs.writeFileSync(process.env.NIUNIU_SCALE_REPORT,JSON.stringify(report,null,2));console.log('BENCHMARK',JSON.stringify(report));
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
