import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
test("真实HTTP验证AI文本/语音模型502兜底、401拒绝、禁用及全部失败",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"niuniu-fallback-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const calls=[],primary="gemini-test-primary",secondary="gemini-test-secondary";
  let statuses={},empty=false;
  const upstream=http.createServer(async(req,res)=>{
    let raw="";for await(const chunk of req)raw+=chunk;
    const model=decodeURIComponent((req.url.match(/\/models\/([^:]+)/)||[])[1] || "");
    calls.push(model);res.setHeader("Content-Type","application/json");
    const status=statuses[model] ?? 200;
    if(status!==200){res.writeHead(status);res.end(JSON.stringify({error:{message:"test-upstream-failure"}}));return;}
    res.end(JSON.stringify({candidates:[{content:{parts:[{text:empty?"":"fallback-translation"}]}}]}));
  });
  await new Promise(r=>upstream.listen(0,"127.0.0.1",r));
  t.after(()=>new Promise(r=>upstream.close(r)));
  const configPath=path.join(dir,"runtime.json");
  const config={ai:{apiFormat:"gemini"},secrets:{GEMINI_API_KEY:"test-only-key",GEMINI_API_BASE_URL:"http://127.0.0.1:"+upstream.address().port}};
  const save=()=>fs.writeFileSync(configPath,JSON.stringify(config));
  save();
  const listener=net.createServer();await new Promise(r=>listener.listen(0,"127.0.0.1",r));
  const port=listener.address().port;await new Promise(r=>listener.close(r));
  const token="test-only-fallback-token-1234567890";
  const child=spawn(process.execPath,["server.js"],{cwd:root,env:{...process.env,PORT:String(port),DB_PATH:path.join(dir,"db"),CACHE_API_TOKEN:token,RUNTIME_CONFIG_PATH:configPath,RUNTIME_MODEL_CONFIG_PATH:"",GEMINI_DEFAULT_TEXT_MODEL:primary,GEMINI_DEFAULT_VOICE_MODEL:primary,GEMINI_FALLBACK_TEXT_MODEL:secondary,GEMINI_FALLBACK_VOICE_MODEL:secondary},stdio:"ignore"});
  t.after(async()=>{if(child.exitCode===null){const end=once(child,"exit");child.kill("SIGTERM");await end;}});
  const url="http://127.0.0.1:"+port;
  for(let i=0;i<100;i++){try{if((await fetch(url+"/health")).ok)break;}catch{}await new Promise(r=>setTimeout(r,30));}
  async function generate(voice=false){
    const res=await fetch(url+(voice?"/v1/ai/audio":"/v1/ai/generate"),{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify({accountId:"10001@c.us",provider:"gemini",text:"test sample",prompt:"translate",...(voice?{audio:{base64:"AQID",mimeType:"audio/webm"}}:{})})});
    return {status:res.status,data:await res.json()};
  }
  await t.test("主模型502后文本和语音均调用配置的兜底模型",async()=>{
    statuses={[primary]:502};
    for(const voice of [false,true]){
      calls.length=0;const result=await generate(voice);
      assert.equal(result.status,200);assert.equal(result.data.text,"fallback-translation");assert.deepEqual(calls,[primary,secondary]);
    }
  });
  await t.test("429和模型404会进入模型兜底",async()=>{
    for(const status of [429,404]){
      statuses={[primary]:status};calls.length=0;
      assert.equal((await generate()).status,200);assert.deepEqual(calls,[primary,secondary]);
    }
  });
  await t.test("401和403鉴权失败不重复调用同一供应商的另一个模型",async()=>{
    for(const status of [401,403]){
      statuses={[primary]:status};calls.length=0;
      assert.equal((await generate()).status,502);assert.deepEqual(calls,[primary]);
    }
  });
  await t.test("主兜底都失败只尝试两次，不冒充成功",async()=>{
    statuses={[primary]:502,[secondary]:502};calls.length=0;
    assert.equal((await generate()).status,502);assert.deepEqual(calls,[primary,secondary]);
  });
  await t.test("空兜底及相同模型明确禁用重复尝试",async()=>{
    statuses={[primary]:502};
    for(const value of ["",primary]){
      config.ai.fallbackModel=value;save();calls.length=0;
      assert.equal((await generate()).status,502);assert.deepEqual(calls,[primary]);
    }
    delete config.ai.fallbackModel;save();
  });
  await t.test("没有译文的成功HTTP响应也触发兜底，全部空结果仍502",async()=>{
    statuses={};empty=true;calls.length=0;
    assert.equal((await generate()).status,502);assert.deepEqual(calls,[primary,secondary]);empty=false;
  });
});
