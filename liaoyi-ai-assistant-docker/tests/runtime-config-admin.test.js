import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {createRuntimeConfig, BACKUP_DEFAULTS, backupPolicy} from "../runtime-config.js";

test("空业务覆盖返回完整默认展示值，诊断不泄露损坏文件正文",()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"niuniu-defaults-")),file=path.join(dir,"runtime.json");
  try{
    fs.writeFileSync(file,"{}");
    const runtime=createRuntimeConfig(file,{});
    const view=runtime.editable();
    assert.equal(view.defaults.translation.floatingShowTime,true);
    assert.equal(view.defaults.translation.floatingTimeZone,"America/Mexico_City");
    assert.equal(view.defaults.translation.floatingFontSize,20);
    assert.equal(view.defaults.translation.floatingPosition,"chat-header");
    assert.equal(view.defaults.translationService.provider,"zhipu");
    assert.deepEqual(view.defaults.translationService.fallbackOrder,["groq","google","gemini"]);
    assert.equal(view.defaults.translationService.groqModel,"openai/gpt-oss-20b");
    assert.deepEqual(view.config.ai,{});assert.equal(view.defaults.ai.thinkingMode,"auto");
    assert.ok(view.defaults.ai.rolePrompt);assert.ok(view.defaults.ai.replyPrompt);
    assert.equal(view.defaults.ai.ttsSampleRate,24000);assert.equal(view.defaults.ai.model,undefined);
    fs.writeFileSync(file,'{"secrets":{"OPENAI_API_KEY":"secret-never-print",BROKEN');
    const invalid=runtime.editable();assert.equal(invalid.stale,true);assert.equal(invalid.diagnostic.code,"INVALID_JSON");
    assert.doesNotMatch(JSON.stringify(invalid),/secret-never-print/);
    fs.unlinkSync(file);assert.equal(runtime.editable().diagnostic.code,"ENOENT");
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test("空备份配置展示启用默认值且保存不改变继承，显式关闭保持有效",()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"niuniu-backup-defaults-")),file=path.join(dir,"runtime.json");
  try{
    fs.writeFileSync(file,JSON.stringify({backup:{}}));
    const runtime=createRuntimeConfig(file,{}),view=runtime.editable();
    assert.deepEqual(view.defaults.backup,BACKUP_DEFAULTS);
    assert.deepEqual(backupPolicy(runtime.effective().config),BACKUP_DEFAULTS);
    assert.deepEqual(view.config.backup,{});
    assert.deepEqual(runtime.effective().managed.backup,[]);
    runtime.saveEditable({...view.config,ai:{temperature:0.3}});
    assert.deepEqual(JSON.parse(fs.readFileSync(file,"utf8")).backup,{});
    const off=Object.fromEntries(Object.entries(BACKUP_DEFAULTS).filter(([,value])=>typeof value==="boolean").map(([key])=>[key,false]));
    runtime.saveEditable({...view.config,backup:off});
    assert.deepEqual(runtime.editable().config.backup,off);
    assert.deepEqual(backupPolicy(runtime.effective().config),{...BACKUP_DEFAULTS,...off});
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test("管理台运行配置只保存业务字段，保留注释和 secrets，热读取下一请求生效",()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"niuniu-runtime-admin-")),file=path.join(dir,"runtime.json");
  try{
    fs.writeFileSync(file,JSON.stringify({_comments:{"ai.rolePrompt":"角色说明"},secrets:{OPENAI_API_KEY:"server-only"},ai:{contextMessageCount:"all",temperature:0.4},backup:{enabled:true,autoBackup:true,intervalSeconds:5}},null,2));
    const runtime=createRuntimeConfig(file);
    const initial=runtime.editable();assert.equal(initial.pathConfigured,true);assert.equal(initial.config.secrets,undefined);assert.equal(initial.config._comments,undefined);assert.equal(initial.config.ai.contextMessageCount,"all");
    const saved=runtime.saveEditable({ai:{contextMessageCount:10,temperature:0.2},backup:{enabled:true,autoBackup:true,intervalSeconds:5}});
    assert.equal(saved.config.ai.contextMessageCount,10);assert.equal(runtime.effective().config.ai.temperature,0.2);
    const raw=JSON.parse(fs.readFileSync(file,"utf8"));assert.equal(raw.secrets.OPENAI_API_KEY,"server-only");assert.equal(raw._comments["ai.rolePrompt"],"角色说明");assert.equal(raw.ai.contextMessageCount,10);
    assert.throws(()=>runtime.saveEditable({unknown:{value:true}}),/未知配置区|未知热配置字段/);
    assert.equal(JSON.parse(fs.readFileSync(file,"utf8")).ai.contextMessageCount,10);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test("密钥热配置只返回状态，支持写入、校验和删除服务器覆盖",()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"niuniu-runtime-secrets-")),file=path.join(dir,"runtime.json");
  try{
    fs.writeFileSync(file,JSON.stringify({secrets:{OPENAI_API_KEY:"old-key"},ai:{temperature:0.2}},null,2));
    const runtime=createRuntimeConfig(file,{GEMINI_API_KEY:"env-key"});
    const initial=runtime.secretStatus();
    assert.equal(initial.configured.GEMINI_API_KEY,true);
    assert.equal(initial.overridden.OPENAI_API_KEY,true);
    assert.equal(JSON.stringify(initial).includes("old-key"),false);
    runtime.saveSecrets({GEMINI_API_KEY:"new-key",OPENAI_CHAT_URL:"https://example.test/v1"},[]);
    const raw=JSON.parse(fs.readFileSync(file,"utf8"));
    assert.equal(raw.secrets.GEMINI_API_KEY,"new-key");
    assert.equal(runtime.secretStatus().configured.GEMINI_API_KEY,true);
    assert.throws(()=>runtime.saveSecrets({OPENAI_CHAT_URL:"javascript:bad"},[]),/http\(s\)|地址/);
    runtime.saveSecrets({},["OPENAI_API_KEY"]);
    assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(file,"utf8")).secrets,"OPENAI_API_KEY"),false);
    const broken=JSON.stringify({ai:{temperature:9},secrets:{GEMINI_API_KEY:"keep"}});fs.writeFileSync(file,broken);
    assert.throws(()=>runtime.saveSecrets({OPENAI_API_KEY:"must-not-write"},[]),/热配置字段无效|temperature/);
    assert.equal(fs.readFileSync(file,"utf8"),broken);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test("SOCKS5 空值可通过服务器覆盖关闭启动环境代理，删除覆盖后恢复环境配置",()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"niuniu-runtime-proxy-toggle-")),file=path.join(dir,"runtime.json");
  try{
    fs.writeFileSync(file,"{}");
    const runtime=createRuntimeConfig(file,{SOCKS5_PROXY:"socks5://env-proxy.test:1080"});
    assert.equal(runtime.secretStatus().configured.SOCKS5_PROXY,true);
    assert.equal(runtime.secretStatus().overridden.SOCKS5_PROXY,false);
    runtime.saveSecrets({SOCKS5_PROXY:""},[]);
    assert.equal(runtime.secret("SOCKS5_PROXY"),"");
    assert.equal(runtime.secretStatus().configured.SOCKS5_PROXY,false);
    assert.equal(runtime.secretStatus().overridden.SOCKS5_PROXY,true);
    runtime.saveSecrets({},["SOCKS5_PROXY"]);
    assert.equal(runtime.secret("SOCKS5_PROXY"),"socks5://env-proxy.test:1080");
    assert.equal(runtime.secretStatus().configured.SOCKS5_PROXY,true);
    assert.equal(runtime.secretStatus().overridden.SOCKS5_PROXY,false);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
