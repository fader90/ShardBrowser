const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const crypto=require('node:crypto');
const {JSDOM}=require('jsdom');
const root=path.resolve(__dirname,'..');
const read=name=>fs.readFileSync(path.join(root,name),'utf8');
const plain=value=>JSON.parse(JSON.stringify(value));
function worker(script,values={},request=async()=>({ok:true,json:async()=>({ok:true})})) {
  const writes=[];let failWrite=false;
  const runtime={onMessage:{addListener(listener){this.listener=listener;}},lastError:null};
  const storage={
    get(key,callback){const result=typeof key==='string'?{[key]:values[key]}:{...key,...values};callback?.(plain(result));return Promise.resolve(result);},
    set(change,callback){
      if(failWrite){runtime.lastError={message:'模拟写入失败'};callback?.();runtime.lastError=null;return Promise.resolve();}
      Object.assign(values,plain(change));writes.push(plain(change));callback?.();return Promise.resolve();
    },
  };
  const context=vm.createContext({chrome:{runtime,storage:{local:storage}},URL,URLSearchParams,TextEncoder,crypto:crypto.webcrypto,AbortSignal,AbortController,Blob,setTimeout,clearTimeout,fetch:request});
  vm.runInContext(read(script),context);
  return {context,values,writes,failWrite:value=>{failWrite=value;}};
}

test('默认开启远程存储选项并预填 Docker 连接；保留用户显式关闭',async()=>{
  let calls=0;const w=worker('sync-background.js',{},async()=>{calls++;throw Error('不应访问网络');});
  assert.deepEqual(plain(await w.context.syncConnection()),{enabled:true,url:'https://browser.88honpay.com',token:'944dac6d-e9b5-40c0-bb21-2b3bb9975b28'});
  assert.deepEqual(plain(await w.context.syncHandle({type:'shardx-sync-status'})),{enabled:true,url:'https://browser.88honpay.com',configured:true});
  w.values['shardx.sync.connection.v1']={enabled:false,url:'https://browser.88honpay.com',token:'944dac6d-e9b5-40c0-bb21-2b3bb9975b28'};
  assert.deepEqual(plain(await w.context.syncHandle({type:'shardx-sync-run',accountId:'10001@c.us'})),{enabled:false});
  assert.equal(calls,0);
  assert.deepEqual(plain(await w.context.syncAiConfig({requestMode:'direct',model:'test'})),{requestMode:'direct',model:'test'});
  const localAi={requestMode:'docker',aiDockerUrl:'http://127.0.0.1:8999',aiDockerToken:'SAMPLE-ai-token',model:'SAMPLE-local'};
  assert.deepEqual(plain(await w.context.syncAiConfig(localAi)),localAi);
  assert.equal(calls,0,'独立 AI Docker 模式不访问客户同步服务器');
  w.values['shardx.sync.connection.v1']={enabled:false,url:'https://example.test',token:'test-only-token-1234567890'};
  assert.equal((await w.context.syncConnection()).enabled,false);
  assert.deepEqual(plain(await w.context.syncHandle({type:'shardx-sync-run'})),{enabled:false});
});

test('本地与共享缓存默认开启，all通过后台归一化，0和显式关闭仍保留',()=>{
  const {context}=worker('background.js');
  let config=context.normalizeAiConfig({});
  assert.equal(config.contextMessageCount,'all');assert.equal(config.cacheEnabled,true);assert.equal(config.remoteCacheEnabled,true);assert.equal(config.requestMode,'docker');
    assert.equal(config.aiDockerUrl,'http://10.0.0.22:8999');assert.equal(config.aiDockerToken,'944dac6d-e9b5-40c0-bb21-2b3bb9975b28');
  config=context.normalizeAiConfig({contextMessageCount:'all',cacheEnabled:false,remoteCacheEnabled:false});
  assert.equal(config.contextMessageCount,'all');assert.equal(config.cacheEnabled,false);assert.equal(config.remoteCacheEnabled,false);
  assert.equal(context.normalizeAiConfig({contextMessageCount:0}).contextMessageCount,0);
  assert.equal(context.normalizeAiConfig({contextMessageCount:30}).contextMessageCount,30);
});

test('AI Docker 请求直达独立地址，不先请求资料同步配置',async()=>{
  const calls=[];
  const w=worker('background.js',{},async(url,options)=>{
    calls.push({url,auth:options.headers.Authorization,body:JSON.parse(options.body)});
    return {ok:true,status:200,json:async()=>({ok:true,text:'本地 Docker AI 结果'})};
  });
  let syncCalls=0;
  w.context.syncAiConfig=async()=>{syncCalls++;throw Error('AI Docker 模式不应请求资料同步配置');};
  const result=await w.context.runAiOperation({
    requestMode:'docker',aiDockerUrl:'http://10.0.0.18:8999',aiDockerToken:'SAMPLE-ai-token',
    accountId:'10001@c.us',cacheEnabled:false,remoteCacheEnabled:false,model:'SAMPLE-model',
  },'generate','SAMPLE prompt','SAMPLE input');
  assert.equal(result,'本地 Docker AI 结果');
  assert.equal(syncCalls,0);
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,'http://10.0.0.18:8999/v1/ai/generate');
  assert.equal(calls[0].auth,'Bearer SAMPLE-ai-token');
  assert.equal(calls[0].body.accountId,'10001@c.us');
});

test('AI 共享缓存与生成请求使用同一套 AI Docker 连接',async()=>{
  const calls=[];
  const w=worker('background.js',{},async(url,options)=>{
    const body=JSON.parse(options.body);calls.push({url,auth:options.headers.Authorization,body});
    if(url.endsWith('/v1/cache/get'))return {ok:true,status:200,json:async()=>({ok:true,entries:{}})};
    if(url.endsWith('/v1/ai/generate'))return {ok:true,status:200,json:async()=>({ok:true,text:'本地结果'})};
    return {ok:true,status:200,json:async()=>({ok:true,stored:1})};
  });
  await w.context.runAiOperation({requestMode:'docker',aiDockerUrl:'http://10.0.0.19:8999',aiDockerToken:'SAMPLE-ai-token',accountId:'10001@c.us',cacheEnabled:true,remoteCacheEnabled:true},'generate','SAMPLE prompt','SAMPLE input');
  assert.deepEqual(calls.map(call=>new URL(call.url).pathname),['/v1/cache/get','/v1/ai/generate','/v1/cache/set']);
  assert.ok(calls.every(call=>new URL(call.url).origin==='http://10.0.0.19:8999'));
  assert.ok(calls.every(call=>call.auth==='Bearer SAMPLE-ai-token'));
});

test('语音 AI 缓存对完整音频内容生成指纹，不复用相同前缀录音的译文',async()=>{
  const calls=[];
  const w=worker('background.js',{},async(url,options)=>{
    const body=JSON.parse(options.body);calls.push({url,body});
    return {ok:true,status:200,json:async()=>({result:`语音结果${calls.length}`})};
  });
  const config={requestMode:'docker',aiDockerUrl:'http://10.0.0.21:8999',aiDockerToken:'SAMPLE-ai-token',accountId:'account-a',cacheEnabled:true,remoteCacheEnabled:false,model:'SAMPLE-model',voiceModel:'SAMPLE-voice-model'};
  const commonPrefix='A'.repeat(160);
  const first=await w.context.runAiOperation(config,'audio','voice prompt','',{mimeType:'audio/ogg',base64:commonPrefix+'AAAA1111'},'voice',{targetLanguage:'zh-CN'});
  const second=await w.context.runAiOperation(config,'audio','voice prompt','',{mimeType:'audio/ogg',base64:commonPrefix+'BBBB2222'},'voice',{targetLanguage:'zh-CN'});
  assert.equal(first,'语音结果1');
  assert.equal(second,'语音结果2');
  assert.equal(calls.length,2);
  assert.deepEqual(calls.map(call=>new URL(call.url).pathname),['/v1/ai/audio','/v1/ai/audio']);
});

test('本地缓存关闭时仍可单独使用AI Docker共享缓存',async()=>{
 const calls=[];const w=worker('background.js',{},async(url,options)=>{calls.push(url);if(url.endsWith('/v1/cache/get'))return {ok:true,json:async()=>({ok:true,entries:{}})};if(url.endsWith('/v1/ai/generate'))return {ok:true,json:async()=>({ok:true,text:'SAMPLE result'})};return {ok:true,json:async()=>({ok:true})};});
 await w.context.runAiOperation({requestMode:'docker',aiDockerUrl:'http://10.0.0.20:8999',aiDockerToken:'SAMPLE-token',cacheEnabled:false,remoteCacheEnabled:true},'generate','prompt','input');
 assert.deepEqual(calls.map(url=>new URL(url).pathname),['/v1/cache/get','/v1/ai/generate','/v1/cache/set']);
 assert.deepEqual(w.values['shardx.webAssistant.aiCache.v1'] || {},{});
});

test('AI Docker 地址更换后清掉旧令牌，同地址空令牌保留已有令牌',async()=>{
  const w=worker('background.js');
  await w.context.setAiConfig({requestMode:'docker',aiDockerUrl:'https://old.example',aiDockerToken:'SAMPLE-old-token'});
  await w.context.setAiConfig({requestMode:'docker',aiDockerUrl:'https://old.example',aiDockerToken:''});
  assert.equal((await w.context.readStorage('aiConfig')).aiDockerToken,'SAMPLE-old-token');
  await w.context.setAiConfig({requestMode:'docker',aiDockerUrl:'https://new.example',aiDockerToken:''});
  assert.equal((await w.context.readStorage('aiConfig')).aiDockerToken,'');
});

test('客户同步令牌留空保留同源已存值，不发送到其他服务且状态不返回令牌',async()=>{
  const connection={enabled:true,url:'https://example.test',token:'SAMPLE-existing-token-1234567890'};
  const requests=[];
  const w=worker('sync-background.js',{'shardx.sync.connection.v1':connection},async(url,options)=>{
    requests.push({url,token:options.headers.Authorization});return {ok:true,json:async()=>({ok:true})};
  });
  const status=await w.context.syncHandle({type:'shardx-sync-status'});
  assert.equal(status.configured,true);assert.equal('token' in status,false);
  await w.context.syncHandle({type:'shardx-sync-connect',enabled:true,url:connection.url,token:'',permissionGranted:true});
  assert.equal(requests[0].token,'Bearer '+connection.token);
  assert.equal(w.values['shardx.sync.connection.v1'].token,connection.token);
  await assert.rejects(w.context.syncHandle({type:'shardx-sync-connect',enabled:true,url:'https://other.example',token:'',permissionGranted:true}),/至少24/);
  assert.equal(requests.length,1);
  w.values['shardx.sync.connection.v1']={enabled:true,url:'https://other.example',token:''};
  assert.equal((await w.context.syncConnection()).token,'');
});

test('个人不能关闭已启用的资料/聊天采集连接',async()=>{
 const connection={enabled:true,url:'https://example.test',token:'SAMPLE-collection-token-1234567890'};
 const w=worker('sync-background.js',{'shardx.sync.connection.v1':connection});
 await assert.rejects(w.context.syncHandle({type:'shardx-sync-connect',enabled:false}),/不能关闭/);
 assert.equal(w.values['shardx.sync.connection.v1'].enabled,true);
});

test('后台迁移旧空字段与默认本地占位；保留自定义连接和迁移后主动直连',()=>{
  const {context}=worker('background.js');
  for(const address of ['', '   ', 'http://127.0.0.1:8787']) {
    const config=context.migrateAiDockerDefaults({requestMode:'direct',remoteCacheUrl:address,remoteCacheToken:'  '});
    assert.equal(config.requestMode,'docker');
    assert.equal(config.aiDockerUrl,'http://10.0.0.22:8999');
    assert.equal(config.aiDockerToken,context.normalizeAiConfig({}).aiDockerToken);
    assert.equal(config.dockerDefaultsVersion,2);
    assert.deepEqual(plain(context.migrateAiDockerDefaults(config)),plain(config));
  }
  const custom={requestMode:'direct',remoteCacheUrl:'https://custom.example',remoteCacheToken:'SAMPLE-token'};
  const migrated=context.migrateAiDockerDefaults(custom);
  for(const field of Object.keys(custom))assert.equal(migrated[field],custom[field]);
  assert.equal(context.migrateAiDockerDefaults({...migrated,requestMode:'direct'}).requestMode,'direct');
  assert.equal(context.migrateAiDockerDefaults({requestMode:'direct',apiKey:'SAMPLE-existing-key'}).requestMode,'direct');
  assert.equal(context.migrateAiDockerDefaults({remoteCacheUrl:'https://custom.example'}).aiDockerToken,'','默认令牌不能发送到自定义域名');
});

test('本地迁移标记与访问令牌不进入 Docker 业务配置',()=>{
  const c=contentFunctions(['publicAiSettings'],{aiConfig:{model:'SAMPLE',aiDockerUrl:'https://browser.88honpay.com',aiDockerToken:'SAMPLE-token',dockerDefaultsVersion:2}});
  assert.deepEqual(plain(c.publicAiSettings()),{model:'SAMPLE'});
});

test('后台读取 AI 配置自动迁移落盘，重启读取不重复覆盖',async()=>{
  const w=worker('background.js',{aiConfig:{requestMode:'direct',remoteCacheUrl:'',remoteCacheToken:'',model:'SAMPLE-custom-model'},'shardx.webAssistant.aiCacheReset.v1':{completed:true}});
  const load=instance=>new Promise(resolve=>instance.context.chrome.runtime.onMessage.listener({type:'shardx-get-ai-config'},{url:'https://web.whatsapp.com/'},resolve));
  let response=await load(w);
  assert.equal(response.ok,true);assert.equal(response.config.requestMode,'docker');
  assert.equal(response.config.aiDockerUrl,'http://10.0.0.22:8999');
  assert.ok(response.config.aiDockerToken);assert.equal(response.config.model,'SAMPLE-custom-model');
  assert.equal(w.values.aiConfig.dockerDefaultsVersion,2);
  w.values.aiConfig.requestMode='direct';
  const restart=worker('background.js',w.values);
  response=await load(restart);
  assert.equal(response.config.requestMode,'direct');assert.equal(restart.writes.length,0);
});

test('升级本地AI缓存只清一次，重启不删新缓存，永久译文/客户/备份队列不受影响',async()=>{
  const cache='shardx.webAssistant.aiCache.v1',marker='shardx.webAssistant.aiCacheReset.v1';
  const values={[cache]:{old:{createdAt:Date.now(),value:'旧请求结果'}},'shardx.webAssistant.aiResults.v1':{native:'已保存结果'},'shardx.webAssistant.contactProfiles':{customer:'客户资料'},'shardx.webAssistant.translationCache.v2':{text:'已存译文'},'backup-state':{pending:['queued']}};
  const before=plain(values),w=worker('background.js',values);
  await Promise.all([w.context.resetLocalAiCacheOnce(),w.context.resetLocalAiCacheOnce(),w.context.resetLocalAiCacheOnce()]);
  assert.deepEqual(values[cache],{});assert.deepEqual(values[marker],{completed:true});assert.equal(w.writes.length,1);
  for(const key of Object.keys(before).filter(key=>key!==cache))assert.deepEqual(values[key],before[key]);
  await w.context.setAiLocalCache('fresh','新生成结果');
  const restarted=worker('background.js',values);await restarted.context.resetLocalAiCacheOnce();
  assert.equal(values[cache].fresh.value,'新生成结果');assert.equal(restarted.writes.length,0);
});

test('本地清理落盘失败不记录成功，下次自动重试',async()=>{
  const cache='shardx.webAssistant.aiCache.v1',marker='shardx.webAssistant.aiCacheReset.v1';
  const w=worker('background.js',{[cache]:{old:'旧缓存'}});w.failWrite(true);
  await assert.rejects(w.context.resetLocalAiCacheOnce(),/模拟写入失败/);assert.equal(w.values[marker],undefined);assert.equal(w.values[cache].old,'旧缓存');
  w.failWrite(false);await w.context.resetLocalAiCacheOnce();assert.deepEqual(w.values[cache],{});assert.equal(w.values[marker].completed,true);
});

test('共享AI缓存按账号清理一次，去除并发重复；重启和不同账号均正确处理',async()=>{
  const requests=[],values={};
  const request=async(url,options)=>{requests.push({url,body:JSON.parse(options.body)});return {ok:true,json:async()=>({ok:true,deleted:3})};};
  const connection={enabled:true,url:'https://example.test',token:'test-only-token-1234567890'};
  const w=worker('sync-background.js',values,request);
  const reset=()=>w.context.syncResetSharedAiCacheOnce(connection,'10001@c.us','state:10001');
  const results=await Promise.all([reset(),reset(),reset()]);assert.ok(results.every(r=>!r.pending));
  assert.equal(requests.length,1);assert.deepEqual(requests[0],{url:'https://example.test/v1/cache/clear',body:{namespace:'account-10001-c-us'}});
  const restarted=worker('sync-background.js',values,request);await restarted.context.syncResetSharedAiCacheOnce(connection,'10001@c.us','state:10001');assert.equal(requests.length,1);
  await restarted.context.syncResetSharedAiCacheOnce(connection,'10002@c.us','state:10002');assert.equal(requests.length,2);assert.equal(requests[1].body.namespace,'account-10002-c-us');
  const bad=await restarted.context.syncResetSharedAiCacheOnce(connection,'bad-account','state:bad');assert.equal(bad.pending,true);assert.equal(requests.length,2);
});

test('扩展直连AI不依赖客户同步网络且保留个人缓存偏好',async()=>{
  let calls=0;const w=worker('sync-background.js',{'shardx.sync.connection.v1':{enabled:true,url:'https://example.test',token:'test-only-token-1234567890'}},async()=>{calls++;throw Error('不应请求同步服务');});
  const input={requestMode:'direct',accountId:'10001@c.us',contextMessageCount:20,remoteCacheEnabled:false};
  assert.deepEqual(plain(await w.context.syncAiConfig(input)),input);assert.equal(calls,0);
});

function contentFunctions(names,vars={}) {
  const source=read('content.js'),context=vm.createContext(vars);
  for(const name of names){const start=source.indexOf(`  function ${name}(`);assert.ok(start>=0,name);vm.runInContext(source.slice(start,source.indexOf('\n  }',start)+4),context);}
  return context;
}
test('Docker settings follow hot config except composer controls and floating clock; old AI snapshots are ignored',()=>{
  const old={rolePrompt:'stale role',contextMessageCount:0,cacheEnabled:false,targetLanguage:'en'};
  const vars={personalSettings:()=>({translation:{autoIncoming:true,incomingTarget:'en',cacheEnabled:true,floatingShowTime:true,floatingTimeZone:'America/Cancun',floatingFontSize:24}}),
    localTranslationServiceConfig:{requestMode:'docker',dockerUrl:'http://127.0.0.1:8999',hasDockerToken:true,provider:'google'},remoteTranslationServiceConfig:{},
    remoteSync:{enabled:false,ready:false,url:''},translationUsesSyncConnection:()=>false,translationSharesSyncService:()=>false,
    localTranslationConfig:{autoIncoming:true,incomingTarget:'es',cacheEnabled:true,floatingShowTime:true,floatingTimeZone:'America/Mexico_City',floatingFontSize:20},normalizeTranslationConfig:value=>value,
    remoteTranslationConfig:null,dockerTranslationConfig:{autoIncoming:false,incomingTarget:'fr',cacheEnabled:false,floatingShowTime:false,floatingTimeZone:'America/Mexico_City',floatingFontSize:18},
    dockerTranslationServiceConfig:{provider:'zhipu',fallbackOrder:['groq','gemini'],zhipuModel:'GLM-server'},translationConfig:{},translationServiceConfig:{},
  };
  const c=contentFunctions(['dockerTranslationPersonalFields','translationPersonalOverrides','aiPersonalOverrides','activateTranslationSource'],vars);
  c.activateTranslationSource();
  assert.equal(c.translationConfig.incomingTarget,'fr');assert.equal(c.translationConfig.autoIncoming,false);assert.equal(c.translationConfig.cacheEnabled,false);
  assert.equal(c.translationConfig.floatingShowTime,true);assert.equal(c.translationConfig.floatingTimeZone,'America/Cancun');assert.equal(c.translationConfig.floatingFontSize,24);
  assert.equal(c.translationServiceConfig.provider,'zhipu');assert.deepEqual(plain(c.translationServiceConfig.fallbackOrder),['groq','gemini']);
  assert.deepEqual(plain(c.aiPersonalOverrides({requestMode:'docker'},old)),{});
  assert.deepEqual(plain(c.aiPersonalOverrides({requestMode:'direct'},old)),old);
});

test('Docker普通翻译服务商和兜底顺序展示服务器热配置，且不可在插件改写',()=>{
  const copy={outgoing:'',incoming:'',outgoingSource:'',outgoingTarget:'',incomingSource:'',incomingTarget:'',autoIncoming:'',translateOnSend:'',currentConversation:'',globalSetting:'',conversationSetting:'',inheritSetting:'',cacheEnabled:'',cacheTtlDays:'',incomingAutoHint:'',cacheHint:'',translateVisible:'',translateHint:'',privacyHint:''};
  const c=contentFunctions(['translationForm'],{
    translationConfig:{outgoingSource:'zh-CN',outgoingTarget:'es',incomingSource:'auto',incomingTarget:'zh-CN',conversations:{},floatingShowTime:true,floatingTimeZone:'America/Mexico_City',floatingFontSize:20,cacheEnabled:true,cacheTtlDays:15},
    translationServiceConfig:{requestMode:'docker',dockerUrl:'http://10.0.0.10:8999',hasDockerToken:true,provider:'zhipu',fallbackOrder:['groq','google','gemini'],zhipuModel:'GLM-server'},
    translationProviderLabels:{google:'Google',gemini:'Gemini',groq:'Groq',zhipu:'智谱'},translationFloatingTimeZones:[['America/Mexico_City','墨西哥城']],
    DEFAULT_DOCKER_AI_URL:'http://10.0.0.10:8999',
    copy,settingsSectionStart:()=>'<section>',inputTranslationForm:()=>'',translationEnabled:()=>true,translationScope:()=> 'global',languageLabel:value=>value,
    languageOptions:()=>'<option></option>',escapeHtml:value=>String(value),normalizeTranslationFallbackOrder:value=>value,translationFallbackOptions:value=>`<option value="${value}" selected>${value}</option>`,
  });
  const html=c.translationForm();assert.match(html,/value="zhipu" selected/);assert.match(html,/GLM-server/);assert.match(html,/自动兜底顺序/);
  assert.match(html,/第 1 兜底[\s\S]*?disabled[\s\S]*?<option value="groq" selected>/);
  assert.doesNotMatch(html,/data-translation-service-provider/);
});
test('全部上下文包含100条之前的历史，不加入当前/未来消息或其他会话',()=>{
  const nodes=Array.from({length:155},(_,i)=>({text:'消息_'+i,outgoing:i%2===0}));
  const vars={aiConfig:{contextMessageCount:'all'},current:nodes,findMessageNodes(){return this.current;},isOutgoingMessage:n=>n.outgoing,messageText:n=>n.text};
  const c=contentFunctions(['normalizeContextMessageCount','aiContextForMessage'],vars);
  // Avoid relying on how the VM binds a free function's `this`.
  vm.runInContext('findMessageNodes=()=>current',c);
  const result=c.aiContextForMessage(nodes[150],'本次输入');
  assert.ok(result.includes('消息_0\n'));assert.ok(result.includes('消息_149\n'));assert.ok(!result.includes('消息_150'));assert.ok(!result.includes('消息_154'));assert.match(result,/当前消息：本次输入/);
  c.aiConfig.contextMessageCount=0;assert.ok(!c.aiContextForMessage(nodes[150],'本次输入').includes('消息_0'));
  c.aiConfig.contextMessageCount=10;const limited=c.aiContextForMessage(nodes[150],'本次输入');assert.ok(limited.includes('消息_140'));assert.ok(!limited.includes('消息_139'));
  c.current=[{text:'另一个会话',outgoing:false}];c.aiConfig.contextMessageCount='all';const other=c.aiContextForMessage(null,'新输入');assert.ok(other.includes('另一个会话'));assert.ok(!other.includes('消息_0'));
});

test('插件与服务端使用相同默认提示词，回复解析兼容方案A/B/C和中文释义',()=>{
  const source=read('content.js'),start=source.indexOf('  const DEFAULT_AI_CONFIG = {'),end=source.indexOf('\n  };',start)+5;
  const c=vm.createContext({DEFAULT_VOICE_SELECTOR:'test-selector',DEFAULT_DOCKER_AI_URL:'https://browser.88honpay.com',DEFAULT_DOCKER_AI_TOKEN:'944dac6d-e9b5-40c0-bb21-2b3bb9975b28'});vm.runInContext(source.slice(start,end)+'\nglobalThis.defaults=DEFAULT_AI_CONFIG',c);
  const example=JSON.parse(fs.readFileSync(path.join(root,'../liaoyi-ai-assistant-docker/config/runtime.example.json'),'utf8'));
  for(const key of ['rolePrompt','replyPrompt','contextMessageCount','cacheEnabled','remoteCacheEnabled'])assert.equal(c.defaults[key],example.ai[key]);
  assert.match(c.defaults.replyPrompt,/【方案 A（直接权威型）】/);
  const parser=contentFunctions(['parseReplySuggestions']);
  const suggestions=parser.parseReplySuggestions('【方案 A（直接权威型）】：Con gusto puedo orientarle.\n【中文释义】：我很乐意为您提供指导。\n【方案 B（温和答疑型）】：Comprendo su duda.\n【中文释义】：我理解您的疑问。\n【方案 C（促成推进型）】：¿Desea que revisemos su caso?\n【中文释义】：您希望我们一起看看您的情况吗？');
  assert.equal(suggestions.length,3);assert.ok(suggestions.every(s=>s.chinese && s.translation && s.direction));
  assert.equal(suggestions[0].translation,'Con gusto puedo orientarle.');
  assert.equal(suggestions[0].chinese,'我很乐意为您提供指导。');
});

test('旧空 AI 配置加载后页面显示默认 Docker 地址与已填令牌，保存刷新后恢复',async()=>{
  const dom=new JSDOM('<body><div id="main"><header style="height:140px;position:relative"><span data-testid="conversation-info-header-chat-title">SAMPLE</span><button aria-label="Search">Search</button><button aria-label="Menu">More</button></header><footer></footer></div><div id="pane-side" data-testid="chat-list"></div></body>',{url:'https://web.whatsapp.com/',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,values={aiConfig:{requestMode:'direct',remoteCacheUrl:'',remoteCacheToken:''}},version=JSON.parse(read('manifest.json')).version;
  const storage={get(keys,cb){const result=typeof keys==='string'?{[keys]:values[keys]}:Array.isArray(keys)?Object.fromEntries(keys.map(k=>[k,values[k]])):{...keys,...values};cb?.(result);return Promise.resolve(result);},set(change,cb){Object.assign(values,change);cb?.();return Promise.resolve();}};
  w.chrome={runtime:{id:'test-defaults',getURL:p=>p,sendMessage(message,callback){
    if(message.type==='shardx-set-ai-config')values.aiConfig=message.config;
    const response=message.type==='shardx-health'?{ok:true,version,scriptVersion:version}:message.type==='shardx-sync-status'?{ok:true,enabled:true,configured:false,url:''}:message.type==='shardx-get-ai-config'?{ok:true,config:values.aiConfig}:{ok:true,config:{requestMode:'local',provider:'edge',voice:'es-MX-JorgeNeural'}};
    callback?.(response);return Promise.resolve(response);
  }},storage:{local:storage,sync:storage,onChanged:{addListener(){},removeListener(){}}}};
  w.ResizeObserver=class {observe(){}disconnect(){}};
  w.document.querySelector('[data-testid="conversation-info-header-chat-title"]').getBoundingClientRect=()=>({x:20,y:120,left:20,top:120,right:120,bottom:140,width:100,height:20});
  w.document.querySelector('#main header').getBoundingClientRect=()=>({x:0,y:100,left:0,top:100,right:900,bottom:240,width:900,height:140});
  w.document.querySelector('[aria-label="Search"]').getBoundingClientRect=()=>({x:720,y:118,left:720,top:118,right:760,bottom:158,width:40,height:40});
  w.document.querySelector('[aria-label="Menu"]').getBoundingClientRect=()=>({x:800,y:118,left:800,top:118,right:840,bottom:158,width:40,height:40});
  try{
    for(const name of ['floating-tools.js','chat-export.js','chat-export-floating.js','voice-manager.js','content.js'])w.eval(read(name));
    await new Promise(r=>setTimeout(r,0));await new Promise(r=>setTimeout(r,0));
    const shadow=w.document.getElementById('shardx-web-assistant').shadowRoot;
    shadow.querySelector('[data-tab="customer"]').click();
    assert.equal(shadow.querySelector('[data-sync-enabled]').checked,true);
    assert.match(shadow.querySelector('[data-sync-url]').value,/browser\.88honpay\.com/);
    assert.match(shadow.querySelector('[data-sync-status]').textContent,/浏览器|同步|Docker|配置/);
    shadow.querySelector('[data-tab="session"]').click();
    const autoBackup=shadow.querySelector('[data-backup-field="autoBackup"]');
    assert.equal(autoBackup.checked,true);assert.equal(autoBackup.disabled,true);
    shadow.querySelector('[data-tab="translation"]').click();
    const showTime=shadow.querySelector('[data-translation-config="floatingShowTime"]');
    const timeZone=shadow.querySelector('[data-translation-config="floatingTimeZone"]');
    const fontSize=shadow.querySelector('[data-translation-config="floatingFontSize"]');
    const floatingPosition=shadow.querySelector('[data-translation-config="floatingPosition"]');
    assert.ok(showTime);assert.equal(showTime.checked,true);assert.equal(timeZone.value,'America/Mexico_City');assert.equal(fontSize.value,'20');assert.equal(floatingPosition.value,'chat-header');
    await new Promise(r=>setTimeout(r,300));
    const clock=w.document.querySelector('#shardx-translation-floating-clock');
    assert.ok(clock);assert.equal(clock.parentElement,w.document.body);
    fontSize.value='22';fontSize.dispatchEvent(new w.Event('change',{bubbles:true}));
    assert.equal(clock.style.getPropertyValue('--shardx-floating-time-font-size'),'22px');
    const header=w.document.querySelector('#main header'),search=w.document.querySelector('[aria-label="Search"]');
    assert.ok(Number.parseFloat(clock.style.top)>=header.getBoundingClientRect().top);
    assert.ok(Number.parseFloat(clock.style.top)<header.getBoundingClientRect().bottom);
    assert.ok(Number.parseFloat(clock.style.left)<search.getBoundingClientRect().left);
    const bubble=w.document.createElement('div');bubble.className='shardx-translation';bubble.innerHTML='<div class="shardx-translation-header"><span class="message-language">译：</span></div><div class="shardx-translation-body">SAMPLE</div>';w.document.querySelector('#main').append(bubble);
    timeZone.value='America/Cancun';timeZone.dispatchEvent(new w.Event('change',{bubbles:true}));
    assert.match(clock.textContent,/^坎昆时间 \d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    assert.equal(bubble.querySelector('.shardx-floating-time'),null);
    timeZone.value='Asia/Shanghai';timeZone.dispatchEvent(new w.Event('change',{bubbles:true}));
    showTime.checked=false;showTime.dispatchEvent(new w.Event('change',{bubbles:true}));
    assert.equal(JSON.parse(w.localStorage.getItem('shardx.webAssistant.translationConfig')).floatingShowTime,false);
    assert.equal(JSON.parse(w.localStorage.getItem('shardx.webAssistant.translationConfig')).floatingTimeZone,'Asia/Shanghai');
    assert.equal(JSON.parse(w.localStorage.getItem('shardx.webAssistant.translationConfig')).floatingFontSize,22);
    assert.equal(JSON.parse(w.localStorage.getItem('shardx.webAssistant.translationConfig')).floatingPosition,'chat-header');
    assert.equal(clock.hidden,true);
    shadow.querySelector('[data-tab="ai"]').click();
    assert.equal(shadow.querySelector('[data-ai-field="requestMode"]').value,'docker');
    assert.equal(shadow.querySelector('[data-ai-field="aiDockerUrl"]').value,'http://10.0.0.22:8999');
    assert.equal(shadow.querySelector('[data-ai-field="aiDockerToken"]').value,'');
    assert.match(shadow.querySelector('[data-ai-field="aiDockerToken"]').placeholder,/已配置/);
    assert.equal(shadow.querySelector('[data-ai-field="contextMessageCount"]').value,'all');
    assert.equal(shadow.querySelector('[data-ai-field="cacheEnabled"]').checked,true);
    assert.equal(shadow.querySelector('[data-ai-field="remoteCacheEnabled"]').checked,true);
    assert.match(shadow.querySelector('[data-ai-field="replyPrompt"]').value,/【方案 A（直接权威型）】/);
    shadow.querySelector('.save-ai').click();
    await new Promise(r=>setTimeout(r,0));
    assert.equal(values.aiConfig.dockerDefaultsVersion,2);
    shadow.querySelector('[data-tab="customer"]').click();shadow.querySelector('[data-tab="ai"]').click();
    assert.equal(shadow.querySelector('[data-ai-field="aiDockerUrl"]').value,values.aiConfig.aiDockerUrl);
    assert.equal(shadow.querySelector('[data-ai-field="aiDockerToken"]').value,'');
  }finally{w.ShardXChatExporter?.floatingController?.destroy();await new Promise(r=>setTimeout(r,0));w.close();}
});
