const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../content.js'),'utf8');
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
    shouldTranslateDraft:()=>true,languageLabel:code=>code,assertExtensionConnected(){},rememberOutgoingOriginal(){},
    composerStatus:(_node,text)=>statuses.push(text),
    replaceComposerText:async(node,text)=>{node.text=text;},
    findSendButton:()=>({click:()=>sent.push(composer.text)}),
    setComposerInputText:(node,text)=>{node.text=text;},
    isTranslationError:()=>false,translationResultMatchesTarget:()=>true,
    stableTranslationCacheKey:(s,t,text)=>[s,t,text].join('|'),
    readTranslationCache:(s,t,text)=>cache.get([s,t,text].join('|')) || '',
    writeTranslationCache:(s,t,text,value)=>cache.set([s,t,text].join('|'),value),
    copy:{pendingOutgoing:'翻译中',translateFailed:'失败',serviceUnavailable:'失败'},
    extensionRequest:message=>new Promise(resolve=>pending.push({message,resolve:text=>resolve({ok:true,result:text})})),
  });
  for(const name of ['inputTranslationSettings','fetchTranslation','clearComposerTranslation','requestComposerTranslation','translateComposerInput','translateOutgoingAndSend']) {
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
