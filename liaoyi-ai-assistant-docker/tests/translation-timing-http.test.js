import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';

test('真实HTTP普通翻译返回可关联分段耗时，日志不记录正文',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'niuniu-translation-timing-'));
  const token='test-only-timing-token-1234567890';
  let active=0,peak=0;
  const upstream=http.createServer(async(req,res)=>{
    for await(const _ of req) { /* consume request */ }
    active++;peak=Math.max(peak,active);
    await new Promise(resolve=>setTimeout(resolve,35));active--;
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify({choices:[{message:{content:'Hola'}}]}));
  });
  upstream.listen(0,'127.0.0.1');await once(upstream,'listening');
  const reservation=http.createServer();reservation.listen(0,'127.0.0.1');await once(reservation,'listening');
  const port=reservation.address().port;await new Promise(resolve=>reservation.close(resolve));
  const file=path.join(dir,'runtime.json');
  fs.writeFileSync(file,JSON.stringify({translationService:{provider:'zhipu',fallbackOrder:[]},secrets:{ZHIPU_API_KEY:'test-only',ZHIPU_API_BASE_URL:`http://127.0.0.1:${upstream.address().port}`,SOCKS5_PROXY:''}}));
  const child=spawn(process.execPath,['server.js'],{cwd:new URL('..',import.meta.url),env:{...process.env,PORT:String(port),DB_PATH:path.join(dir,'data.db'),CACHE_API_TOKEN:token,RUNTIME_CONFIG_PATH:file,RUNTIME_MODEL_CONFIG_PATH:'',SOCKS5_PROXY:''},stdio:['ignore','pipe','pipe']});
  let logs='';child.stdout.on('data',data=>{logs+=data;});child.stderr.on('data',data=>{logs+=data;});
  t.after(async()=>{
    if(child.exitCode===null){const exit=once(child,'exit');child.kill();await exit;}
    upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve));
    fs.rmSync(dir,{recursive:true,force:true});
  });
  const base=`http://127.0.0.1:${port}`;
  let ready=false;
  for(let i=0;i<100;i++) {
    try {if((await fetch(base+'/health')).ok){ready=true;break;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,20));
  }
  assert.equal(ready,true,'service started');
  const results=await Promise.all(Array.from({length:8},async(_,i)=>{
    const response=await fetch(base+'/v1/translate',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:JSON.stringify({accountId:'10001@c.us',requestId:`tr-http-${i}`,text:'PRIVATE_TIMING_SAMPLE',source:'zh-CN',target:'es'})});
    assert.equal(response.status,200);return response.json();
  }));
  assert.equal(peak,8,'requests reached upstream concurrently');
  for(const [i,result] of results.entries()) {
    assert.equal(result.text,'Hola');assert.equal(result.requestId,`tr-http-${i}`);
    assert.ok(result.timing.durationMs>=result.timing.translationDurationMs);
    assert.ok(result.timing.prepareDurationMs>=0);
  }
  await new Promise(resolve=>setTimeout(resolve,20));
  const events=logs.split('\n').flatMap(line=>{try{return [JSON.parse(line)];}catch{return [];}});
  const completed=events.filter(event=>event.event==='translation_request_complete');
  assert.equal(completed.length,8);
  assert.equal(new Set(completed.map(event=>event.requestId)).size,8);
  assert.equal(events.filter(event=>event.event==='translation_provider_succeeded').length,8);
  assert.equal(logs.includes('PRIVATE_TIMING_SAMPLE'),false);
  assert.equal(logs.includes(token),false);
});
