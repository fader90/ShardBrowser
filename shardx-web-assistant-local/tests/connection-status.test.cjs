const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const {webcrypto}=require('node:crypto');

test('local translation and AI stay independent from remote customer sync; probes deduplicate and reports contain no credentials',async()=>{
  const calls=[],saved={};
  const token='SAMPLE-private-credential-123456';
  const context=vm.createContext({
    URL,AbortSignal,performance,TextEncoder,crypto:webcrypto,chrome:{runtime:{getManifest:()=>({version:'1.7.32'})}},
    getTranslationServiceConfig:async()=>({requestMode:'docker',dockerUrl:'http://10.0.0.10:8999',dockerToken:token}),
    readStorage:async key=>saved[key],writeStorage:async(key,value)=>{saved[key]=value;},
    normalizeAiConfig:()=>({requestMode:'docker',aiDockerUrl:'http://10.0.0.10:8999',aiDockerToken:token}),
    syncConfigured:()=>true,
    syncConnection:async()=>({enabled:true,url:'https://remote.example',token:'SAMPLE-remote-credential-123456'}),
    isLocalDockerHost:host=>host==='10.0.0.10',
    fetch:async(url,options)=>{calls.push({url,options});return {ok:true,status:200,json:async()=>({ok:true,received:true})};},
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../connection-status.js'),'utf8'),context);
  const result=await context.connectionSnapshot({accountId:'10001@c.us',backup:{enabled:true,autoBackup:false}});
  assert.deepEqual(Array.from(result.connections,item=>item.location),['local','local','remote']);
  assert.ok(result.connections.every(item=>item.status==='ok'));
  assert.equal(calls.filter(item=>item.url.endsWith('/v1/config')).length,2);
  assert.equal(calls.filter(item=>item.url.endsWith('/v1/connections/report')).length,2);
  for(const call of calls.filter(item=>item.url.endsWith('/v1/connections/report'))){
    assert.doesNotMatch(call.options.body,/SAMPLE-|credential|token/i);
    assert.equal(JSON.parse(call.options.body).backup.autoBackup,false);
  }
  assert.doesNotMatch(JSON.stringify(result),/SAMPLE-|credential|token/i);
  await context.connectionSnapshot({accountId:'10001@c.us',backup:{enabled:true,autoBackup:false}});
  assert.equal(calls.length,6);
});

test('Docker状态探测返回普通翻译和AI的热配置，含翻译服务商与兜底顺序',async()=>{
  const config={translation:{incomingTarget:'fr',autoIncoming:false,inputTranslationMode:'manual'},translationService:{provider:'zhipu',fallbackOrder:['groq','gemini'],zhipuModel:'GLM-server'},ai:{rolePrompt:'SERVER hot role',contextMessageCount:12,cacheEnabled:false,inputSelector:'#server'},configured:{zhipu:true}};
  const token='SAMPLE-route-config-token-1234567890';
  const context=vm.createContext({URL,AbortSignal,performance,TextEncoder,crypto:webcrypto,chrome:{runtime:{getManifest:()=>({version:'1.7.37'})}},
    getTranslationServiceConfig:async()=>({requestMode:'docker',dockerUrl:'http://10.0.0.10:8999',dockerToken:token}),
    normalizeAiConfig:()=>({requestMode:'docker',aiDockerUrl:'http://10.0.0.10:8999',aiDockerToken:token}),syncConnection:async()=>({enabled:false}),syncConfigured:()=>false,
    readStorage:async()=>undefined,writeStorage:async()=>{},isLocalDockerHost:()=>true,
    fetch:async url=>({ok:true,status:200,json:async()=>url.endsWith('/v1/connections/settings')?{ok:true}:{ok:true,version:'runtime-v4',config,configured:config.configured}}),
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../connection-status.js'),'utf8'),context);
  const result=await context.connectionSnapshot({accountId:'10001@c.us'});
  assert.equal(result.translationDefaults.incomingTarget,'fr');assert.equal(result.translationDefaults.inputTranslationMode,'manual');
  assert.equal(result.translationServiceDefaults.provider,'zhipu');assert.deepEqual(Array.from(result.translationServiceDefaults.fallbackOrder),['groq','gemini']);
  assert.equal(result.aiDefaults.contextMessageCount,12);assert.equal(result.aiDefaults.inputSelector,'#server');
  assert.equal(result.translationServiceConfigured.zhipu,true);
  assert.doesNotMatch(JSON.stringify(result),/SAMPLE-route-config-token/);
});

test('Docker状态探测返回.env模型默认值、兜底值和缓存策略版本',async()=>{
  const token='SAMPLE-model-config-token-1234567890',modelConfig={version:'model-v2',effectiveAi:{model:'gemini-hot',voiceModel:'voice-hot',fallbackModel:'fallback-hot',fallbackVoiceModel:'fallback-voice-hot',cacheTtlDays:11},cachePolicy:{CACHE_DEFAULT_TTL_DAYS:11,CACHE_MAX_ENTRIES_PER_NAMESPACE:8000}};
  const context=vm.createContext({URL,AbortSignal,performance,TextEncoder,crypto:webcrypto,chrome:{runtime:{getManifest:()=>({version:'1.7.39'})}},
    getTranslationServiceConfig:async()=>({requestMode:'docker',dockerUrl:'http://10.0.0.10:8999',dockerToken:token}),normalizeAiConfig:()=>({requestMode:'docker',aiDockerUrl:'http://10.0.0.10:8999',aiDockerToken:token}),syncConnection:async()=>({enabled:false}),syncConfigured:()=>false,
    readStorage:async()=>undefined,writeStorage:async()=>{},isLocalDockerHost:()=>true,
    fetch:async()=>({ok:true,status:200,json:async()=>({ok:true,version:'runtime-v2',config:{ai:{cacheEnabled:false},translation:{},translationService:{provider:'zhipu',fallbackOrder:['groq','gemini']}},modelConfig,configured:{}})}),
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../connection-status.js'),'utf8'),context);
  const result=await context.connectionSnapshot({accountId:'10001@c.us'});
  assert.equal(result.aiModelConfigVersion,'model-v2');assert.equal(result.aiModelDefaults.model,'gemini-hot');assert.equal(result.aiModelDefaults.fallbackModel,'fallback-hot');assert.equal(result.aiModelDefaults.cacheTtlDays,11);
});

test('已应用路由固定配置来源，切换地址后不会接受第二台服务覆盖；错误项不阻塞其他路由',async()=>{
  const values={},applied=[],queries=[];
  let translation={requestMode:'docker',dockerUrl:'http://10.0.0.10:8999',dockerToken:'SAMPLE-controller-token-123456789'};
  let ai={requestMode:'docker',aiDockerUrl:'http://10.0.0.10:8999',aiDockerToken:'SAMPLE-controller-token-123456789'};
  let revision='v1';
  const context=vm.createContext({URL,AbortSignal,performance,TextEncoder,crypto:webcrypto,
    chrome:{runtime:{getManifest:()=>({host_permissions:['http://10.0.0.10/*','http://10.0.0.22/*']})}},
    getTranslationServiceConfig:async()=>translation,normalizeAiConfig:()=>ai,
    syncConnection:async()=>({enabled:false}),syncConfigured:()=>false,
    readStorage:async key=>values[key],writeStorage:async(key,value)=>{values[key]=value;},isLocalDockerHost:()=>true,
    setTranslationServiceConfig:async value=>{translation=value;applied.push('translation');},setAiConfig:async value=>{ai=value;applied.push('ai');},
    fetch:async url=>{queries.push(url);return {ok:true,json:async()=>({ok:true,version:revision,routes:{translation:{url:'http://10.0.0.22:8999',token:'SAMPLE-new-token-123456789012'},ai:{url:'http://10.0.0.22:8999',token:'SAMPLE-new-token-123456789012'},sync:{url:'https://not-granted.example',token:'SAMPLE-remote-token-1234567890'}}})};},
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../connection-status.js'),'utf8'),context);
  assert.equal(await context.applyServerConnectionSettings(),true);
  assert.deepEqual(applied,['translation','ai']);
  assert.equal(translation.dockerUrl,'http://10.0.0.22:8999');
  vm.runInContext('connectionSettingsCheckedAt=0',context);revision='v2';
  assert.equal(await context.applyServerConnectionSettings(),false);
  assert.equal(queries.at(-1),'http://10.0.0.10:8999/v1/connections/settings');
  assert.equal(applied.length,2,'same route content does not repeatedly overwrite personal connection choices');
  assert.equal(vm.runInContext('connectionRoutingErrors.length',context),1);
});

test('个人保存不改变热配置来源，用户主动更换管理连接时才迁移来源',async()=>{
  const values={'niuniu.connection.authority.v2':{role:'translation',url:'http://10.0.0.10:8999',token:'SAMPLE-old-token'}};
  const config={requestMode:'docker',dockerUrl:'http://10.0.0.22:8999',dockerToken:'SAMPLE-new-token'};
  const context=vm.createContext({readStorage:async key=>values[key],writeStorage:async(key,value)=>{values[key]=value;},getTranslationServiceConfig:async()=>config});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../connection-status.js'),'utf8'),context);
  await context.noteManualConnectionChange('translation',{url:config.dockerUrl,token:config.dockerToken,enabled:true});
  assert.equal(values['niuniu.connection.authority.v2'].url,'http://10.0.0.10:8999');
  await context.noteManualConnectionChange('translation',{url:'http://10.0.0.10:8999',token:'SAMPLE-old-token',enabled:true});
  assert.equal(values['niuniu.connection.authority.v2'].url,'http://10.0.0.22:8999');
});

test('后台地址热配置实际更新三套连接，跨地址不能继承旧令牌',async()=>{
  const values={},writes=[];
  let translation={requestMode:'docker',dockerUrl:'http://10.0.0.10:8999',dockerToken:'SAMPLE-local-token-1234567890'};
  let ai={requestMode:'docker',aiDockerUrl:'http://10.0.0.10:8999',aiDockerToken:'SAMPLE-local-token-1234567890'};
  let sync={enabled:true,url:'http://10.0.0.10:8999',token:'SAMPLE-local-token-1234567890'};
  const context=vm.createContext({URL,AbortSignal,performance,TextEncoder,crypto:webcrypto,
    chrome:{runtime:{getManifest:()=>({host_permissions:['http://10.0.0.10/*','https://remote.example/*']})}},
    getTranslationServiceConfig:async()=>translation,syncConnection:async()=>sync,syncConfigured:()=>true,
    normalizeAiConfig:()=>ai,readStorage:async key=>values[key],writeStorage:async(key,value)=>{values[key]=value;},
    setTranslationServiceConfig:async next=>{translation=next;writes.push('translation');},
    setAiConfig:async next=>{ai=next;writes.push('ai');},SYNC_CONNECTION_KEY:'sync',
    syncStorageSet:async(_key,next)=>{sync=next;writes.push('sync');},
    isLocalDockerHost:host=>host==='10.0.0.10',
    fetch:async()=>({ok:true,json:async()=>({ok:true,version:'v2',routes:{translation:{url:'http://10.0.0.10:8999'},ai:{url:'http://10.0.0.10:8999'},sync:{url:'https://remote.example',token:'SAMPLE-remote-token-1234567890'}}})}),
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../connection-status.js'),'utf8'),context);
  assert.equal(await context.applyServerConnectionSettings(),true);
  assert.deepEqual(writes,['translation','ai','sync']);
  assert.equal(sync.url,'https://remote.example');
  assert.equal(sync.token,'SAMPLE-remote-token-1234567890');
  assert.equal(translation.dockerToken,'SAMPLE-local-token-1234567890');
  assert.equal(await context.applyServerConnectionSettings(),false);
});

function deliveryFixture({invalidClientId,failRemote=false,acknowledged=true}={}) {
  const values={"niuniu.connection.clientId.v1":invalidClientId};
  const calls=[];let now=1000000,remoteFailed=failRemote;
  class Clock extends Date {static now(){return now;}}
  const token='SAMPLE-delivery-private-token-1234567890';
  const runtime={lastError:null,getManifest:()=>({version:'1.7.36'}),onMessage:{addListener(){}}};
  const context=vm.createContext({URL,URLSearchParams,TextEncoder,crypto:webcrypto,performance,AbortSignal,AbortController,Blob,setTimeout,clearTimeout,Date:Clock,
    chrome:{runtime,storage:{local:{get(key,callback){callback?.({[key]:values[key]});},set(change,callback){Object.assign(values,change);callback?.();}}}},
    fetch:async(url,options)=>{
      calls.push({url,body:options.body});
      if(url.endsWith('/v1/connections/report')){const fail=remoteFailed&&url.startsWith('https://remote.example');return {ok:!fail,status:fail?400:200,json:async()=>fail?{ok:false,error:'连接状态报告格式无效：clientId'}:{ok:true,...(acknowledged?{received:true}:{})}};}
      return {ok:true,status:200,json:async()=>({ok:true,config:{}})};
    },
  });
  for(const file of ['background.js','connection-status.js'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../'+file),'utf8'),context);
  context.getTranslationServiceConfig=async()=>({requestMode:'docker',dockerUrl:'http://10.0.0.10:8999',dockerToken:token});
  context.normalizeAiConfig=()=>({requestMode:'docker',aiDockerUrl:'http://10.0.0.10:8999',aiDockerToken:token});
  context.syncConnection=async()=>({enabled:true,url:'https://remote.example',token});context.syncConfigured=()=>true;
  return {context,values,calls,advance:milliseconds=>{now+=milliseconds;},recover:()=>{remoteFailed=false;}};
}

test('真实存储函数保留字符串标记，首次生成设备ID并在重启后沿用',async()=>{
  const f=deliveryFixture();
  await f.context.writeStorage('SAMPLE-string-marker','version-one');
  assert.equal(await f.context.readStorage('SAMPLE-string-marker'),'version-one');
  await f.context.writeStorage('SAMPLE-boolean',false);assert.equal(await f.context.readStorage('SAMPLE-boolean'),false);
  const first=await f.context.connectionSnapshot({accountId:'10001@c.us'});
  assert.ok(first.reporting.every(item=>item.status==='ok'));
  const reports=f.calls.filter(call=>call.url.endsWith('/v1/connections/report')).map(call=>JSON.parse(call.body));
  assert.equal(reports.length,2);assert.equal(typeof reports[0].clientId,'string');
  assert.match(reports[0].clientId,/^[a-z0-9-]{36}$/);assert.equal(reports[0].clientId,reports[1].clientId);
  const restarted=deliveryFixture({invalidClientId:f.values['niuniu.connection.clientId.v1']});
  await restarted.context.connectionSnapshot({accountId:'10001@c.us'});
  const after=JSON.parse(restarted.calls.find(call=>call.url.endsWith('/v1/connections/report')).body);
  assert.equal(after.clientId,reports[0].clientId);
});

test('损坏的对象设备ID自动重建；失败目的地单独退避，不重复发送已成功目的地',async()=>{
  const f=deliveryFixture({invalidClientId:{},failRemote:true});
  const request={accountId:'10001@c.us'};
  let result=await f.context.connectionSnapshot(request);
  assert.ok(result.connections.every(item=>item.status==='ok'));
  assert.equal(result.reporting.find(item=>item.url==='https://remote.example').error,'format');
  assert.equal(typeof f.values['niuniu.connection.clientId.v1'],'string');
  for(let i=0;i<4;i++){f.advance(5000);await f.context.connectionSnapshot(request);}
  assert.equal(f.calls.filter(call=>call.url.endsWith('/v1/connections/report')).length,2,'20秒内不因页面扫描重复重试');
  f.recover();f.advance(11000);result=await f.context.connectionSnapshot(request);
  assert.ok(result.reporting.every(item=>item.status==='ok'));
  assert.equal(f.calls.filter(call=>call.url.startsWith('http://10.0.0.10')&&call.url.endsWith('/v1/connections/report')).length,1);
  assert.equal(f.calls.filter(call=>call.url.startsWith('https://remote.example')&&call.url.endsWith('/v1/connections/report')).length,2);
});

test('HTTP200但没有入库确认不当成上报成功',async()=>{
  const f=deliveryFixture({acknowledged:false});
  const result=await f.context.connectionSnapshot({accountId:'10001@c.us'});
  assert.ok(result.reporting.every(item=>item.status==='error'));
  assert.ok(result.connections.every(item=>item.status==='ok'));
});
