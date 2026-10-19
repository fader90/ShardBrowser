import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createStore} from '../store.js';
import {backupBundle,restoreBundle,verifyBundle,exportBundle} from '../scripts/data-transfer.mjs';
const account='10001@c.us',chat='20001@c.us';
test('indexed search preserves substring semantics, translations, updates and account isolation',()=>{
  const db=new Database(':memory:');const store=createStore(db,'test');const now=Date.now();
  try{
    store.backup(account,chat,'客户',[{id:'one',text:'原文 hello %_ marker',direction:'incoming',translations:[{text:'中文索引测试'}]},{id:'two',text:'other',direction:'outgoing'}],now);
    store.backup('10002@c.us',chat,'其他',[{id:'hidden',text:'hello',direction:'incoming'}],now);
    for(const query of ['hello','%_ marker','索引测试','原文','%_','" OR 1=1 --']){
      const indexed=store.messages(account,chat,0,{query});
      assert.equal(indexed.total,query==='" OR 1=1 --'?0:1,query);
    }
    assert.equal(store.messages(account,chat,0,{query:'hello',direction:'outgoing'}).total,0);
    store.backup(account,chat,'客户',[{id:'one',text:'changed text',direction:'incoming'}],now+1);
    assert.equal(store.messages(account,chat,0,{query:'hello'}).total,0);
    assert.equal(store.messages(account,chat,0,{query:'changed'}).total,1);
    const plan=db.prepare('EXPLAIN QUERY PLAN SELECT rowid FROM chat_messages WHERE workspace=? AND account=? AND chat=? AND rowid>? ORDER BY rowid LIMIT 101').all('test',account,chat,0);
    assert.match(JSON.stringify(plan),/message_page_v1/);
    assert.doesNotMatch(JSON.stringify(plan),/TEMP B-TREE/);
  }finally{db.close();}
});
test('old chat database migrates and snapshot restores complete customers, revisions, translations and pagination cursors',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'niuniu-chat-migrate-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'cache.db');let db=new Database(file);let store=createStore(db,'team-one');const now=Date.now();
  store.push(account,[{key:'contact:'+chat,baseRevision:0,value:{name:'客户',tagIds:['one'],note:'迁移备注'}},{key:'tag:one',baseRevision:0,value:{name:'标签',customerKey:'wa:'+chat}}]);
  for(let page=0;page<3;page++)store.backup(account,chat,'客户',Array.from({length:100},(_,i)=>({id:'m'+(page*100+i),text:'message '+(page*100+i),translationText:'译文',direction:'incoming'})),now);
  createStore(db,'team-two').backup(account,chat,'隔离客户',[{id:'private',text:'隔离',direction:'outgoing'}],now);
  db.exec('DROP TRIGGER chat_search_insert;DROP TRIGGER chat_search_update;DROP TRIGGER chat_search_delete;DROP TABLE chat_message_search_v1');
  store=createStore(db,'team-one');assert.equal(store.messages(account,chat,0,{query:'message 299'}).total,1);
  const first=store.messages(account,chat);assert.equal(first.hasMore,true);
  const before=db.prepare('SELECT rowid,* FROM chat_messages ORDER BY rowid').all();
  const bundle=path.join(dir,'snapshot');await backupBundle(file,bundle,'chat');await verifyBundle(bundle);
  const restoredFile=path.join(dir,'restored.db');await restoreBundle(bundle,restoredFile);
  const restored=new Database(restoredFile);try{
    assert.deepEqual(restored.prepare('SELECT rowid,* FROM chat_messages ORDER BY rowid').all(),before);
    const result=createStore(restored,'team-one');assert.equal(result.messages(account,chat,first.cursor).messages[0].id,'m100');
    assert.equal(result.pull(account).records.length,2);assert.equal(result.messages(account,chat,0,{query:'译文'}).total,300);
    assert.equal(createStore(restored,'team-two').messages(account,chat).total,1);
    assert.equal(result.push(account,[{key:'contact:'+chat,baseRevision:1,value:{name:'更新后'}}]).results[0].record.revision,3);
  }finally{restored.close();db.close();}
  await assert.rejects(()=>restoreBundle(bundle,restoredFile),/already exists/);
  const exported=path.join(dir,'data.jsonl');await exportBundle(bundle,exported);
  assert.equal(fs.readFileSync(exported,'utf8').trim().split('\n').filter(line=>JSON.parse(line).table==='chat_messages' && JSON.parse(line).row).length,301);
});
