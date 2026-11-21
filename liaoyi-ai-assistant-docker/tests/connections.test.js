import test from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import {createConnectionReports} from "../connections.js";
import {createRuntimeConfig,validateConfig} from "../runtime-config.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("连接报告按账号与设备隔离，记录本地翻译与远程资料/聊天且不存令牌",()=>{
  const db=new Database(":memory:");
  try {
    const store=createConnectionReports(db,"test");
    const input={accountId:"10001@c.us",clientId:"test-device",extensionVersion:"1.7.32",connections:[
      {key:"translation",mode:"docker",url:"http://10.0.0.10:8999",status:"ok",token:"never-store-this",checkedAt:Date.now()},
      {key:"ai",mode:"docker",url:"http://10.0.0.10:8999",status:"error",error:"network"},
      {key:"sync",mode:"docker",url:"https://remote.example",status:"ok"},
    ],backup:{enabled:true,autoBackup:true}};
    store.save(input);
    const report=store.list("10001@c.us").reports[0];
    assert.equal(report.connections[0].location,"local");
    assert.equal(report.connections[2].location,"remote");
    assert.equal(report.backup.autoBackup,true);assert.equal(report.stale,false);
    assert.doesNotMatch(JSON.stringify(report),/never-store-this|"token"/);
    assert.throws(()=>store.save({...input,clientId:{}}),/clientId/);
    assert.throws(()=>store.save({...input,connections:[null,...input.connections.slice(1)]}),/connections/);
    assert.equal(store.list("10002@c.us").reports.length,0);
    store.save({...input,clientId:"second-device",backup:{enabled:false}});
    assert.equal(store.list().reports.length,2);
    assert.equal(createConnectionReports(db,"other").list().reports.length,0);
    db.prepare("UPDATE connection_reports_v1 SET updated_at=1").run();
    assert.equal(store.list().reports[0].stale,true);
    assert.throws(()=>store.save({...input,connections:[...input.connections.slice(0,2),{...input.connections[2],url:"https://user:pass@remote.example"}]}),/格式无效/);
  } finally {db.close();}
});

test("底部翻译字段归入普通翻译，旧AI字段兼容迁移且新配置优先",()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"niuniu-input-config-"));
  const file=path.join(dir,"runtime.json");
  try {
    fs.writeFileSync(file,JSON.stringify({ai:{inputTranslationMode:"off",inputPrimaryLanguage:"zh-CN"},translation:{inputSecondaryLanguage:"es"}}));
    const runtime=createRuntimeConfig(file,{});
    const effective=runtime.effective();
    assert.equal(effective.config.translation.inputTranslationMode,"off");
    assert.ok(effective.managed.translation.includes("inputTranslationMode"));
    assert.equal(effective.managed.ai.includes("inputTranslationMode"),false);
    assert.equal(runtime.editable().config.ai.inputTranslationMode,undefined);
    validateConfig({translation:{inputTranslationMode:"manual",inputTertiaryLanguage:"same-as-first"}});
    runtime.saveEditable({translation:{inputTranslationMode:"manual"}});
    assert.equal(runtime.effective().config.translation.inputTranslationMode,"manual");
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test("三套Docker地址可分别保存、热读取，管理状态只返回地址与令牌是否配置",()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"niuniu-routes-settings-")),file=path.join(dir,"runtime.json");
  fs.writeFileSync(file,"{}");
  try{
    const runtime=createRuntimeConfig(file,{});
    const token="SAMPLE-private-route-token-1234567890";
    const result=runtime.saveSecrets({TRANSLATION_DOCKER_URL:"http://10.0.0.10:8999",TRANSLATION_DOCKER_TOKEN:token,AI_DOCKER_URL:"http://10.0.0.10:8999",AI_DOCKER_TOKEN:token,SYNC_DOCKER_URL:"https://remote.example",SYNC_DOCKER_TOKEN:token});
    assert.equal(result.addresses.TRANSLATION_DOCKER_URL,"http://10.0.0.10:8999");
    assert.equal(result.addresses.SYNC_DOCKER_URL,"https://remote.example");
    assert.equal(result.configured.SYNC_DOCKER_TOKEN,true);
    assert.doesNotMatch(JSON.stringify(result),new RegExp(token));
    const settings=runtime.connectionSettings();
    assert.equal(settings.routes.ai.token,token);
    assert.equal(settings.routes.sync.url,"https://remote.example");
    runtime.saveSecrets({SYNC_DOCKER_URL:"https://new.example"});
    assert.notEqual(runtime.connectionSettings().version,settings.version);
    assert.throws(()=>runtime.saveSecrets({SYNC_DOCKER_URL:"http://user:pass@example.test"}));
    assert.throws(()=>runtime.saveSecrets({SYNC_DOCKER_TOKEN:"short"}));
    assert.throws(()=>runtime.saveSecrets({AI_DOCKER_URL:"https://example.test/path"}));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test("Docker配置的上下文、提示词、缓存和备份策略始终以热配置为准",()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"niuniu-hot-ai-policy-")),file=path.join(dir,"runtime.json");
 fs.writeFileSync(file,JSON.stringify({ai:{rolePrompt:"server",contextMessageCount:20,cacheEnabled:false},backup:{enabled:true,includeText:true}}));
 try{
  const effective=createRuntimeConfig(file,{}).effective({ai:{rolePrompt:"stale personal role",contextMessageCount:0,cacheEnabled:true},backup:{enabled:false,includeText:false}});
  assert.equal(effective.config.ai.rolePrompt,"server");assert.equal(effective.config.ai.contextMessageCount,20);assert.equal(effective.config.ai.cacheEnabled,false);
  assert.equal(effective.config.backup.enabled,true);assert.equal(effective.config.backup.includeText,true);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test("单服务只填统一地址便生成三套连接；其他地址不继承本服务令牌",()=>{
 const token="SAMPLE-shared-server-token-1234567890";
 const runtime=createRuntimeConfig("",{DOCKER_SERVICE_URL:"http://10.0.0.10:8999/",CACHE_API_TOKEN:token});
 const settings=runtime.connectionSettings();
 assert.deepEqual(Object.keys(settings.routes),["translation","ai","sync"]);
 assert.ok(Object.values(settings.routes).every(route=>route.url==="http://10.0.0.10:8999" && route.token===token));
 const status=runtime.secretStatus();
 assert.equal(status.addresses.SYNC_DOCKER_URL,"http://10.0.0.10:8999");
 assert.equal(status.configured.SYNC_DOCKER_TOKEN,true);assert.doesNotMatch(JSON.stringify(status),new RegExp(token));
 const mixed=createRuntimeConfig("",{DOCKER_SERVICE_URL:"http://10.0.0.10:8999",CACHE_API_TOKEN:token,SYNC_DOCKER_URL:"https://remote.example"}).connectionSettings();
 assert.equal(mixed.routes.translation.token,token);assert.equal(mixed.routes.sync.url,"https://remote.example");assert.equal(mixed.routes.sync.token,undefined);
 const remote=createRuntimeConfig("",{DOCKER_SERVICE_URL:"https://remote.example",CACHE_API_TOKEN:token,DOCKER_SERVICE_TOKEN:"SAMPLE-other-service-token-1234567890"}).connectionSettings();
 assert.equal(remote.routes.ai.token,"SAMPLE-other-service-token-1234567890");
});

test("连接报告兼容Chrome四段插件版本，仍拒绝格式错误的版本",()=>{
 const db=new Database(":memory:");
 try {
  const reports=createConnectionReports(db,"mode-b");
  const input={accountId:"10001@c.us",clientId:"four-part-version",extensionVersion:"1.7.93.2",connections:[
   {key:"translation",mode:"docker",url:"http://192.168.9.22:18999",status:"ok"},
   {key:"ai",mode:"docker",url:"http://192.168.9.22:18999",status:"ok"},
   {key:"sync",mode:"docker",url:"https://fjniu.88honpay.com",status:"ok"}],backup:{enabled:true}};
  for(const version of ["1.7.93","1.7.93.2","1.7.93.3"]){reports.save({...input,extensionVersion:version});assert.equal(reports.list().reports[0].extensionVersion,version);}
  for(const version of ["1.7","1.7.93.2.1","v1.7.93","1.7.93.2\n",{}])assert.throws(()=>reports.save({...input,extensionVersion:version}),/extensionVersion/);
 }finally{db.close();}
});
