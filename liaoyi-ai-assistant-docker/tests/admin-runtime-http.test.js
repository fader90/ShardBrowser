import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import http from "node:http";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test("8787系统配置接口读取并保存业务热配置，不返回secrets",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"niuniu-admin-runtime-http-")),runtimePath=path.join(dir,"runtime.json"),modelPath=path.join(dir,".env"),dbPath=path.join(dir,"db.sqlite");
  fs.writeFileSync(runtimePath,JSON.stringify({_comments:{"ai.temperature":"测试说明"},secrets:{OPENAI_API_KEY:"server-only"},ai:{temperature:0.4},backup:{autoBackup:true,intervalSeconds:5}},null,2));
  fs.writeFileSync(modelPath,"OPENAI_DEFAULT_TEXT_MODEL=test-default\nOPENAI_FALLBACK_TEXT_MODEL=test-fallback\nCACHE_DEFAULT_TTL_DAYS=15\nCACHE_MAX_ENTRIES_PER_NAMESPACE=100000\n");
  const listener=net.createServer();await new Promise(resolve=>listener.listen(0,"127.0.0.1",resolve));const port=listener.address().port;await new Promise(resolve=>listener.close(resolve));
  const token="test-only-admin-runtime-token-1234567890";
  const child=spawn(process.execPath,["server.js"],{cwd:root,env:{...process.env,PORT:String(port),DB_PATH:dbPath,WORKSPACE_ID:"runtime-test",CACHE_API_TOKEN:token,BACKUP_ADMIN_TOKEN:token,RUNTIME_CONFIG_PATH:runtimePath,RUNTIME_MODEL_CONFIG_PATH:modelPath},stdio:"ignore"});
  t.after(async()=>{if(child.exitCode===null){const ended=once(child,"exit");child.kill("SIGTERM");await ended;}fs.rmSync(dir,{recursive:true,force:true});});
  const url="http://127.0.0.1:"+port;
  for(let i=0;i<100;i++){try{if((await fetch(url+"/health")).ok)break;}catch{}await new Promise(resolve=>setTimeout(resolve,30));}
  const post=async body=>{const res=await fetch(url+"/admin/api/runtime-config",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify(body)});return {status:res.status,data:await res.json()};};
  const report={accountId:'10001@c.us',clientId:'SAMPLE-device',extensionVersion:'1.7.32',backup:{enabled:true,autoBackup:true},connections:[{key:'translation',mode:'docker',url:'http://10.0.0.10:8999',status:'ok'},{key:'ai',mode:'docker',url:'http://10.0.0.10:8999',status:'ok'},{key:'sync',mode:'docker',url:'https://remote.example',status:'ok'}]};
  const reportRes=await fetch(url+'/v1/connections/report',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(report)});assert.equal(reportRes.status,200);
  const reportRead=await fetch(url+'/admin/api/connections',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:'{}'});const reportData=await reportRead.json();assert.equal(reportData.reports.length,1);assert.equal(reportData.reports[0].connections[2].location,'remote');assert.doesNotMatch(JSON.stringify(reportData),new RegExp(token));
  const initial=await post({});assert.equal(initial.status,200);assert.equal(initial.data.config.secrets,undefined);assert.equal(initial.data.config.ai.temperature,0.4);
  assert.ok(initial.data.defaults.ai.rolePrompt);assert.equal(initial.data.defaults.ai.ttsSpeakingRate,1);
  assert.equal(initial.data.defaults.backup.enabled,true);assert.equal(initial.data.defaults.backup.autoBackup,true);
  assert.equal(initial.data.defaults.backup.batchSize,50);
  for(const [key,value] of Object.entries(initial.data.defaults.backup))if(key.startsWith('include'))assert.equal(value,true,key);
  assert.equal(initial.data.config.backup.enabled,undefined);
  const saved=await post({config:{ai:{temperature:0.2},backup:{autoBackup:true,intervalSeconds:5}}});assert.equal(saved.status,200);assert.equal(saved.data.config.ai.temperature,0.2);
  const raw=JSON.parse(fs.readFileSync(runtimePath,"utf8"));assert.equal(raw.secrets.OPENAI_API_KEY,"server-only");assert.equal(raw._comments["ai.temperature"],"测试说明");assert.equal(raw.ai.temperature,0.2);
  const modelRead=await (async()=>{const res=await fetch(url+"/admin/api/model-config",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:"{}"});return {status:res.status,data:await res.json()};})();assert.equal(modelRead.status,200);assert.equal(modelRead.data.config.OPENAI_DEFAULT_TEXT_MODEL,"test-default");
  const modelSave=await (async()=>{const res=await fetch(url+"/admin/api/model-config",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify({config:{OPENAI_DEFAULT_TEXT_MODEL:"test-updated",CACHE_DEFAULT_TTL_DAYS:7}})});return {status:res.status,data:await res.json()};})();assert.equal(modelSave.status,200);assert.equal(modelSave.data.config.OPENAI_DEFAULT_TEXT_MODEL,"test-updated");assert.match(fs.readFileSync(modelPath,"utf8"),/OPENAI_DEFAULT_TEXT_MODEL=test-updated/);
  const secretStatus=await (async()=>{const res=await fetch(url+"/admin/api/secrets",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:"{}"});return {status:res.status,data:await res.json()};})();assert.equal(secretStatus.status,200);assert.equal(secretStatus.data.overridden.OPENAI_API_KEY,true);assert.equal(JSON.stringify(secretStatus.data).includes("server-only"),false);
  const secretSave=await (async()=>{const res=await fetch(url+"/admin/api/secrets",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify({config:{OPENAI_CHAT_URL:"https://example.test/v1"}})});return {status:res.status,data:await res.json()};})();assert.equal(secretSave.status,200);assert.equal(secretSave.data.overridden.OPENAI_CHAT_URL,true);assert.equal(secretSave.data.addresses.OPENAI_CHAT_URL,"https://example.test/v1");assert.equal(JSON.stringify(secretSave.data).includes("server-only"),false);
  const routePatch={TRANSLATION_DOCKER_URL:"http://10.0.0.10:8999",AI_DOCKER_URL:"http://10.0.0.10:8999",SYNC_DOCKER_URL:"https://remote.example",SYNC_DOCKER_TOKEN:"SAMPLE-new-remote-token-1234567890"};
  const routeSave=await fetch(url+"/admin/api/secrets",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify({config:routePatch})});const routeStatus=await routeSave.json();assert.equal(routeSave.status,200);assert.equal(routeStatus.addresses.SYNC_DOCKER_URL,"https://remote.example");assert.doesNotMatch(JSON.stringify(routeStatus),/SAMPLE-new-remote-token/);
  const routeRead=await fetch(url+"/v1/connections/settings",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:"{}"});const routeSettings=await routeRead.json();assert.equal(routeSettings.routes.sync.url,"https://remote.example");assert.equal(routeSettings.routes.sync.token,routePatch.SYNC_DOCKER_TOKEN);assert.equal(routeRead.headers.get("cache-control"),"no-store");
  for(const extensionVersion of ["1.7.93.2","1.7.93.3"]){
    const report=await fetch(url+"/v1/connections/report",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify({accountId:"10001@c.us",clientId:"mode-b-device",extensionVersion,connections:[{key:"translation",mode:"docker",url:"http://10.0.0.10:8999",status:"ok"},{key:"ai",mode:"docker",url:"http://10.0.0.10:8999",status:"ok"},{key:"sync",mode:"docker",url:"https://remote.example",status:"ok"}]})});
    assert.equal(report.status,200);assert.equal((await report.json()).received,true);
  }
  const connectionRead=await fetch(url+"/admin/api/connections",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:"{}"});
  const connectionStatus=await connectionRead.json();assert.equal(connectionRead.status,200);assert.equal(connectionStatus.reports[0].extensionVersion,"1.7.93.3");assert.equal(connectionStatus.configuredRoutes.sync.url,"https://remote.example");assert.equal(connectionStatus.configuredRoutes.sync.configured,true);assert.doesNotMatch(JSON.stringify(connectionStatus),/SAMPLE-new-remote-token|server-only/);
  const unauthorized=await fetch(url+"/v1/connections/settings",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});assert.equal(unauthorized.status,401);
  const secretClear=await (async()=>{const res=await fetch(url+"/admin/api/secrets",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify({config:{},clear:["OPENAI_CHAT_URL"]})});return {status:res.status,data:await res.json()};})();assert.equal(secretClear.status,200);assert.equal(secretClear.data.overridden.OPENAI_CHAT_URL,false);
  assert.equal((await post({config:{unknown:{value:true}}})).status,400);
  const upstream=http.createServer((req,res)=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:'Hola de prueba'}}]}));});
  await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>upstream.close(resolve)));
  const secretRes=await fetch(url+'/admin/api/secrets',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({config:{GROQ_API_KEY:'test-groq-key',GROQ_API_BASE_URL:'http://127.0.0.1:'+upstream.address().port}})});
  assert.equal(secretRes.status,200);
  await post({config:{translationService:{provider:'groq',fallbackOrder:[]}}});
  const testRes=await fetch(url+'/admin/api/translation-test',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({direction:'outgoing'})});
  const translated=await testRes.json();assert.equal(testRes.status,200);assert.equal(translated.text,'Hola de prueba');assert.equal(translated.source,'zh-CN');
  fs.writeFileSync(runtimePath,'{"secrets":{"GEMINI_API_KEY":"private-never-print",broken');
  const invalid=await post({});assert.equal(invalid.data.diagnostic.code,'INVALID_JSON');assert.doesNotMatch(JSON.stringify(invalid.data),/private-never-print/);
});
