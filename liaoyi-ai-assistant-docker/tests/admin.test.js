import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import Database from "better-sqlite3";
import {createStore} from "../store.js";
import {createAdminStore} from "../admin-store.js";

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const account="10001@c.us",otherAccount="10002@c.us",chat="20001@c.us";
const message=(id,text)=>({id,text,direction:"incoming",time:"12:00",originalText:"输入原文",translations:[{label:"译文",text:"你好"}],attachments:[]});
function fixture(t) {
  const db=new Database(":memory:");t.after(()=>db.close());
  const store=createStore(db,"team-a");
  return {db,store,admin:createAdminStore(db,"team-a",store)};
}
test("管理视图列出工作空间所有账号，号码检索、客户资料与标签对应正确",t=>{
  const {db,store,admin}=fixture(t),now=Date.now();
  store.backup(account,chat,"客户甲",[message("m1","账号甲正文")],now);
  store.backup(otherAccount,chat,"同号客户乙",[message("m1","账号乙正文"),message("m2","第二条")],now);
  store.push(account,[{key:"contact:"+chat,baseRevision:0,value:{name:"客户甲",note:"长期跟进",tagIds:["priority"]}},{key:"tag:priority",baseRevision:0,value:{name:"重点客户"}}]);
  createStore(db,"team-b").backup("90001@c.us",chat,"另一团队",[message("m1","隔离消息")],now);
  const overview=admin.overview();
  assert.equal(overview.accountCount,2);assert.equal(overview.conversationCount,2);assert.equal(overview.messageCount,3);assert.equal(overview.workspace,"team-a");
  assert.deepEqual(admin.accounts().accounts.map(a=>a.accountId),[account,otherAccount]);
  assert.equal(admin.accounts({query:"+10 (001)"}).accounts[0].accountId,account);
  assert.equal(admin.accounts({query:"同号客户乙"}).accounts[0].accountId,otherAccount);
  assert.equal(admin.accounts({query:"90001"}).total,0);
  assert.equal(admin.chats(account).chats[0].chatId,chat);
  assert.equal(admin.customers(account).customers[0].note,"长期跟进");
  assert.equal(admin.customers(otherAccount).customers[0].note,"");
  const result=admin.messages(account,chat);
  assert.equal(result.accountId,account);assert.equal(result.messages[0].text,"账号甲正文");
  assert.equal(result.customer.profile.note,"长期跟进");assert.equal(result.customer.tags[0].name,"重点客户");assert.equal(result.customer.tags[0].id,"priority");
  assert.equal(admin.messages(otherAccount,chat).messages[0].text,"账号乙正文");
  assert.equal(result.customer.association.status,"linked");
  assert.equal(admin.messages(otherAccount,chat).customer.association.status,"backup-only");
  assert.equal(admin.messages("90001@c.us",chat).total,0);
  assert.equal(admin.accounts({query:"' OR 1=1 --"}).total,0);
  assert.throws(()=>admin.accounts({query:[]}),/查询参数/);
  assert.throws(()=>admin.messages("invalid",chat),/JID/);
});

test("账号分页无遗漏，包含仅同步客户资料但尚无聊天备份的账号",t=>{
  const {store,admin}=fixture(t);
  for(let i=0;i<105;i++)store.push(`${30000+i}@c.us`,[{key:"contact:"+chat,baseRevision:0,value:{name:"资料客户"}}]);
  const first=admin.accounts(),second=admin.accounts({after:first.cursor});
  assert.equal(first.accounts.length,100);assert.equal(first.hasMore,true);assert.equal(second.accounts.length,5);assert.equal(second.hasMore,false);
  assert.equal(new Set([...first.accounts,...second.accounts].map(a=>a.accountId)).size,105);
  assert.equal(first.accounts[0].conversationCount,0);assert.equal(first.accounts[0].customerCount,1);
});

test("客户/聊天关系由同工作空间、同账号、同JID三元组决定，不按重名合并",t=>{
  const {store,admin}=fixture(t),now=Date.now();
  const sameJid="20002@c.us",profileOnly="20003@c.us",backupOnly="20005@c.us",deleted="20004@c.us";
  store.backup(account,sameJid,"旧聊天名",[message("a1","正文甲")],now);
  store.backup(account,backupOnly,"仅聊天客户",[message("bo1","仅聊天正文")],now);
  store.backup(account,deleted,"已移除资料的聊天",[message("d1","历史聊天仍在")],now);
  store.backup(otherAccount,sameJid,"客户乙",[message("b1","正文乙")],now);
  store.push(account,[
    {key:"contact:"+sameJid,baseRevision:0,value:{name:"新资料名",note:"账号甲资料",stage:"跟进中",tagIds:["tag-a"]}},
    {key:"contact:"+profileOnly,baseRevision:0,value:{name:"仅资料客户",note:"尚未备份聊天"}},
    {key:"tag:tag-a",baseRevision:0,value:{name:"甲账号标签"}},
  ]);
  store.push(otherAccount,[{key:"contact:"+sameJid,baseRevision:0,value:{name:"客户乙",note:"账号乙私有资料"}}]);
  store.push(account,[{key:"contact:"+deleted,baseRevision:0,value:{name:"已删除客户"}}]);
  store.push(account,[{key:"contact:"+deleted,baseRevision:4,value:{},deleted:true}]);
  const all=admin.customers(account);
  const linked=all.customers.find(c=>c.chatId===sameJid),onlyProfile=all.customers.find(c=>c.chatId===profileOnly),onlyBackup=all.customers.find(c=>c.chatId===backupOnly),removed=all.customers.find(c=>c.chatId===deleted);
  assert.equal(linked.associationStatus,"linked");assert.equal(linked.nameMismatch,true);assert.equal(linked.backupName,"旧聊天名");assert.equal(linked.profileName,"新资料名");
  assert.equal(onlyProfile.associationStatus,"profile-only");assert.equal(onlyProfile.messageCount,0);
  assert.equal(onlyBackup.associationStatus,"backup-only");assert.equal(removed.associationStatus,"profile-deleted");assert.equal(removed.messageCount,1);
  assert.equal(admin.customers(account,{kind:"name-mismatch"}).total,1);
  assert.equal(admin.customers(account,{query:"账号乙资料"}).total,0);
  assert.equal(admin.customers(otherAccount,{query:"账号乙资料"}).total,0);
  assert.equal(admin.customers(otherAccount,{query:"客户乙"}).customers[0].chatId,sameJid);
  assert.equal(admin.customer(otherAccount,sameJid).profile.note,"账号乙私有资料");
  assert.equal(admin.customers(account,{query:"仅资料"}).customers[0].hasBackup,false);
});

test("真实 HTTP 管理入口：静态页面、独立鉴权、全部账号浏览、只读查询与旧接口回归",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"shardx-admin-")),file=path.join(dir,"db.sqlite");
  const db=new Database(file),store=createStore(db,"team-a");
  store.backup(account,chat,"测试客户",Array.from({length:100},(_,i)=>message("m"+i,"正文"+i)),Date.now());
  store.backup(account,chat,"测试客户",[message("m100","正文100"),message("m101","正文101")],Date.now());
  store.backup(otherAccount,chat,"另一个账号的客户",[message("m0","另一账号")],Date.now());
  createStore(db,"team-b").backup("90001@c.us",chat,"隔离客户",[message("m1","其他工作空间")],Date.now());db.close();
  const listener=net.createServer();await new Promise(r=>listener.listen(0,"127.0.0.1",r));const port=listener.address().port;await new Promise(r=>listener.close(r));
  const token="test-only-plugin-token-1234567890",adminToken="test-only-admin-token-1234567890";
  const child=spawn(process.execPath,["server.js"],{cwd:root,env:{...process.env,PORT:String(port),DB_PATH:file,WORKSPACE_ID:"team-a",CACHE_API_TOKEN:token,BACKUP_ADMIN_TOKEN:adminToken,RUNTIME_CONFIG_PATH:"",RUNTIME_MODEL_CONFIG_PATH:""},stdio:"ignore"});
  t.after(async()=>{if(child.exitCode===null){const ended=once(child,"exit");child.kill("SIGTERM");await ended;}fs.rmSync(dir,{recursive:true,force:true});});
  const url="http://127.0.0.1:"+port;
  for(let i=0;i<100;i++){try{if((await fetch(url+"/health")).ok)break;}catch{}await new Promise(r=>setTimeout(r,30));}
  const post=async(route,body={},auth=adminToken)=>{const response=await fetch(url+route,{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+auth},body:JSON.stringify(body)});return {status:response.status,data:await response.json(),headers:response.headers};};
  const health=await (await fetch(url+"/health")).json();
  assert.equal(health.service,"niuniu-gateway");
  assert.equal(health.version,JSON.parse(fs.readFileSync(path.join(root,"package.json"),"utf8")).version);
  const html=await fetch(url+"/admin/");assert.equal(html.status,200);assert.match(html.headers.get("content-type"),/text\/html/);assert.match(html.headers.get("content-security-policy"),/frame-ancestors 'none'/);
  const content=await html.text();assert.match(content,/客户资料中心/);assert.ok(!content.includes(adminToken));assert.ok(!content.includes("正文0"));
  for(const asset of ["admin.js","admin.css"]){const res=await fetch(url+"/admin/"+asset);assert.equal(res.status,200);assert.ok((await res.text()).length>100);}
  assert.equal((await fetch(url+"/admin",{redirect:"manual"})).status,302);
  assert.equal((await fetch(url+"/",{redirect:"manual"})).headers.get("location"),"/admin/");
  assert.equal((await post("/admin/api/accounts",{},"wrong")).status,401);
  assert.equal((await post("/admin/api/accounts",{},token)).status,401);
  const overview=await post("/admin/api/overview");assert.equal(overview.data.accountCount,2);assert.equal(overview.data.messageCount,103);assert.equal(overview.headers.get("access-control-allow-origin"),null);
  assert.equal((await post("/admin/api/accounts")).data.total,2);
  assert.equal((await post("/admin/api/chats",{accountId:account})).data.chats[0].chatId,chat);
  assert.equal((await post("/admin/api/customers",{accountId:account})).data.customers[0].associationStatus,"backup-only");
  let page=await post("/admin/api/messages",{accountId:account,chatId:chat});assert.equal(page.data.messages.length,100);assert.equal(page.data.hasMore,true);
  page=await post("/admin/api/messages",{accountId:account,chatId:chat,after:page.data.cursor});assert.equal(page.data.messages.length,2);
  assert.equal((await post("/admin/api/messages",{accountId:otherAccount,chatId:chat})).data.messages[0].text,"另一账号");
  assert.equal((await post("/admin/api/messages",{accountId:"90001@c.us",chatId:chat})).data.total,0);
  assert.equal((await post("/admin/api/messages",{accountId:account,chatId:chat,query:"正文101"})).data.total,1);
  assert.equal((await post("/admin/api/messages",{accountId:account,chatId:chat,after:-1})).status,400);
  assert.equal((await post("/admin/api/accounts",null)).status,400);
  assert.equal((await post("/admin/api/delete",{})).status,404);
  assert.equal((await post("/v1/chats/list",{accountId:account},token)).data.total,1);
  assert.equal((await post("/v1/chats/list",{accountId:account},adminToken)).status,401);
});
