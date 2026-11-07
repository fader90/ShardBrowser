import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import Database from "better-sqlite3";
import {CONFIG_FIELDS,createRuntimeConfig,validateConfig,resolveAiPrompt} from "../runtime-config.js";
import {translateText} from "../translation.js";

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
function directory(t, cleanup = true) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"shardx-hot-settings-"));
  if(cleanup)t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;
}
function atomic(file,value) {fs.writeFileSync(file+".next",typeof value==="string"?value:JSON.stringify(value));fs.renameSync(file+".next",file);}

test("all上下文与默认缓存开关接受热更新，角色与回复模板按任务组合且保留JSON回复契约",t=>{
  const file=path.join(directory(t),"runtime.json"),example=JSON.parse(fs.readFileSync(path.join(root,"config/runtime.example.json"),"utf8"));
  validateConfig({ai:{contextMessageCount:"all",cacheEnabled:true,remoteCacheEnabled:true}});
  for(const invalid of ["ALL","everything",-1,101,1.5])assert.throws(()=>validateConfig({ai:{contextMessageCount:invalid}}));
  atomic(file,{ai:{contextMessageCount:10}});const runtime=createRuntimeConfig(file,{}),before=runtime.effective();
  atomic(file,{ai:example.ai});const after=runtime.effective();
  assert.equal(after.config.ai.contextMessageCount,"all");assert.equal(after.config.ai.cacheEnabled,true);assert.equal(after.config.ai.remoteCacheEnabled,true);assert.equal(after.stale,false);assert.notEqual(after.version,before.version);
  const result=resolveAiPrompt({task:"reply",taskContext:{targetLanguage:"西班牙语"},contextPrompt:'同一账号客户上下文\n只输出JSON：{"suggestions":[{"chinese":"释义","translation":"reply","direction":"angle"}]}'},after.config.ai);
  assert.ok(result.includes('"suggestions"'));assert.ok(result.includes('"translation"'));assert.ok(result.includes("西班牙语"));assert.ok(!result.includes("{{targetLanguage}}"));assert.ok(result.includes("【方案 A（直接权威型）】"));
});

test("中文注释覆盖全部业务字段，JSON合法且说明不下发、不成为受管字段或改变版本",t=>{
  const example=JSON.parse(fs.readFileSync(path.join(root,"config/runtime.example.json"),"utf8"));
  validateConfig(example);
  assert.equal(example.secrets.GOOGLE_CLOUD_TTS_BASE_URL,undefined,"示例不使用遮蔽默认地址的空占位");
  for(const [section,schema] of Object.entries(CONFIG_FIELDS))for(const key of Object.keys(schema))assert.equal(typeof example._comments[section+"."+key],"string",section+"."+key);
  const dir=directory(t),file=path.join(dir,"runtime.json");atomic(file,example);
  const runtime=createRuntimeConfig(file,{}),before=runtime.effective();
  assert.equal(before.stale,false);assert.equal(JSON.stringify(before).includes("_comments"),false);
  assert.equal(JSON.stringify(before).includes(example._comments.global),false);
  example._comments.global="修改中文说明不会改变业务版本";atomic(file,example);
  assert.equal(runtime.effective().version,before.version);
  atomic(file,{...example,ai:{...example.ai,temperature:0.5}});
  assert.notEqual(runtime.effective().version,before.version);
  for(const value of [[],"字符串",{x:1},{"bad/path":"注释"}])assert.throws(()=>validateConfig({_comments:value}));
  assert.throws(()=>validateConfig({ai:{_comments:"不接受任意区内字段"}}));
  if(fs.existsSync(path.join(root,"config/runtime.json"))){
    const current=JSON.parse(fs.readFileSync(path.join(root,"config/runtime.json"),"utf8"));validateConfig(current);
  }
});

test("Groq与智谱Key/基础地址下一请求热更新，提供商模型生效且不泄露服务端设置",async t=>{
  const dir=directory(t),file=path.join(dir,"runtime.json"),calls=[];
  const runtime=createRuntimeConfig(file,{});
  const request=async(url,options)=>{calls.push({url,auth:options.headers.Authorization,body:JSON.parse(options.body)});return {ok:true,json:async()=>({choices:[{message:{content:"测试译文"}}]})};};
  for(const [provider,prefix] of [["groq","GROQ"],["zhipu","ZHIPU"]]){
    for(let i=1;i<=2;i++){
      atomic(file,{translationService:{provider,[provider+"Model"]:"test-model-"+i},secrets:{[prefix+"_API_KEY"]:"test-key-"+i,[prefix+"_API_BASE_URL"]:"https://example.test/route-"+i+"/"}});
      const effective=runtime.effective();
      assert.equal(await translateText({text:"Hola",source:"es",target:"zh-CN"},effective.config,runtime,()=>{},request),"测试译文");
      assert.equal(calls.at(-1).url,`https://example.test/route-${i}/chat/completions`);
      assert.equal(calls.at(-1).auth,"Bearer test-key-"+i);assert.equal(calls.at(-1).body.model,"test-model-"+i);
      assert.ok(!JSON.stringify(effective).includes("test-key-"));assert.ok(!JSON.stringify(effective).includes("example.test"));
    }
  }
  for(const url of ["javascript:alert(1)","https://u:p@example.test/","https://example.test/?key=hidden","https://example.test/#fragment"])
    assert.throws(()=>validateConfig({secrets:{GROQ_API_BASE_URL:url}}));
  validateConfig({secrets:{OPENAI_RESPONSES_URL:"https://example.test/responses?api-version=test"}});
  atomic(file,{secrets:{ZHIPU_API_BASE_URL:""}});
  assert.equal(runtime.secret("ZHIPU_API_BASE_URL","https://fallback.test"),"");
});

test("缓存TTL、容量和模型原子替换后不重启生效，错误值保留有效快照，裁剪不影响永久资料",async t=>{
  const dir=directory(t,false),envFile=path.join(dir,"runtime.env"),jsonFile=path.join(dir,"runtime.json"),dbFile=path.join(dir,"cache.db");
  atomic(jsonFile,{});
  const env=(days,limit,model="test-model-one")=>`# 中文注释\nCACHE_DEFAULT_TTL_DAYS=${days}\nCACHE_MAX_ENTRIES_PER_NAMESPACE=${limit}\nOPENAI_DEFAULT_TEXT_MODEL=${model}\n`;
  atomic(envFile,env(2,1100));
  const listener=http.createServer();await new Promise(r=>listener.listen(0,"127.0.0.1",r));const port=listener.address().port;await new Promise(r=>listener.close(r));
  const token="test-only-hot-configuration-1234567890";
  const child=spawn(process.execPath,["server.js"],{cwd:root,env:{...process.env,PORT:String(port),CACHE_API_TOKEN:token,BACKUP_ADMIN_TOKEN:token,DB_PATH:dbFile,WORKSPACE_ID:"hot-test",RUNTIME_CONFIG_PATH:jsonFile,RUNTIME_MODEL_CONFIG_PATH:envFile},stdio:["ignore","pipe","pipe"]});
  let logs="";child.stdout.on("data",data=>logs+=data);child.stderr.on("data",data=>logs+=data);
  t.after(async()=>{if(child.exitCode===null){const ended=once(child,"exit");child.kill("SIGTERM");await ended;}fs.rmSync(dir,{recursive:true,force:true});});
  const url="http://127.0.0.1:"+port;
  for(let i=0;i<100;i++){try{if((await fetch(url+"/health")).ok)break;}catch{}if(child.exitCode!==null)throw Error("服务启动失败 "+logs);await new Promise(r=>setTimeout(r,30));}
  const post=async(route,body={})=>{const response=await fetch(url+route,{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify(body)});const result=await response.json();assert.equal(response.status,200,JSON.stringify(result));return result;};
  const status=()=>post("/v1/service/status");
  assert.equal((await status()).cachePolicy.CACHE_DEFAULT_TTL_DAYS,2);
  const observer=new Database(dbFile,{readonly:true});t.after(()=>observer.close());
  const entry=i=>({key:"text:"+i.toString(16).padStart(64,"0"),value:"test-only-cache"});
  for(let i=0;i<1005;i+=100)await post("/v1/cache/set",{namespace:"hot-cache",entries:Array.from({length:Math.min(100,1005-i)},(_,j)=>entry(i+j))});
  assert.equal(observer.prepare("SELECT COUNT(*) AS n FROM cache_entries WHERE namespace='hot-cache'").get().n,1005);
  const lifespan=key=>observer.prepare("SELECT expires_at-created_at AS ttl FROM cache_entries WHERE namespace='hot-cache' AND cache_key=?").get(key)?.ttl;
  assert.equal(lifespan(entry(0).key),2*86400000);
  await post("/v1/sync/push",{accountId:"10001@c.us",changes:[{key:"contact:20001@c.us",baseRevision:0,value:{name:"测试客户",note:"永久资料"}}]});
  await post("/v1/chats/backup",{accountId:"10001@c.us",chatId:"20001@c.us",capturedAt:Date.now(),messages:[{id:"native-test",direction:"incoming",text:"永久聊天"}]});
  atomic(envFile,env(3,1000,'"test-model-two" # 模型中文注释'));
  await post("/v1/cache/set",{namespace:"hot-cache",entries:[entry(1005)]});
  let result=await status();
  assert.equal(result.defaultModels["openai-chat"].text,"test-model-two");assert.equal(result.runtimeEnv.stale,false);
  assert.equal(observer.prepare("SELECT COUNT(*) AS n FROM cache_entries WHERE namespace='hot-cache'").get().n,1000);
  assert.equal(lifespan(entry(1005).key),3*86400000);
  assert.equal(lifespan(entry(1004).key),2*86400000,"热改TTL不追溯改写旧缓存");
  for(const bad of [env(0,1000,"bad-model"),env(3,999,"bad-model"),env(3.5,1000,"bad-model"),env(3,1000,'"quote-not-closed')]){
    atomic(envFile,bad);result=await status();
    assert.equal(result.runtimeEnv.stale,true);assert.equal(result.cachePolicy.CACHE_DEFAULT_TTL_DAYS,3);assert.equal(result.cachePolicy.CACHE_MAX_ENTRIES_PER_NAMESPACE,1000);assert.equal(result.defaultModels["openai-chat"].text,"test-model-two");
  }
  atomic(envFile,env(4,1100,"test-model-three"));
  result=await status();assert.equal(result.runtimeEnv.stale,false);assert.equal(result.cachePolicy.CACHE_DEFAULT_TTL_DAYS,4);
  atomic(envFile,env(4,1100,"test-model-three")+'UNRELATED_SECRET="unclosed-but-not-hot\n');
  result=await status();assert.equal(result.runtimeEnv.stale,false);assert.equal(result.defaultModels["openai-chat"].text,"test-model-three");
  fs.renameSync(envFile,envFile+".missing");assert.equal((await status()).runtimeEnv.stale,true);
  fs.renameSync(envFile+".missing",envFile);assert.equal((await status()).runtimeEnv.stale,false);
  await post("/v1/cache/set",{namespace:"hot-cache",entries:[entry(1006)],ttlSeconds:120});assert.equal(lifespan(entry(1006).key),120000,"请求显式TTL仍优先");
  assert.equal((await post("/v1/sync/pull",{accountId:"10001@c.us"})).records[0].value.note,"永久资料");
  assert.equal((await post("/v1/chats/messages",{accountId:"10001@c.us",chatId:"20001@c.us"})).messages[0].text,"永久聊天");
  assert.ok(!logs.includes(token));
});
