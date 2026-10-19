import test from "node:test";
import assert from "node:assert/strict";
import {translateText} from "../translation.js";

test("Google 普通翻译按上游记录耗时但不记录消息正文",async()=>{
  const reports=[];
  const runtime={secret:()=>""};
  const request=async()=>({ok:true,json:async()=>({sentences:[{trans:"Hola"}]})});
  const result=await translateText({text:"PRIVATE_SAMPLE",source:"zh-CN",target:"es"},{translationService:{provider:"google",fallbackOrder:[]}},runtime,()=>{},request,details=>reports.push(details));
  assert.equal(result,"Hola");
  assert.equal(reports.length,1);
  assert.equal(reports[0].provider,"google");
  assert.equal(reports[0].outcome,"success");
  assert.equal(typeof reports[0].durationMs,"number");
  assert.equal(JSON.stringify(reports).includes("PRIVATE_SAMPLE"),false);
});

test("失败上游耗时与状态码会保留供诊断",async()=>{
  const reports=[];
  const runtime={secret:()=>""};
  const request=async()=>({ok:false,status:429});
  await assert.rejects(translateText(
    {text:"PRIVATE_SAMPLE",source:"zh-CN",target:"es"},
    {translationService:{provider:"google",fallbackOrder:[]}},runtime,()=>{},request,details=>reports.push(details),
  ),/Google：HTTP 429/);
  assert.equal(reports.length,1);
  assert.equal(reports[0].outcome,"failure");
  assert.equal(reports[0].upstreamStatus,429);
  assert.equal(typeof reports[0].durationMs,"number");
  assert.equal(JSON.stringify(reports).includes("PRIVATE_SAMPLE"),false);
});

test("多用户普通翻译上游请求并行运行",async()=>{
  const reports=[];
  const runtime={secret:()=>""};
  let active=0,peak=0;
  const request=async()=>{
    active++;peak=Math.max(peak,active);
    await new Promise(resolve=>setTimeout(resolve,20));
    active--;
    return {ok:true,json:async()=>({sentences:[{trans:"Hola"}]})};
  };
  const tasks=Array.from({length:32},(_,index)=>translateText(
    {text:`message-${index}`,source:"zh-CN",target:"es"},
    {translationService:{provider:"google",fallbackOrder:[]}},runtime,()=>{},request,details=>reports.push(details),
  ));
  const results=await Promise.all(tasks);
  assert.equal(results.length,32);
  assert.ok(results.every(value=>value==="Hola"));
  assert.equal(peak,32);
  assert.equal(reports.length,32);
});
