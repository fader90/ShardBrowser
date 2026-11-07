import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import http from "node:http";
import vm from "node:vm";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { createStore, canonicalJid } from "../store.js";
import { createRuntimeConfig, validateConfig, resolveAiPrompt } from "../runtime-config.js";
import { translateText } from "../translation.js";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const extension = process.env.EXTENSION_TEST_PATH || path.resolve(root,"../shardx-web-assistant-local");
const scope = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(extension,"sync-client.js"),"utf8"),scope);
const {SyncClient} = scope.ShardXSync;
const account = "10001@c.us", contact = "contact:20001@c.us";
const data = {name:"模拟客户",note:"初始备注",stage:"新客户",tagIds:[]};
const copy = value=>JSON.parse(JSON.stringify(value));
function fixture(t) {
  const db = new Database(":memory:");
  t.after(()=>db.close());
  const store = createStore(db,"test-workspace");
  return {db,store};
}
function client(store, accountId = account) {
  let saved;
  const options = {
    save: async value=>{saved=copy(value);},
    request: async (route, body)=>route.endsWith("pull") ? store.pull(accountId,body.since) : store.push(accountId,copy(body.changes)),
  };
  return {engine:new SyncClient(options),restart:()=>new SyncClient({...options,state:copy(saved)}),options};
}

test("两个独立客户端恢复；新浏览器空状态不会覆盖远端；账号和workspace隔离",async t=>{
  const {db,store}=fixture(t), a=client(store), b=client(store);
  await a.engine.sync(); await a.engine.stage(contact,data); await a.engine.sync();
  assert.equal((await b.engine.sync()).records[contact].note,data.note);
  assert.equal(store.pull("10002@c.us").records.length,0);
  assert.equal(createStore(db,"other").pull(account).records.length,0);
  assert.equal(canonicalJid("10001:4@s.whatsapp.net"),account);
});
test("离线修改持久化，重启后重试成功",async t=>{
  const {store}=fixture(t), a=client(store);
  await a.engine.sync(); await a.engine.stage(contact,data);
  a.engine.request=async()=>{throw new Error("offline");};
  await assert.rejects(a.engine.sync(),/offline/);
  const restarted=a.restart();
  assert.equal(restarted.snapshot().pending,1);
  assert.equal((await restarted.sync()).pending,0);
  assert.equal(store.pull(account).records[0].value.note,data.note);
});
test("非重叠修改自动合并，同字段冲突保留双方且可选择远端",async t=>{
  const {store}=fixture(t), a=client(store), b=client(store);
  await a.engine.sync(); await a.engine.stage(contact,data); await a.engine.sync(); await b.engine.sync();
  await a.engine.stage(contact,{...data,note:"A的新备注"});
  await b.engine.stage(contact,{...data,stage:"已成交"});
  await a.engine.sync(); await b.engine.sync();
  await a.engine.sync();
  const merged=a.engine.snapshot().records[contact];
  assert.equal(merged.note,"A的新备注"); assert.equal(merged.stage,"已成交");
  await a.engine.stage(contact,{...merged,note:"A"});
  await b.engine.stage(contact,{...merged,note:"B"});
  await a.engine.sync();
  assert.equal((await b.engine.sync()).conflicts.length,1);
  assert.equal(b.engine.snapshot().records[contact].note,"B");
  await b.engine.resolve("remote");
  assert.equal((await b.engine.sync()).records[contact].note,"A");
});
test("墓碑可同步，删除缓存不会删除永久资料；无效批次回滚",async t=>{
  const {store,db}=fixture(t);
  const initial=store.push(account,[{key:contact,baseRevision:0,value:data}]).results[0].record;
  db.exec("CREATE TABLE cache_entries(value TEXT); INSERT INTO cache_entries VALUES('expire'); DELETE FROM cache_entries;");
  assert.equal(store.pull(account).records.length,1);
  assert.throws(()=>store.push(account,[{key:"tag:abc",baseRevision:0,value:{name:"a"}},{key:"unknown:x",baseRevision:0,value:{}}]));
  assert.equal(store.pull(account).records.length,1);
  store.push(account,[{key:contact,baseRevision:initial.revision,value:{},deleted:true}]);
  assert.equal(store.pull(account).records[0].deleted,true);
  assert.throws(()=>store.push(account,[{key:"settings:ai",baseRevision:0,value:{apiKey:"test-secret-never-synced"}}]));
});
test("永久数据库重新打开后资料仍可恢复",t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"shardx-persistent-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  let db=new Database(path.join(dir,"data.db")); createStore(db).push(account,[{key:contact,baseRevision:0,value:data}]); db.close();
  db=new Database(path.join(dir,"data.db")); assert.equal(createStore(db).pull(account).records[0].value.note,data.note);db.close();
});
test("热配置下一次读取生效；无效修改保留上一版本；密钥不回传",t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"shardx-config-")), file=path.join(dir,"runtime.json");
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(file,JSON.stringify({translation:{incomingTarget:"zh-CN"},secrets:{GEMINI_API_KEY:"test-only-secret"}}));
  const runtime=createRuntimeConfig(file,{});
  const initial=runtime.effective();
  assert.equal(runtime.secret("GEMINI_API_KEY"),"test-only-secret");
  assert.ok(!JSON.stringify(initial).includes("test-only-secret"));
  fs.writeFileSync(file,JSON.stringify({translation:{incomingTarget:"en"},ai:{contextMessageCount:20}}));
  assert.notEqual(runtime.effective().version,initial.version);
  fs.writeFileSync(file,JSON.stringify({translation:{incomingTarget:"invalid"}}));
  assert.equal(runtime.effective().config.translation.incomingTarget,"en");
  assert.equal(runtime.effective().stale,true);
  fs.writeFileSync(file,'{broken');
  assert.equal(runtime.effective().config.ai.contextMessageCount,20);
  fs.writeFileSync(file,JSON.stringify({ai:{provider:"openai-chat",prompt:"别名角色"}}));
  const alias=runtime.effective({ai:{apiFormat:"gemini",rolePrompt:"旧角色"}});
  assert.equal(alias.config.ai.apiFormat,"openai-chat");assert.equal(alias.config.ai.rolePrompt,"别名角色");
  assert.ok(alias.managed.ai.includes("apiFormat"));assert.ok(alias.managed.ai.includes("rolePrompt"));
  fs.writeFileSync(file,JSON.stringify({customer:{floatingEnabled:false}}));
  const hidden=runtime.effective({customer:{floatingEnabled:true}});
  assert.equal(hidden.config.customer.floatingEnabled,false);
  assert.ok(hidden.managed.customer.includes("floatingEnabled"));
  fs.writeFileSync(file,JSON.stringify({customer:{floatingEnabled:true}}));
  assert.equal(runtime.effective().config.customer.floatingEnabled,true);
});
test("Google 免费默认、分块和明确的付费兜底，不发送原文替代失败译文",async()=>{
  const calls=[];
  const request=async(url)=>{calls.push(url);return {ok:true,json:async()=>({sentences:[{trans:"你好"}]})};};
  const runtime={secret:()=>""};
  assert.equal(await translateText({text:"Hola",source:"es",target:"zh-CN"},{},runtime,()=>{throw Error("No AI");},request),"你好");
  assert.match(calls[0],/^https:\/\/translate.googleapis.com\//);
  await assert.rejects(translateText({text:"Hola",source:"es",target:"zh-CN"},{},runtime,()=>{},async()=>({ok:false})),/原文未发送/);
});

const chat = "20001@c.us";
const message = (id, extra = {}) => ({id,direction:"incoming",text:"Hola",...extra});
test("全库搜索：客户/标签/正文/原文/译文，字面特殊字符，分页及账号空间隔离",t=>{
  const {store,db}=fixture(t), now=Date.now();
  store.push(account,[{key:contact,baseRevision:0,value:{...data,note:"备注线索",tagIds:["tag-search"]}},{key:"tag:tag-search",baseRevision:0,value:{name:"长期跟进",color:"#168c68"}}]);
  store.backup(account,chat,"客户甲",[message("search-1",{text:"literal 100%_ ' OR 1=1 --",originalText:"输入原文关键词",translations:[{label:"译",text:"缓存中文译文"}],direction:"outgoing"}),message("search-2",{text:"第二条正文",translationText:"独立译文"})],now);
  for(const query of ["客户甲","20001","备注线索","长期跟进","原文关键词","缓存中文译文","独立译文","100%_","' OR 1=1 --"]) assert.equal(store.chats(account,"",{query}).total,1,query);
  assert.equal(store.chats(account,"",{query:"100%X"}).total,0);
  assert.equal(store.chats(account,"",{query:"+20 (001)"}).total,1);
  assert.equal(store.chats("99999@c.us","",{query:"+20 (001)"}).total,0);
  assert.equal(store.chats(account,"",{query:"tagIds"}).total,0);
  assert.match(store.chats(account,"",{query:"缓存中文译文"}).chats[0].preview,/译文：缓存中文译文/);
  assert.equal(store.messages(account,chat,0,{query:"缓存中文译文",direction:"outgoing"}).total,1);
  assert.equal(store.messages(account,chat,0,{query:"缓存中文译文",direction:"incoming"}).total,0);
  assert.equal(store.chats("99999@c.us","",{query:"中文"}).total,0);
  assert.equal(createStore(db,"other").chats(account,"",{query:"中文"}).total,0);
  assert.throws(()=>store.messages(account,chat,0,{direction:"invalid"}));
  assert.throws(()=>store.chats(account,"",{query:"x".repeat(301)}));
  for(let i=0;i<102;i++) store.backup(account,`${30000+i}@c.us`,"分页客户",[message("page-"+i,{text:"远程分页目标"})],now);
  const first=store.chats(account,"",{query:"分页目标"}),next=store.chats(account,first.cursor,{query:"分页目标"});
  assert.equal(first.total,102);assert.equal(first.chats.length,100);assert.equal(next.chats.length,2);
  assert.equal(new Set([...first.chats,...next.chats].map(chat=>chat.chatId)).size,102);
  for(let i=0;i<102;i++) store.backup(account,chat,"客户甲",[message("many-"+i,{originalText:"分页消息"})],now);
  const messages=store.messages(account,chat,0,{query:"分页消息"}),more=store.messages(account,chat,messages.cursor,{query:"分页消息"});
  assert.equal(messages.total,102);assert.equal(messages.messages.length,100);assert.equal(more.messages.length,2);
});

test("完整配置示例可验证，未知/无效参数被拒绝，样本与空提示词生效",()=>{
  const example=JSON.parse(fs.readFileSync(path.join(root,"config/runtime.example.json"),"utf8"));
  validateConfig(example);
  for(const value of [{ai:{unknown:true}},{ai:{temperature:3}},{ai:{contextMessageCount:1.5}},{ai:{targetLanguage:"auto"}},{ai:{inputTranslationMode:"bad"}},{ai:{samples:[{}]}},{ai:{maxOutputTokens:65536}},{customer:{showStats:1}},{translation:{cacheTtlDays:0}},{translation:{conversations:{"wa:20001@c.us":{wrong:true}}}},{secrets:{CACHE_API_TOKEN:"not-hot"}}])assert.throws(()=>validateConfig(value));
  validateConfig({ai:{contextMessageCount:0,rolePrompt:"",fallbackModel:"",samples:["参考表达"]},customer:{showStats:false}});
  validateConfig({customer:{floatingEnabled:false}});
  assert.throws(()=>validateConfig({customer:{floatingEnabled:"false"}}));
  const result=resolveAiPrompt({task:"reply",taskPrompt:"旧任务",rolePrompt:"旧角色",samples:["旧样本"]},{rolePrompt:"",replyPrompt:"新任务",samples:["新样本"]});
  assert.match(result,/新样本/);assert.doesNotMatch(result,/旧任务|旧角色|旧样本/);
});
test("聊天去重、保留译文、更新与撤回；旧快照不能覆盖新采集",t=>{
  const {store}=fixture(t), now=Date.now()-10000;
  const initial=message("native-1",{translations:[{label:"译",text:"你好"}],originalText:"你好"});
  assert.equal(store.backup(account,chat,"模拟客户",[initial],now).written,1);
  assert.equal(store.backup(account,chat,"模拟客户",[message("native-1")],now+1000).written,0);
  assert.equal(store.messages(account,chat).messages[0].translations[0].text,"你好");
  // Even an identical re-capture advances the watermark.
  store.backup(account,chat,"模拟客户",[message("native-1",{text:"过期编辑"})],now+500);
  assert.equal(store.messages(account,chat).messages[0].text,"Hola");
  store.backup(account,chat,"模拟客户",[message("native-1",{text:"Hola editado"})],now+2000);
  assert.equal(store.messages(account,chat).messages[0].translations,undefined);
  store.backup(account,chat,"模拟客户",[message("native-1",{isRevoked:true,text:"消息已撤回"})],now+3000);
  store.backup(account,chat,"模拟客户",[initial],now+4000);
  assert.equal(store.messages(account,chat).messages[0].isRevoked,true);
  assert.equal(store.chats(account).chats[0].messageCount,1);
});
test("聊天账号、会话和空间隔离，分页无遗漏，非法批次整体回滚",t=>{
  const {store,db}=fixture(t), now=Date.now();
  store.backup(account,chat,"分页客户",Array.from({length:100},(_,i)=>message("native-"+i)),now);
  store.backup(account,chat,"分页客户",[message("native-100")],now);
  const first=store.messages(account,chat), second=store.messages(account,chat,first.cursor);
  assert.equal(first.messages.length,100);assert.equal(first.hasMore,true);
  assert.equal(second.messages.length,1);assert.equal(second.hasMore,false);
  assert.equal(new Set([...first.messages,...second.messages].map(m=>m.id)).size,101);
  assert.equal(store.messages("10002@c.us",chat).messages.length,0);
  assert.equal(store.messages(account,"20002@c.us").messages.length,0);
  assert.equal(createStore(db,"another-workspace").chats(account).chats.length,0);
  assert.throws(()=>store.backup(account,chat,"",[message("rollback"),message("")],now));
  assert.equal(store.chats(account).chats[0].messageCount,101);
  assert.throws(()=>store.messages(account,chat,-1));
  for(let i=0;i<100;i++) store.backup(account,`${30000+i}@c.us`,"分页会话",[message("same-native-id")],now);
  const chats=store.chats(account), next=store.chats(account,chats.cursor);
  assert.equal(chats.chats.length,100);assert.equal(chats.hasMore,true);assert.equal(next.chats.length,1);
});
test("历史匹配只返回有消息的会话，规范化JID并保留跨账号读取标识",t=>{
  const {db,store}=fixture(t), other="10002@c.us", chat="20001@c.us";
  store.backup(other,chat,"旧账号会话",[message("archived-1",{text:"封号前内容"})],Date.now());
  store.backup(account,"120001@c.us","尾号重叠号码",[message("similar-phone")],Date.now());
  store.backup(account,"525512345678@c.us","格式化手机号",[message("formatted-phone")],Date.now());
  store.backup(account,"20002@lid","LID会话",[message("lid-1")],Date.now());
  store.backup(account,"20003@lid","有手机号的LID会话",[message("lid-phone")],Date.now());
  store.push(account,[{key:"contact:20003@lid",baseRevision:0,value:{name:"LID客户",phone:"+52 (55) 7654-3210"}}]);
  db.prepare("DELETE FROM chat_messages WHERE workspace=? AND account=? AND chat=?").run("test-workspace",account,"20002@lid");
  const byCanonical=store.lookupChats("20001@s.whatsapp.net");
  assert.equal(byCanonical.matches.length,1);
  assert.equal(byCanonical.matches[0].accountId,other);
  assert.equal(byCanonical.matches[0].chatId,chat);
  assert.equal(byCanonical.matches[0].messageCount,1);
  assert.equal(byCanonical.matches[0].phone,"20001");
  assert.equal(Object.hasOwn(byCanonical.matches[0],"profile"),false);
  assert.equal(store.lookupChats("20002@lid").matches.length,0);
  assert.equal(store.lookupChats("20001").matches[0].accountId,other);
  assert.deepEqual(store.lookupChats("20001").matches.map(item=>item.chatId),[chat]);
  assert.equal(store.lookupChats("+52 (55) 1234-5678").matches[0].chatId,"525512345678@c.us");
  assert.equal(store.lookupChats("+52 55 7654 3210").matches[0].chatId,"20003@lid");
  assert.equal(store.lookupChats("76543210").matches.length,0,"部分手机号不得匹配 LID 客户");
  store.push(account,[{key:"contact:525512345678@c.us",baseRevision:0,value:{phone:"+52 55 0000 0000"}}]);
  assert.equal(store.lookupChats("525500000000").matches.length,0,"错误资料手机号不能覆盖真实会话手机号");
  assert.equal(store.lookupChats("525512345678").matches[0].phone,"525512345678");
  const lid=store.pull(account).records.find(item=>item.key==="contact:20003@lid");
  store.push(account,[{key:lid.key,baseRevision:lid.revision,value:{name:"旧插件更新备注",note:"不认识phone字段"}}]);
  assert.equal(store.lookupChats("525576543210").matches[0].chatId,"20003@lid","旧插件省略字段不能擦除手机号关联");
  assert.equal(createStore(db,"other-workspace").lookupChats("20001").matches.length,0);
});
test("聊天数据库重开可恢复，清理缓存不删除备份",t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"shardx-chat-persist-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  let db=new Database(path.join(dir,"data.db"));
  createStore(db).backup(account,chat,"模拟客户",[message("native-persist")],Date.now());db.close();
  db=new Database(path.join(dir,"data.db"));t.after(()=>db.close());
  db.exec("CREATE TABLE cache_entries(value TEXT); INSERT INTO cache_entries VALUES('x'); DELETE FROM cache_entries;");
  assert.equal(createStore(db).messages(account,chat).messages[0].id,"native-persist");
});
test("备份和导出热配置校验，五类任务提示词替换，不重复旧提示词",()=>{
  assert.throws(()=>validateConfig({backup:{batchSize:0}}));
  assert.throws(()=>validateConfig({backup:{autoBackup:"true"}}));
  assert.throws(()=>validateConfig({session:{includeRevoked:"false"}}));
  assert.throws(()=>validateConfig({session:{direction:"invalid"}}));
  assert.throws(()=>validateConfig({session:{fields:{text:"false"}}}));
  validateConfig({session:{fields:{text:true}},backup:{batchSize:100,intervalSeconds:5}});
  for (const task of ["reply","translation","understanding","composer","voice"]) {
    const body={task,prompt:"旧拼接提示词",taskPrompt:"旧任务",rolePrompt:"旧角色",taskContext:{sourceLanguage:"西班牙语",targetLanguage:"简体中文"},contextPrompt:"客户上下文"};
    const resolved=resolveAiPrompt(body,{rolePrompt:"热更新角色",[task+"Prompt"]:"热更新任务 {{sourceLanguage}}→{{targetLanguage}}"});
    assert.equal(resolved,"热更新角色\n\n热更新任务 西班牙语→简体中文\n\n客户上下文");
  }
});

test("三组高频热配置通过同一配置接口实时返回新版本",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"shardx-hot-client-config-"));
  const listener=net.createServer();await new Promise(resolve=>listener.listen(0,"127.0.0.1",resolve));const port=listener.address().port;await new Promise(resolve=>listener.close(resolve));
  const token="test-only-hot-config-token-1234567890",runtimeFile=path.join(dir,"runtime.json"),modelFile=path.join(dir,".env");
  fs.writeFileSync(runtimeFile,JSON.stringify({translationService:{provider:"google",fallbackOrder:["zhipu","groq"]},ai:{cacheEnabled:true,remoteCacheEnabled:true,cacheTtlDays:9}}));
  fs.writeFileSync(modelFile,"GEMINI_DEFAULT_TEXT_MODEL=hot-model-one\nGEMINI_DEFAULT_VOICE_MODEL=hot-voice-one\nGEMINI_FALLBACK_TEXT_MODEL=hot-fallback-one\nGEMINI_FALLBACK_VOICE_MODEL=hot-fallback-voice-one\nCACHE_DEFAULT_TTL_DAYS=7\nCACHE_MAX_ENTRIES_PER_NAMESPACE=7000\n");
  const child=spawn(process.execPath,["server.js"],{cwd:root,env:{...process.env,PORT:String(port),DB_PATH:path.join(dir,"data.db"),CACHE_API_TOKEN:token,RUNTIME_CONFIG_PATH:runtimeFile,RUNTIME_MODEL_CONFIG_PATH:modelFile},stdio:"ignore"});
  t.after(async()=>{child.kill("SIGTERM");await new Promise(resolve=>child.once("exit",resolve));fs.rmSync(dir,{recursive:true,force:true});});
  const url="http://127.0.0.1:"+port;
  for(let i=0;i<100;i++){try{if((await fetch(url+"/health")).ok)break;}catch{}await new Promise(resolve=>setTimeout(resolve,30));}
  const post=async body=>{const response=await fetch(url+"/v1/config",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify(body)});assert.equal(response.status,200);return response.json();};
  const first=await post({accountId:"10001@c.us"});
  assert.equal(first.modelConfig.effectiveAi.model,"hot-model-one");assert.equal(first.modelConfig.effectiveAi.fallbackModel,"hot-fallback-one");assert.equal(first.modelConfig.effectiveAi.cacheTtlDays,9);
  assert.equal(first.modelConfig.cachePolicy.CACHE_DEFAULT_TTL_DAYS,7);assert.equal(first.modelConfig.cachePolicy.CACHE_MAX_ENTRIES_PER_NAMESPACE,7000);
  assert.equal(first.config.translationService.provider,"google");assert.deepEqual(first.config.translationService.fallbackOrder,["zhipu","groq"]);
  const firstVersion=first.modelConfig.version;
  fs.writeFileSync(modelFile,"GEMINI_DEFAULT_TEXT_MODEL=hot-model-two\nGEMINI_DEFAULT_VOICE_MODEL=hot-voice-two\nGEMINI_FALLBACK_TEXT_MODEL=hot-fallback-two\nGEMINI_FALLBACK_VOICE_MODEL=hot-fallback-voice-two\nCACHE_DEFAULT_TTL_DAYS=11\nCACHE_MAX_ENTRIES_PER_NAMESPACE=8000\n");
  fs.writeFileSync(runtimeFile,JSON.stringify({translationService:{provider:"zhipu",fallbackOrder:["groq","gemini"]},ai:{cacheEnabled:false,remoteCacheEnabled:false,cacheTtlDays:13}}));
  const second=await post({accountId:"10001@c.us"});
  assert.equal(second.modelConfig.effectiveAi.model,"hot-model-two");assert.equal(second.modelConfig.effectiveAi.fallbackModel,"hot-fallback-two");assert.equal(second.modelConfig.effectiveAi.cacheTtlDays,13);
  assert.equal(second.modelConfig.cachePolicy.CACHE_DEFAULT_TTL_DAYS,11);assert.equal(second.modelConfig.cachePolicy.CACHE_MAX_ENTRIES_PER_NAMESPACE,8000);
  assert.equal(second.config.ai.cacheEnabled,false);assert.equal(second.config.ai.remoteCacheEnabled,false);
  assert.equal(second.config.translationService.provider,"zhipu");assert.deepEqual(second.config.translationService.fallbackOrder,["groq","gemini"]);
  assert.notEqual(second.modelConfig.version,firstVersion);
});

test("真实 HTTP 服务：鉴权、恢复、revision冲突、配置及缓存兼容",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"shardx-http-"));
  const listener=net.createServer();await new Promise(r=>listener.listen(0,"127.0.0.1",r));const port=listener.address().port;await new Promise(r=>listener.close(r));
  const token="test-only-not-a-production-token-0001", file=path.join(dir,"runtime.json");
  fs.writeFileSync(file,JSON.stringify({translationService:{provider:"google",fallbackOrder:[]},secrets:{GEMINI_API_KEY:"fake-only-test-key"}}));
  const child=spawn(process.execPath,["server.js"],{cwd:root,env:{...process.env,PORT:String(port),DB_PATH:path.join(dir,"data.db"),CACHE_API_TOKEN:token,RUNTIME_CONFIG_PATH:file},stdio:"ignore"});
  t.after(async()=>{child.kill("SIGTERM");await new Promise(r=>child.once("exit",r));fs.rmSync(dir,{recursive:true,force:true});});
  const url="http://127.0.0.1:"+port;
  for(let i=0;i<100;i++){try{if((await fetch(url+"/health")).ok)break;}catch{}await new Promise(r=>setTimeout(r,30));}
  const post=async(route,body,auth=token)=>{const r=await fetch(url+route,{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+auth},body:JSON.stringify(body)});return {status:r.status,...await r.json()};};
  assert.equal((await post("/v1/sync/pull",{accountId:account},"wrong")).status,401);
  assert.equal((await post("/v1/sync/pull",{accountId:"wa-wordmark"})).status,400);
  const put=await post("/v1/sync/push",{accountId:account,changes:[{key:contact,baseRevision:0,value:data}]});
  assert.equal(put.status,200);
  assert.equal((await post("/v1/sync/pull",{accountId:account})).records[0].value.note,data.note);
  assert.equal((await post("/v1/sync/push",{accountId:account,changes:[{key:contact,baseRevision:0,value:data}]})).results[0].conflict,true);
  const config=await post("/v1/config",{accountId:account});
  assert.ok(config.configured.gemini);assert.ok(!JSON.stringify(config).includes("fake-only-test-key"));
  const cacheKey="text:"+"a".repeat(64);
  assert.equal((await post("/v1/cache/set",{namespace:"test",entries:[{key:cacheKey,value:"b"}]})).status,200);
  assert.equal((await post("/v1/cache/get",{namespace:"test",keys:[cacheKey]})).entries[cacheKey],"b");
  await post("/v1/cache/clear",{namespace:"test"});
  assert.equal((await post("/v1/sync/pull",{accountId:account})).records.length,1);
  const bad=await post("/v1/sync/push",{accountId:account,changes:[{key:"settings:translation",baseRevision:0,value:{incomingTarget:"not-a-language"}}]});
  assert.equal(bad.status,400);
  let received,authorization;
  const upstream=http.createServer(async(req,res)=>{
    let raw="";for await(const chunk of req)raw+=chunk;
    received=JSON.parse(raw);authorization=req.headers.authorization;
    res.setHeader("Content-Type","application/json");
    if(req.url.endsWith("/interactions"))return res.end(JSON.stringify({output_audio:{data:Buffer.from([0x52,0x49,0x46,0x46,0,0,0,0,0x57,0x41,0x56,0x45,0x66,0x6d,0x74,0x20]).toString("base64")}}));
    res.end(JSON.stringify({choices:[{message:{content:"模拟AI结果"}}]}));
  });
  await new Promise(r=>upstream.listen(0,"127.0.0.1",r));
  t.after(()=>new Promise(r=>upstream.close(r)));
  const providerUrl="http://127.0.0.1:"+upstream.address().port+"/chat";
  let hot={ai:{apiFormat:"openai-chat",model:"test-model-one",rolePrompt:"服务器热提示词",temperature:0.4,contextMessageCount:20,cacheEnabled:true},secrets:{OPENAI_API_KEY:"test-key-first",OPENAI_CHAT_URL:providerUrl}};
  fs.writeFileSync(file,JSON.stringify(hot));
  let ai=await post("/v1/ai/generate",{accountId:account,provider:"gemini",prompt:"操作提示词",text:"虚构输入",temperature:1.9,personalPreferences:{model:"stale-model",rolePrompt:"旧个人角色",contextMessageCount:0,cacheEnabled:false}});
  assert.equal(ai.status,200);assert.equal(ai.text,"模拟AI结果");
  assert.equal(received.model,"test-model-one");assert.equal(received.temperature,0.4);assert.equal(authorization,"Bearer test-key-first");
  assert.match(received.messages[0].content,/服务器热提示词/);assert.doesNotMatch(received.messages[0].content,/旧个人角色/);
  assert.equal((await post("/v1/config",{accountId:account})).config.ai.contextMessageCount,20);
  hot.ai.model="test-model-two";hot.secrets.OPENAI_API_KEY="test-key-second";
  fs.writeFileSync(file,JSON.stringify(hot));
  ai=await post("/v1/ai/generate",{accountId:account,provider:"gemini",prompt:"操作",text:"虚构输入"});
  assert.equal(ai.status,200);assert.equal(received.model,"test-model-two");assert.equal(authorization,"Bearer test-key-second");
  assert.ok(!JSON.stringify(await post("/v1/config",{accountId:account})).includes("test-key-second"));
  for(const task of ["reply","translation","understanding","composer","voice"]) {
    hot.ai[task+"Prompt"]=`远程${task} {{targetLanguage}}`;
    fs.writeFileSync(file,JSON.stringify(hot));
    ai=await post("/v1/ai/generate",{accountId:account,provider:"gemini",text:"模拟正文",task,taskPrompt:"浏览器旧提示词",rolePrompt:"旧角色",personalPreferences:{rolePrompt:"旧个人角色",[task+"Prompt"]:"旧个人任务"},taskContext:{targetLanguage:"简体中文"},contextPrompt:"模拟上下文"});
    assert.equal(ai.status,200);
    assert.equal(received.messages[0].content,`服务器热提示词\n\n远程${task} 简体中文\n\n模拟上下文`);
  }
  const ttsWav=Buffer.from([0x52,0x49,0x46,0x46,0,0,0,0,0x57,0x41,0x56,0x45,0x66,0x6d,0x74,0x20]).toString("base64");
  hot={ai:{ttsProvider:"gemini",ttsModel:"gemini-3.8-flash-tts",ttsVoice:"Kore",ttsStyle:"clear and friendly"},secrets:{GEMINI_API_KEY:"tts-key",GEMINI_API_BASE_URL:providerUrl}};
  fs.writeFileSync(file,JSON.stringify(hot));
  const tts=await post("/v1/tts/generate",{accountId:account,ttsProvider:"gemini",text:"Hola, prueba de voz"});
  assert.equal(tts.status,200);assert.equal(tts.mime,"audio/wav");assert.equal(tts.base64,ttsWav);
  assert.equal(received.model,"gemini-3.8-flash-tts");assert.equal(received.input[0].content[0].text,"Hola, prueba de voz");
  assert.equal(received.response_format.mime_type,"audio/wav");assert.equal(received.generation_config.speech_config[0].voice,"Kore");
  const backup={accountId:account,chatId:chat,name:"模拟客户",capturedAt:Date.now(),messages:[message("http-native",{originalText:"测试原文",translations:[{label:"译",text:"你好"}]})]};
  assert.equal((await post("/v1/chats/backup",backup,"wrong")).status,401);
  assert.equal((await post("/v1/chats/backup",backup)).written,1);
  assert.equal((await post("/v1/chats/backup",backup)).written,0);
  assert.equal((await post("/v1/chats/list",{accountId:account})).chats[0].messageCount,1);
  const historyMatch=await post("/v1/chats/lookup",{query:chat});
  assert.equal(historyMatch.matches[0].accountId,account);assert.equal(historyMatch.matches[0].chatId,chat);
  assert.equal(historyMatch.matches[0].messageCount,1);assert.equal(Object.hasOwn(historyMatch.matches[0],"profile"),false);
  assert.equal((await post("/v1/chats/messages",{accountId:"10002@c.us",chatId:chat})).messages.length,0);
  hot.backup={enabled:false};fs.writeFileSync(file,JSON.stringify(hot));
  assert.equal((await post("/v1/chats/backup",backup)).status,409);
  assert.equal((await post("/v1/chats/messages",{accountId:account,chatId:chat})).messages.length,1);
  hot.backup={enabled:true,includeOriginal:false,includeTranslations:false};fs.writeFileSync(file,JSON.stringify(hot));
  backup.messages[0].id="filtered-native";
  assert.equal((await post("/v1/chats/backup",backup)).written,1);
  const filtered=(await post("/v1/chats/messages",{accountId:account,chatId:chat})).messages.find(m=>m.id==="filtered-native");
  assert.equal(filtered.originalText,undefined);assert.equal(filtered.translations,undefined);
  // Account-saved legacy choices must not reduce the server capture policy, including direct HTTP callers.
  const selection=Object.fromEntries(["includeText","includeSender","includeTime","includeQuote","includeStatus","includeOriginal","includeTranslations","includeAiResults","includeAttachments"].map(key=>[key,false]));
  assert.equal((await post("/v1/sync/push",{accountId:account,changes:[{key:"settings:backup",baseRevision:0,value:selection}]})).status,200);
  hot.backup={};fs.writeFileSync(file,JSON.stringify(hot));
  backup.messages=[message("minimal-native",{sender:"测试客户",time:"12:00",quote:"不备份引用",status:"已读",operator:"测试",originalText:"不备份原文",translationText:"不备份译文",translations:[{label:"译",text:"不备份"}],contextNote:"不备份分析",replySuggestion:"不备份建议",attachments:[{type:"file",url:"https://example.test/file"}]})];
  assert.equal((await post("/v1/chats/backup",backup)).written,1);
  const minimal=(await post("/v1/chats/messages",{accountId:account,chatId:chat})).messages.find(m=>m.id==="minimal-native");
  assert.equal(minimal.text,"Hola");assert.equal(minimal.sender,"测试客户");assert.equal(minimal.originalText,"不备份原文");
  hot.backup={...selection,includeText:true};fs.writeFileSync(file,JSON.stringify(hot));
  backup.messages=[message("managed-native",{sender:"仍不备份发送人"})];
  assert.equal((await post("/v1/chats/backup",backup)).written,1);
  const managed=(await post("/v1/chats/messages",{accountId:account,chatId:chat})).messages.find(m=>m.id==="managed-native");
  assert.equal(managed.text,"Hola");assert.equal(managed.sender,undefined);
  await post("/v1/cache/clear",{namespace:"test"});
  assert.equal((await post("/v1/chats/messages",{accountId:account,chatId:chat})).messages.length,4);
});

test("实际部署允许个人导出筛选；备份策略只接受服务端配置",()=>{
  const file=path.join(root,"config/runtime.json");
  if(!fs.existsSync(file))return;
  const runtime=createRuntimeConfig(file,{}), effective=runtime.effective({backup:{includeText:false},session:{fields:{text:true,session:true}}});
  assert.equal(effective.stale,false);
  assert.ok(!effective.managed.backup.includes("includeText"));
  assert.ok(!effective.managed.session.includes("fields"));
  assert.equal(effective.config.backup.includeText,undefined);
  assert.equal(effective.config.session.fields.session,true);
});
