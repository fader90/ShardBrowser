import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import Database from 'better-sqlite3';
import {createStore} from '../store.js';
import {createAdminStore} from '../admin-store.js';
const extension=process.env.EXTENSION_TEST_PATH || path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../shardx-web-assistant-local');
const source=fs.readFileSync(path.join(extension,'content.js'),'utf8');
const a='20001@c.us',b='20002@c.us',account='10001@c.us';
const plain=x=>JSON.parse(JSON.stringify(x));
function production(name){const start=source.indexOf('  function '+name+'(');assert.ok(start>=0,name);return source.slice(start,source.indexOf('\n  }',start)+4);}
function fixture(){
 const c=vm.createContext({tagCatalog:[{id:'old',name:'原共享标签',color:'#1677ff',order:0},{id:'unused',name:'从未绑定的旧标签',color:'#123456',order:1}],deletedTagIds:[],contactTags:{},
  contactProfiles:{['wa:'+a]:{name:'客户1',note:'客户1备注',stage:'跟进中',intent:'高意向',source:'来源1',important:true,messageCount:7,tagIds:['old']},['wa:'+b]:{name:'客户2',note:'客户2备注',stage:'新客户',source:'来源2',tagIds:['old']}},
  selectedKey:'wa:'+a,customerSearchRevision:0,customerSearchController:null,remoteSync:{enabled:true,ready:true,accountId:account,records:{},dirty:{},managed:{},url:'https://example.test'},runtimeState:{invalidated:false},contactDisplayConfig:{},
  CONTACT_STAGES:['新客户','跟进中'],CONTACT_INTENTS:['未评估','高意向'],copy:{noTags:'暂未添加标签'},tagQuery:'',tagEditingId:'',
  personalSettings:()=>({customer:{}}),
  setTimeout(){return 0;},clearTimeout(){},scanContactList(){},renderCustomerManagement(){},extensionRequest:async()=>({ok:true})});
 vm.runInContext(`function customerConversation(){return {key:selectedKey,name:contactProfiles[selectedKey]?.name};} function currentConversation(){return customerConversation();} function currentContactProfile(){return contactProfiles[selectedKey];} function customerProfile(){return currentContactProfile();}`,c);
 for(const name of ['canonicalSyncJid','customerTagId','customerTagCatalog','migrateCustomerTagOwnership','selectedTagIds','saveSelectedTagIds','normalizeDeletedTagIds','persistContactStore','queueRemoteChanges','updateCurrentContactStats','removeCustomTag','currentCustomerIdentity','applyCustomerQuickChange','moveTagCatalog','escapeHtml','tagStyle','tagsMarkup'])vm.runInContext(production(name),c);
 return c;
}
test('共享旧标签按原绑定复制到各客户，稳定ID、名称、颜色及资料保留，未绑定标签不公开',()=>{
 const c=fixture(),original=plain(c.tagCatalog);assert.equal(c.migrateCustomerTagOwnership(),true);
 const ta=c.customerTagCatalog('wa:'+a),tb=c.customerTagCatalog('wa:'+b);
 assert.equal(ta.length,1);assert.equal(tb.length,1);assert.notEqual(ta[0].id,tb[0].id);assert.equal(ta[0].name,'原共享标签');assert.equal(ta[0].color,'#1677ff');
 assert.equal(c.migrateCustomerTagOwnership(),false);assert.deepEqual(plain(c.tagCatalog.slice(0,2)),original);
 assert.equal(c.contactProfiles['wa:'+a].note,'客户1备注');assert.equal(c.contactProfiles['wa:'+a].messageCount,7);
 assert.equal(c.tagsMarkup().includes('从未绑定的旧标签'),false);
 const second=fixture();second.migrateCustomerTagOwnership();assert.equal(second.customerTagCatalog('wa:'+a)[0].id,ta[0].id);
});
test('客户选择、同名新建、改色改名、排序与删除均独立，切换后旧表单不能跨客户修改',()=>{
 const c=fixture();c.migrateCustomerTagOwnership();const one=c.customerTagCatalog('wa:'+a)[0],two=c.customerTagCatalog('wa:'+b)[0];
 one.name='客户1独立标签';one.color='#ff0000';
 c.selectedKey='wa:'+b;assert.equal(c.tagsMarkup().includes('客户1独立标签'),false);
 assert.equal(c.applyCustomerQuickChange({key:'wa:'+b,account},{type:'tag',id:one.id}),false);
 assert.equal(c.applyCustomerQuickChange({key:'wa:'+a,account},{type:'delete-tag',id:one.id}),false);
 assert.equal(c.applyCustomerQuickChange({key:'wa:'+b,account},{type:'create-tag',name:'客户1独立标签',color:'#00ff00'}),true);
 const before=plain(c.customerTagCatalog('wa:'+b));c.selectedKey='wa:'+a;
 c.applyCustomerQuickChange({key:'wa:'+a,account},{type:'create-tag',name:'排序第二项',color:'#abcdef'});
 const second=c.customerTagCatalog('wa:'+a)[1];c.moveTagCatalog(second.id,'up');
 assert.deepEqual(plain(c.customerTagCatalog('wa:'+b)),before);
 assert.equal(c.removeCustomTag(two.id),false);assert.equal(c.removeCustomTag(one.id),true);
 assert.ok(c.tagCatalog.some(tag=>tag.id===two.id));assert.equal(c.contactProfiles['wa:'+b].tagIds.includes(two.id),true);
 assert.equal(c.customerTagCatalog('wa:'+b).find(tag=>tag.name==='客户1独立标签').color,'#00ff00');
});
test('客户资料和客户独立标签实际入队、离线恢复、同步SQLite；第二客户端与管理台均恢复同一份资料',async t=>{
 const db=new Database(':memory:');t.after(()=>db.close());const store=createStore(db,'team'),admin=createAdminStore(db,'team',store);
 const scope=vm.createContext({});vm.runInContext(fs.readFileSync(path.join(extension,'sync-client.js'),'utf8'),scope);const {SyncClient}=scope.ShardXSync;
 let saved,offline=true;
 const request=async(route,body)=>{if(offline)throw Error('offline');return route.endsWith('/pull')?store.pull(account,body.since):store.push(account,body.changes);};
 let client=new SyncClient({save:async s=>{saved=plain(s);},request});
 const c=fixture();let staged;
 c.extensionRequest=message=>{staged=(async()=>{for(const ch of message.changes)await client.stage(ch.key,plain(ch.value),!!ch.deleted);})();return staged.then(()=>({ok:true}));};
 c.persistContactStore();await staged;
 assert.ok(Object.keys(saved.pending).some(key=>key.startsWith('contact:')));assert.ok(Object.values(saved.pending).some(v=>v.value.customerKey==='wa:'+a));
 await assert.rejects(client.sync(),/offline/);assert.ok(Object.keys(saved.pending).length);
 offline=false;client=new SyncClient({state:saved,save:async s=>{saved=plain(s);},request});await client.sync();
 const p1=admin.customer(account,a),p2=admin.customer(account,b);
 assert.equal(p1.profile.note,'客户1备注');assert.equal(p1.profile.intent,'高意向');assert.equal(p1.profile.source,'来源1');assert.equal(p1.profile.important,true);assert.equal(p1.profile.messageCount,7);
 assert.equal(p1.tags[0].customerKey,'wa:'+a);assert.equal(p2.tags[0].customerKey,'wa:'+b);assert.notEqual(p1.tags[0].id,p2.tags[0].id);
 c.updateCurrentContactStats(Array.from({length:5},()=>({})),true);await staged;await client.sync();
 const afterStats=admin.customer(account,a);
 assert.equal(afterStats.profile.messageCount,5);assert.ok(afterStats.profile.lastContactAt>0);
 assert.equal(afterStats.profile.note,p1.profile.note);assert.equal(admin.customer(account,b).profile.note,p2.profile.note);
 assert.deepEqual(admin.customers(account).customers.find(c=>c.chatId===a).tags.map(t=>t.id),p1.tags.map(t=>t.id));
 const second=new SyncClient({save:async()=>{},request});await second.sync();const restored=plain(second.snapshot().records);
 assert.deepEqual(restored['contact:'+a],plain(afterStats.profile));assert.deepEqual(restored['tag:'+p1.tags[0].id],plain(p1.tags[0]));
 assert.equal(admin.customer('10002@c.us',a).tags.length,0);assert.equal(createAdminStore(db,'other',createStore(db,'other')).customer(account,a).tags.length,0);
});
test('后台标签库只显示当前客户的已选及未选标签；拒绝改归属，跨客户错误引用不显示或命中搜索',()=>{
 const db=new Database(':memory:');try{
  const store=createStore(db,'team'),admin=createAdminStore(db,'team',store);
  store.push(account,[{key:'tag:only-a',baseRevision:0,value:{name:'客户1专属内容',customerKey:'wa:'+a,color:'#123456'}},{key:'tag:only-b',baseRevision:0,value:{name:'客户2独立未选',customerKey:'wa:'+b,color:'#abcdef'}},{key:'contact:'+a,baseRevision:0,value:{name:'客户1',tagIds:['only-a']}},{key:'contact:'+b,baseRevision:0,value:{name:'客户2',tagIds:['only-a']}}]);
  store.backup(account,b,'客户2',[{id:'m',direction:'incoming',text:'客户2消息'}],Date.now());
  assert.deepEqual(admin.customer(account,a).tags.map(t=>t.id),['only-a']);assert.deepEqual(admin.customer(account,b).tags,[]);
  assert.deepEqual(admin.customer(account,b).availableTags.map(t=>t.id),['only-b']);
  assert.equal(admin.customers(account,{query:'客户1专属内容'}).total,1);assert.equal(store.chats(account,'',{query:'客户1专属内容'}).total,0);
  const record=store.pull(account,0).records.find(r=>r.key==='tag:only-a');
  assert.throws(()=>store.push(account,[{key:record.key,baseRevision:record.revision,value:{name:'挪到乙',customerKey:'wa:'+b}}]),/不能移到其他客户/);
  assert.equal(admin.customer(account,a).tags[0].name,'客户1专属内容');
 }finally{db.close();}
});

test('客户业务字段全量同步后可读取，零值/关闭开关不丢失，目录使用最新资料时间而非旧聊天时间',()=>{
 const db=new Database(':memory:');try{
  const store=createStore(db,'team'),admin=createAdminStore(db,'team',store);
  const c=fixture();c.DEFAULT_CONTACT_DISPLAY_CONFIG={showTags:true,showNote:true,showStage:true,showIntent:true,showSource:true,showStats:true,showImportant:true,floatingEnabled:true};
  for(const name of ['cleanConversationTitle','normalizePhoneIdentity','normalizeContactKeyPart','normalizeContactDisplayConfig','personalCustomerFields','normalizeContactProfiles'])vm.runInContext(production(name),c);
  const raw={name:'完整客户',nameKey:'完整客户索引',note:'保留多行备注\n第二行',stage:'跟进中',source:'官网来源',intent:'高意向',important:false,lastContactAt:1700000000000,messageCount:0,tagIds:['own'],updatedAt:1700000001000,displayConfig:{showTags:false,showNote:false,showStage:true,showIntent:false,showSource:true,showStats:false,showImportant:true,floatingEnabled:false}};
  const normalized=plain(c.normalizeContactProfiles({['wa:'+a]:raw})['wa:'+a]);
  store.push(account,[{key:'contact:'+a,baseRevision:0,value:normalized},{key:'tag:own',baseRevision:0,value:{name:'本人标签',customerKey:'wa:'+a,color:'#112233',order:0,custom:false}}]);
  store.backup(account,a,'完整客户',[{id:'m',direction:'incoming',text:'正文'}],1);
  db.prepare('UPDATE chat_conversations SET updated_at=1000 WHERE workspace=? AND account=? AND chat=?').run('team',account,a);
  db.prepare('UPDATE customer_records SET updated_at=2000 WHERE workspace=? AND account=? AND record_key=?').run('team',account,'contact:'+a);
  const detail=admin.customer(account,a),list=admin.customers(account).customers[0];
  assert.deepEqual(detail.profile,normalized);assert.equal(detail.profile.messageCount,0);assert.equal(detail.profile.displayConfig.showNote,false);assert.equal(detail.profile.note,raw.note);assert.equal(detail.backupMessageCount,1);
  assert.equal(list.latestUpdatedAt,2000);assert.equal(list.updatedAt,1000);assert.equal(list.profileUpdatedAt,2000);assert.equal(list.note,raw.note);assert.equal(list.tags[0].color,'#112233');assert.equal(list.tags[0].order,0);assert.equal(list.tags[0].custom,false);
  const other=admin.customer('10002@c.us',a);assert.deepEqual(other.profile,{});assert.deepEqual(other.tags,[]);assert.equal(other.backupMessageCount,0);
 }finally{db.close();}
});
