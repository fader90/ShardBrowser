import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import vm from "node:vm";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {webcrypto} from "node:crypto";
import {fileURLToPath} from "node:url";

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const extension=path.resolve(root,"../shardx-web-assistant-local");

test("同一套插件连两套真实服务：AI提示词跟随Docker热配置，客户/聊天走B且数据隔离",async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),"niuniu-two-services-"));
  const children=[];
  t.after(async()=>{
    await Promise.all(children.map(async child=>{if(child.exitCode===null){const done=once(child,"exit");child.kill();await done;}}));
    fs.rmSync(directory,{recursive:true,force:true});
  });
  const upstreamCalls=[];
  const upstream=http.createServer(async(req,res)=>{
    let raw="";for await(const part of req)raw+=part;
    const body=JSON.parse(raw);upstreamCalls.push(body);
    res.setHeader("Content-Type","application/json");res.end(JSON.stringify({choices:[{message:{content:req.url.includes("/translate/")?"Hola fixture":"AI personal result"}}]}));
  });
  await new Promise(resolve=>upstream.listen(0,"127.0.0.1",resolve));
  t.after(()=>new Promise(resolve=>upstream.close(resolve)));
  const upstreamUrl=`http://127.0.0.1:${upstream.address().port}`;
  async function service(name){
    const listener=http.createServer();await new Promise(resolve=>listener.listen(0,"127.0.0.1",resolve));const port=listener.address().port;await new Promise(resolve=>listener.close(resolve));
    const config=path.join(directory,`${name}.json`);
    fs.writeFileSync(config,JSON.stringify({ai:{apiFormat:"openai-chat",rolePrompt:"SERVER DEFAULT ROLE",replyPrompt:"SERVER DEFAULT REPLY",model:"test-model"},translationService:{provider:"zhipu",fallbackOrder:[],zhipuModel:"GLM-4-Flash"},backup:{enabled:true,autoBackup:true,includeText:true},secrets:{OPENAI_API_KEY:"SAMPLE-key",OPENAI_CHAT_URL:upstreamUrl+"/ai",ZHIPU_API_KEY:"SAMPLE-zhipu",ZHIPU_API_BASE_URL:upstreamUrl+"/translate"}}));
    const token=`SAMPLE-${name}-independent-service-token-1234567890`;
    const child=spawn(process.execPath,["server.js"],{cwd:root,env:{...process.env,PORT:String(port),DB_PATH:path.join(directory,`${name}.sqlite`),CACHE_API_TOKEN:token,BACKUP_ADMIN_TOKEN:token,RUNTIME_CONFIG_PATH:config,WORKSPACE_ID:name},stdio:"ignore"});
    children.push(child);
    const url=`http://127.0.0.1:${port}`;
    for(let i=0;i<100;i++){try{if((await fetch(url+"/health")).ok)return {url,token};}catch{}await new Promise(resolve=>setTimeout(resolve,20));}
    throw Error("temporary service did not start");
  }
  const [a,b]=await Promise.all([service("A"),service("B")]);
  const values={aiConfig:{requestMode:"docker",aiDockerUrl:a.url,aiDockerToken:a.token,apiFormat:"openai-chat",cacheEnabled:false,remoteCacheEnabled:false},"shardx.sync.connection.v1":{enabled:true,url:b.url,token:b.token},"shardx.webAssistant.translationServiceConfig.v1":{requestMode:"docker",dockerUrl:a.url,dockerToken:a.token},"shardx.webAssistant.aiCacheReset.v1":{completed:true}};
  const calls=[];
  const context=vm.createContext({URL,URLSearchParams,TextEncoder,crypto:webcrypto,performance,AbortSignal,AbortController,Blob,setTimeout,clearTimeout,
    chrome:{runtime:{getManifest:()=>({version:"1.7.34",host_permissions:["http://127.0.0.1/*"]}),onMessage:{addListener(){}}},storage:{local:{get(key,callback){const result=typeof key==="string"?{[key]:values[key]}:{...key,...values};callback?.(result);return Promise.resolve(result);},set(change,callback){Object.assign(values,change);callback?.();return Promise.resolve();}}}},
    fetch:async(url,options)=>{calls.push({url,auth:options.headers.Authorization});return fetch(url,options);},
  });
  for(const file of ["deployment-settings.js","sync-client.js","sync-background.js","background.js","connection-status.js"])vm.runInContext(fs.readFileSync(path.join(extension,file),"utf8"),context);
  const translated=await context.translateRouted({text:"你好",source:"zh-CN",target:"es",accountId:"10001@c.us",cache:{enabled:false}});
  assert.equal(translated,"Hola fixture");
  const ai=await context.runAiOperation({...values.aiConfig,accountId:"10001@c.us",personalPreferences:{rolePrompt:"PERSONAL ROLE",replyPrompt:"PERSONAL REPLY",temperature:0.7}},"generate","CONTEXT","test input",undefined,"reply",{targetLanguage:"es"});
  assert.equal(ai,"AI personal result");
  const aiCall=upstreamCalls.find(body=>body.model==="test-model");
  assert.ok(aiCall);assert.match(JSON.stringify(aiCall),/SERVER DEFAULT ROLE/);assert.match(JSON.stringify(aiCall),/SERVER DEFAULT REPLY/);assert.doesNotMatch(JSON.stringify(aiCall),/PERSONAL ROLE|PERSONAL REPLY/);
  const connection=await context.syncConnection();
  await context.syncFetch(connection,"/v1/sync/push",{accountId:"10001@c.us",changes:[{key:"contact:20001@c.us",baseRevision:0,value:{name:"SAMPLE customer",note:"sample"}}]});
  await context.syncFetch(connection,"/v1/chats/backup",{accountId:"10001@c.us",chatId:"20001@c.us",name:"SAMPLE customer",capturedAt:Date.now(),messages:[{id:"sample-message",direction:"incoming",text:"SAMPLE chat",time:"12:00"}]});
  const snapshot=await context.connectionSnapshot({accountId:"10001@c.us",backup:{enabled:true,autoBackup:true}});
  assert.ok(snapshot.connections.every(route=>route.status==="ok"));
  for(const service of [a,b]) {
    const response=await fetch(service.url+"/admin/api/connections",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+service.token},body:"{}"});
    const report=await response.json();
    assert.equal(report.reports.length,1,"healthy probes must also reach each service's admin report store");
    assert.equal(typeof report.reports[0].clientId,"string");
    assert.ok(report.reports[0].connections.every(route=>route.status==="ok"));
  }

  assert.equal(snapshot.connections[0].url,a.url);assert.equal(snapshot.connections[1].url,a.url);assert.equal(snapshot.connections[2].url,b.url);
  assert.ok(calls.filter(call=>/\/v1\/(translate|ai\/)/.test(call.url)).every(call=>call.url.startsWith(a.url+"/") && call.auth==="Bearer "+a.token));
  assert.ok(calls.filter(call=>/\/v1\/(sync|chats)\//.test(call.url)).every(call=>call.url.startsWith(b.url+"/") && call.auth==="Bearer "+b.token));
  const firstClient=values["niuniu.connection.clientId.v1"];
  assert.equal(typeof firstClient,"string");
  const reportCalls=calls.filter(call=>call.url.endsWith("/v1/connections/report")).length;
  await context.connectionSnapshot({accountId:"10001@c.us",backup:{enabled:true,autoBackup:true}});
  assert.equal(calls.filter(call=>call.url.endsWith("/v1/connections/report")).length,reportCalls,"status refresh must not spam an already acknowledged report");
  assert.equal(values["niuniu.connection.clientId.v1"],firstClient);
  const overview=async service=>fetch(service.url+"/admin/api/overview",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+service.token},body:"{}"}).then(response=>response.json());
  const [empty,saved]=await Promise.all([overview(a),overview(b)]);
  assert.equal(empty.customerCount,0);assert.equal(empty.messageCount,0);assert.equal(saved.customerCount,1);assert.equal(saved.messageCount,1);
});
