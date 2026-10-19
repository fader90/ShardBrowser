import test from "node:test";
import assert from "node:assert/strict";
import {translateText} from "../translation.js";

const body={text:"PRIVATE_SAMPLE_TEXT",source:"zh-CN",target:"es"};
const runtime={secret:(key,fallback="")=>key==="SOCKS5_PROXY"?"socks5://private:password@proxy.test:1080":key==="GOOGLE_TRANSLATE_API_KEY"?"":key.endsWith("_API_KEY")?"test-key":fallback};
test("Google 错误保留HTTP分类，日志和响应不泄露原文、地址和密钥",async()=>{
  const reports=[];
  await assert.rejects(translateText(body,{},runtime,()=>{},async()=>({ok:false,status:429}),info=>reports.push(info)),error=>{
    assert.equal(error.statusCode,502);assert.match(error.message,/Google：HTTP 429/);assert.match(error.message,/原文未发送/);return true;
  });
  assert.equal(reports[0].proxyConfigured,true);assert.equal(reports[0].upstreamStatus,429);
  assert.doesNotMatch(JSON.stringify(reports),/PRIVATE_SAMPLE_TEXT|password|proxy\.test|test-key/);
});
test("配置Google Cloud Translation Key后使用官方v2接口，不调用免费gtx",async()=>{
  const calls=[];
  const keyedRuntime={secret:(key)=>key==="GOOGLE_TRANSLATE_API_KEY"?"google-key":""};
  const request=async(url,options)=>{calls.push({url,options});return {ok:true,json:async()=>({data:{translations:[{translatedText:"Hola oficial"}]}})};};
  assert.equal(await translateText({text:"你好",source:"zh-CN",target:"es"},{},keyedRuntime,()=>{},request),"Hola oficial");
  assert.match(calls[0].url,/translation\.googleapis\.com\/language\/translate\/v2\?key=google-key/);
  assert.equal(calls[0].options.method,"POST");
  assert.deepEqual(JSON.parse(calls[0].options.body),{q:["你好"],target:"es",source:"zh-CN",format:"text"});
});
test("JSON和代理网络错误可诊断，不把错误正文当译文",async()=>{
  for(const [request,expected] of [
    [async()=>({ok:true,json:async()=>{throw new SyntaxError("PRIVATE_SAMPLE_TEXT");}}),/上游返回非JSON/],
    [async()=>{throw Object.assign(new Error("password"),{cause:{code:"ECONNREFUSED"}});},/ECONNREFUSED/],
    [async()=>({ok:true,json:async()=>({sentences:[]})}),/译文为空/],
  ])await assert.rejects(translateText(body,{},runtime,()=>{},request),error=>{assert.match(error.message,expected);assert.doesNotMatch(error.message,/PRIVATE_SAMPLE_TEXT|password/);return true;});
});
test("只使用显式选择的兜底，空Gemini结果会进入下一供应商",async()=>{
  const calls=[];
  const request=async(url)=>{calls.push(String(url));return {ok:true,json:async()=>({choices:[{message:{content:"Hola"}}]})};};
  const config={translationService:{provider:"gemini",fallbackOrder:["groq"]}};
  assert.equal(await translateText(body,config,runtime,async()=>"",request),"Hola");
  assert.equal(calls.length,1);assert.match(calls[0],/groq/);
  await assert.rejects(translateText(body,{translationService:{provider:"gemini",fallbackOrder:[]}},runtime,async()=>"",request),/译文为空/);
  assert.equal(calls.length,1);
});

test("普通翻译Google502后依次进入Gemini/Groq/智谱，最终成功才返回译文",async()=>{
  const calls=[],config={translationService:{provider:"google",fallbackOrder:["gemini","groq","zhipu"],groqModel:"groq-test",zhipuModel:"zhipu-test"}};
  const request=async(url)=>{
    if(String(url).includes("googleapis")){calls.push("google");return {ok:false,status:502};}
    if(String(url).includes("groq")){calls.push("groq");return {ok:false,status:502};}
    calls.push("zhipu");return {ok:true,json:async()=>({choices:[{message:{content:"Hola desde respaldo"}}]})};
  };
  const generate=async()=>{calls.push("gemini");throw Object.assign(new Error("test-502"),{upstreamStatus:502});};
  assert.equal(await translateText(body,config,runtime,generate,request),"Hola desde respaldo");
  assert.deepEqual(calls,["google","gemini","groq","zhipu"]);
});
test("普通翻译超时会兜底；空顺序、所有供应商失败不会返回原文",async()=>{
  const config={translationService:{provider:"google",fallbackOrder:["gemini"]}};
  const timeout=async()=>{throw Object.assign(new Error("test-timeout"),{name:"TimeoutError"});};
  assert.equal(await translateText(body,config,runtime,async()=>"Hola",timeout),"Hola");
  await assert.rejects(translateText(body,{translationService:{provider:"google",fallbackOrder:[]}},runtime,()=>{throw Error("不应被调用");},timeout),/原文未发送.*请求超时/);
  await assert.rejects(translateText(body,config,runtime,async()=>{throw Error("test failure");},timeout),error=>{
    assert.equal(error.statusCode,502);assert.doesNotMatch(error.message,/PRIVATE_SAMPLE_TEXT/);return true;
  });
});
