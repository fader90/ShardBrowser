const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../../src-tauri/browser-extension/shardx-web-assistant/content.js'),'utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function fixture() {
  const pending=[],cache=new Map(),sent=[],statuses=[];
  const composer={isConnected:true,text:'你好'};
  const state={buttons:[],sourceText:'',firstText:'',firstValue:{},secondValue:{},status:{}};
  const context=vm.createContext({
    readJson:()=>({}),DEFAULT_AI_CONFIG:{},connectionInputDefaults:{},
    performance,console:{info(){}},clearTimeout,
    remoteSync:{accountId:'10001@c.us',configVersion:'v1'},
    translationUsesSyncConnection:()=>true,translationSharesSyncService:()=>false,
    translationServiceConfig:{requestMode:'docker'},
    translationConfig:{cacheEnabled:true,cacheTtlDays:15,outgoingSource:'zh-CN',outgoingTarget:'es'},
    aiConfig:{inputSecondaryLanguage:'es',inputQuaternaryLanguage:'zh-CN'},
    messageTranslationInflight:new Map(),sendingComposers:new Set(),allowNextSendClick:new Set(),
    composerInputStates:new Map([[composer,state]]),
    composerText:node=>node.text,findComposer:()=>composer,currentConversation:()=>({key:'chat-1'}),
    inputTranslationSource:()=> 'zh-CN',inputTranslationReverseSource:()=> 'es',
    shouldTranslateDraft:()=>true,translationEnabled:()=>true,languageLabel:code=>code,assertExtensionConnected(){},rememberOutgoingOriginal(){},
    composerStatus:(_node,text)=>statuses.push(text),
    replaceComposerText:async(node,text)=>{node.text=text;},
    waitForSendButton:async()=>({isConnected:true,click:()=>{sent.push(composer.text);composer.text='';}}),
    isComposerSendButton:()=>true,waitForComposerText:async(node,text)=>node.text===text,
    setComposerInputText:(node,text)=>{node.text=text;},
    isTranslationError:()=>false,
    stableTranslationCacheKey:(s,t,text)=>[s,t,text].join('|'),
    readTranslationCache:(s,t,text)=>cache.get([s,t,text].join('|')) || '',
    writeTranslationCache:(s,t,text,value)=>cache.set([s,t,text].join('|'),value),
    copy:{pendingOutgoing:'翻译中',translateFailed:'失败',serviceUnavailable:'失败'},
    extensionRequest:message=>new Promise(resolve=>pending.push({message,resolve:text=>resolve({ok:true,result:text})})),
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../../src-tauri/browser-extension/shardx-web-assistant/translation-guard.js'),'utf8'),context);
  for(const name of ['isSpanishLikely','detectLanguage','textMatchesLanguage','translationResultMatchesTarget','inputTranslationSettings','fetchTranslation','clearComposerTranslation','requestComposerTranslation','translateComposerInput','translateOutgoingAndSend']) {
    const start=source.search(new RegExp(`  (?:async )?function ${name}\\(`));
    const end=source.indexOf('\n  }',start)+4;
    assert.ok(start>=0 && end>start,name);
    vm.runInContext(source.slice(start,end),context);
  }
  return {context,composer,state,pending,sent,statuses};
}
test('回译未完成时发送复用已完成正译，不等待回译也不再发请求',async()=>{
  const f=fixture();
  const preview=f.context.translateComposerInput(f.composer,f.state);
  assert.equal(f.pending.length,1);
  assert.equal(f.pending[0].message.type,'shardx-translate');
  f.pending[0].resolve('Hola');await tick();
  assert.equal(f.pending.length,2);
  assert.equal(f.pending[1].message.source,'es');
  await f.context.translateOutgoingAndSend(f.composer);
  assert.deepEqual(f.sent,['Hola']);
  assert.equal(f.pending.length,2,'发送没有第三次翻译');
  f.pending[1].resolve('你好');await preview;
  assert.equal(f.state.secondText,'','迟到回译不写入已发送草稿');
});
test('正译正在请求时发送共享同一请求，完成后立即提交，不启动回译',async()=>{
  const f=fixture();
  const preview=f.context.translateComposerInput(f.composer,f.state);
  const sending=f.context.translateOutgoingAndSend(f.composer);
  assert.equal(f.pending.length,1);
  f.pending[0].resolve('Hola');
  await Promise.all([preview,sending]);
  assert.deepEqual(f.sent,['Hola']);assert.equal(f.pending.length,1);
});
test('未开启预览直接发送只发起指定方向普通翻译',async()=>{
  const f=fixture();
  const sending=f.context.translateOutgoingAndSend(f.composer);
  assert.equal(f.pending.length,1);
  assert.equal(f.pending[0].message.source,'zh-CN');
  assert.equal(f.pending[0].message.target,'es');
  f.pending[0].resolve('Hola');await sending;
  assert.deepEqual(f.sent,['Hola']);
});
test('翻译期间修改草稿不发送旧译文',async()=>{
  const f=fixture();const sending=f.context.translateOutgoingAndSend(f.composer);
  f.composer.text='新草稿';f.pending[0].resolve('Hola');await sending;
  assert.deepEqual(f.sent,[]);assert.equal(f.composer.text,'新草稿');
});

test('已完成正译即使未写入缓存也可直接发送，其他语言预览不复用',async()=>{
  const f=fixture();
  f.context.readTranslationCache=()=>'';f.context.writeTranslationCache=()=>{};
  const preview=f.context.translateComposerInput(f.composer,f.state);
  f.pending[0].resolve('Hola');await tick();
  await f.context.translateOutgoingAndSend(f.composer);
  assert.deepEqual(f.sent,['Hola']);assert.equal(f.pending.length,2);
  f.pending[1].resolve('你好');await preview;
  const g=fixture();
  g.state.sourceText='你好';g.state.firstText='Hello';g.state.firstTranslationKey='zh-CN|en|你好';
  const sending=g.context.translateOutgoingAndSend(g.composer);
  assert.equal(g.pending.length,1);g.pending[0].resolve('Hola');await sending;
  assert.deepEqual(g.sent,['Hola']);
});

test('请求中修改发送语言会保留草稿并停止旧方向发送',async()=>{
  const f=fixture();const sending=f.context.translateOutgoingAndSend(f.composer);
  f.context.translationConfig.outgoingTarget='en';f.pending[0].resolve('Hola');await sending;
  assert.deepEqual(f.sent,[]);assert.equal(f.composer.text,'你好');
});

test('发送按钮等待期间切换会话，阻止跨会话发送',async()=>{
  const f=fixture();let ready;
  f.context.waitForSendButton=()=>new Promise(resolve=>{ready=resolve;});
  const sending=f.context.translateOutgoingAndSend(f.composer);
  f.pending[0].resolve('Hola');await tick();
  f.context.currentConversation=()=>({key:'chat-2'});
  ready({isConnected:true,click:()=>f.sent.push('WRONG')});await sending;
  assert.deepEqual(f.sent,[]);assert.match(f.statuses.at(-1),/已停止发送/);
});

test('发送按钮等待期间编辑草稿，保留新文字且不发送',async()=>{
  const f=fixture();let ready;
  f.context.waitForSendButton=()=>new Promise(resolve=>{ready=resolve;});
  const sending=f.context.translateOutgoingAndSend(f.composer);
  f.pending[0].resolve('Hola');await tick();f.composer.text='新的内容';
  ready({isConnected:true,click:()=>f.sent.push('WRONG')});await sending;
  assert.deepEqual(f.sent,[]);assert.equal(f.composer.text,'新的内容');
});

test('重复回车或点击只提交一次，等待输入框清空前保持锁定',async()=>{
  const f=fixture();let ack;
  f.context.waitForSendButton=async()=>({isConnected:true,click:()=>f.sent.push(f.composer.text)});
  f.context.waitForComposerText=()=>new Promise(resolve=>{ack=resolve;});
  const sending=f.context.translateOutgoingAndSend(f.composer);
  f.pending[0].resolve('Hola');await tick();
  assert.equal(f.context.sendingComposers.has(f.composer),true);
  await f.context.translateOutgoingAndSend(f.composer);
  assert.deepEqual(f.sent,['Hola']);assert.equal(f.pending.length,1);
  f.composer.text='';ack(true);await sending;
  assert.equal(f.context.sendingComposers.has(f.composer),false);
  assert.match(f.statuses.at(-1),/已交给 WhatsApp/);
});

test('空译文或错误语言不替换原文，不触发原生发送',async()=>{
  for(const invalid of ['', '中文原文']){
    const f=fixture();f.context.translationResultMatchesTarget=text=>text==='Hola';
    const sending=f.context.translateOutgoingAndSend(f.composer);
    f.pending[0].resolve(invalid);await sending;
    assert.deepEqual(f.sent,[]);assert.equal(f.composer.text,'你好');
  }
});

test('翻译失败保留原文，恢复后能再次发送',async()=>{
  const f=fixture();
  f.context.fetchTranslation=async()=>{throw Error('NETWORK_DOWN');};
  await f.context.translateOutgoingAndSend(f.composer);
  assert.deepEqual(f.sent,[]);assert.equal(f.composer.text,'你好');
  assert.equal(f.context.sendingComposers.has(f.composer),false);
  f.context.fetchTranslation=async()=>'Hola';
  await f.context.translateOutgoingAndSend(f.composer);
  assert.deepEqual(f.sent,['Hola']);
});

test('原生点击未消费译文时不冒充发送成功、不自动重复点击',async()=>{
  const f=fixture();
  f.context.waitForSendButton=async()=>({isConnected:true,click:()=>f.sent.push(f.composer.text)});
  f.context.waitForComposerText=async()=>false;
  const sending=f.context.translateOutgoingAndSend(f.composer);
  f.pending[0].resolve('Hola');await sending;
  assert.deepEqual(f.sent,['Hola']);assert.equal(f.composer.text,'Hola');
  assert.match(f.statuses.at(-1),/尚未确认.*未自动重发/);
});

test('真实目标语校验拒绝服务返回的中文和中西混合内容',async()=>{
  for(const invalid of ['你好','Hola，中文原文']){
    const f=fixture();const sending=f.context.translateOutgoingAndSend(f.composer);
    f.pending[0].resolve(invalid);await sending;
    assert.deepEqual(f.sent,[]);assert.equal(f.composer.text,'你好');
    assert.match(f.statuses.at(-1),/原文未发送/);
  }
});

test('错误语言的旧缓存不能绕过服务请求及最终校验',async()=>{
  const f=fixture();
  f.context.readTranslationCache=()=> '你好';
  const sending=f.context.translateOutgoingAndSend(f.composer);
  assert.equal(f.pending.length,1);f.pending[0].resolve('Hola');await sending;
  assert.deepEqual(f.sent,['Hola']);
});

test('来源配置与草稿不符时自动识别来源，但仍固定目标语言',async()=>{
  const f=fixture();f.context.translationConfig.outgoingSource='en';
  const sending=f.context.translateOutgoingAndSend(f.composer);
  assert.equal(f.pending[0].message.source,'auto');
  assert.equal(f.pending[0].message.target,'es');
  f.pending[0].resolve('Hola');await sending;
  assert.deepEqual(f.sent,['Hola']);
});

test('旧预览包含英西混句时重新翻译，不能直接复用并发送',async()=>{
  const f=fixture();
  Object.assign(f.state,{sourceText:'你好',firstText:'Hola. Yesterday I took my medicine.',firstTranslationKey:'zh-CN|es|你好'});
  const sending=f.context.translateOutgoingAndSend(f.composer);
  assert.equal(f.pending.length,1);
  assert.deepEqual(f.sent,[]);
  f.pending[0].resolve('Hola');await sending;
  assert.deepEqual(f.sent,['Hola']);
});

test('首行翻译失败清除等待文字和无效预览，保留原草稿',async()=>{
  const f=fixture();
  const preview=f.context.translateComposerInput(f.composer,f.state);
  f.pending[0].resolve('Hola，未翻译中文');await preview;
  assert.equal(f.state.firstText,'');
  assert.equal(f.state.firstValue.text,'');
  assert.equal(f.state.secondValue.text,'');
  assert.equal(f.composer.text,'你好');
  assert.match(f.state.status.text,/原文未发送/);
  assert.deepEqual(f.sent,[]);
});

test('关键术语误译时不替换原文、不发送；正确译文才放行',async()=>{
  for(const [output,allowed] of [['El tratamiento de la uretra.',false],['El tratamiento del pene.',true]]){
    const f=fixture();f.composer.text='调理阴茎';
    const sending=f.context.translateOutgoingAndSend(f.composer);
    f.pending[0].resolve(output);await sending;
    assert.deepEqual(f.sent,allowed?[output]:[]);
    if(!allowed)assert.equal(f.composer.text,'调理阴茎');
  }
});

test('旧预览和缓存的关键术语误译不能绕过新请求',async()=>{
  const f=fixture();f.composer.text='调理阴茎';
  Object.assign(f.state,{sourceText:'调理阴茎',firstText:'El tratamiento de la uretra.',firstTranslationKey:'zh-CN|es|调理阴茎'});
  f.context.readTranslationCache=()=> 'El tratamiento de la uretra.';
  const sending=f.context.translateOutgoingAndSend(f.composer);
  assert.equal(f.pending.length,1);assert.deepEqual(f.sent,[]);
  f.pending[0].resolve('El tratamiento del pene.');await sending;
  assert.deepEqual(f.sent,['El tratamiento del pene.']);
});

test('peso: 旧预览和缓存擅加菲律宾时重新翻译，仍有错误则保留原草稿',async()=>{
  const f=fixture();
  const original='2000比索',wrong='2000 pesos filipinos';
  f.composer.text=original;
  Object.assign(f.state,{sourceText:original,firstText:wrong,firstTranslationKey:`zh-CN|es|${original}`});
  f.context.readTranslationCache=()=>wrong;
  const sending=f.context.translateOutgoingAndSend(f.composer);
  assert.equal(f.pending.length,1);
  f.pending[0].resolve(wrong);await sending;
  assert.deepEqual(f.sent,[]);assert.equal(f.composer.text,original);
  const retry=f.context.translateOutgoingAndSend(f.composer);
  f.pending[1].resolve('2000 pesos');await retry;
  assert.deepEqual(f.sent,['2000 pesos']);
});
