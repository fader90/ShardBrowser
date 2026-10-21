const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

function contentCache(values = {}) {
  const source = read('content.js');
  const start = source.indexOf('  function legacyTranslationCacheKey(');
  const end = source.indexOf('\n  function findOutgoingOriginal(', start);
  assert.ok(start >= 0 && end > start);
  const storage = { ...values };
  const context = vm.createContext({
    STORAGE: { translationCache: 'translation-cache' },
    translationConfig: { cacheEnabled: true, cacheTtlDays: 15 },
    translationServiceConfig: {
      requestMode: 'docker', dockerUrl: 'https://cache.example', provider: 'google',
      fallbackOrder: ['gemini', 'groq', 'zhipu'], googleService: 'google-free',
      geminiModel: 'gemini-3.1-flash-lite', groqModel: 'llama-3.3-70b-versatile', zhipuModel: 'GLM-4-Flash',
    },
    remoteSync: { enabled: true, ready: true, url: 'https://cache.example', accountId: 'account-a', configVersion: 'runtime-1' },
    translationUsesSyncConnection: () => false,
    translationSharesSyncService: () => true,
    currentConversation: () => ({ name: 'Customer', key: 'chat-1' }),
    messageId: () => 'message-1',
    copy: { unknownCustomer: '未知客户' },
    normalizeTranslationFallbackOrder: (order, provider = 'google') => [...new Set([...(Array.isArray(order) ? order : []), 'google', 'gemini', 'groq', 'zhipu'])].filter(item => item !== provider),
    readJson: (_key, fallback) => storage['translation-cache'] || fallback,
    writeJson: (_key, value) => { storage['translation-cache'] = value; },
  });
  vm.runInContext(source.slice(start, end), context);
  return { context, storage };
}

function worker(values = {}, request = async () => ({ ok: true, json: async () => ({ text: 'translated' }) })) {
  const runtime = { onMessage: { addListener(listener) { this.listener = listener; } }, lastError: null };
  const storage = {
    get(key, callback) {
      const result = typeof key === 'string' ? { [key]: values[key] } : { ...key, ...values };
      callback?.(result);
      return Promise.resolve(result);
    },
    set(change, callback) {
      Object.assign(values, change);
      callback?.();
      return Promise.resolve();
    },
  };
  const context = vm.createContext({
    chrome: { runtime, storage: { local: storage } }, URL, URLSearchParams,
    AbortSignal, AbortController, setTimeout, clearTimeout,
    fetch: request,
  });
  vm.runInContext(read('background.js'), context);
  return { context, values };
}

test('成功译文跨账号和刷新仍命中新缓存，旧版账号键自动迁移', () => {
  const { context, storage } = contentCache();
  const text = '  Hola   mundo  ';
  const key = context.stableTranslationCacheKey('es', 'zh-CN', text);
  context.writeTranslationCache('es', 'zh-CN', text, '你好，世界');
  context.remoteSync.accountId = 'account-b';
  assert.equal(context.stableTranslationCacheKey('es', 'zh-CN', text), key);
  assert.equal(context.readTranslationCache('es', 'zh-CN', text), '你好，世界');

  const legacyKey = 'v5|old-account|es|zh-CN|hola mundo';
  const old = contentCache({ 'translation-cache': { [legacyKey]: { createdAt: Date.now(), persistent: true, value: '你好，世界' } } });
  assert.equal(old.context.readTranslationCache('es', 'zh-CN', 'Hola mundo'), '你好，世界');
  const migratedKey = old.context.stableTranslationCacheKey('es', 'zh-CN', 'Hola mundo');
  assert.equal(old.storage['translation-cache'][migratedKey].value, '你好，世界');
  assert.ok(storage['translation-cache'][key]);
});

test('切换账号不会让 Docker 后台再次请求普通翻译接口', async () => {
  const calls = [];
  const instance = worker({}, async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    return { ok: true, json: async () => url.endsWith('/v1/config') ? { version: 'runtime-1' } : { text: 'Hola, encantado.' } };
  });
  await instance.context.setTranslationServiceConfig({ requestMode: 'docker', dockerUrl: 'https://cache.example', dockerToken: 'test-token' });
  const base = { text: 'Hola', source: 'es', target: 'zh-CN', configVersion: 'runtime-1', cache: { enabled: true, ttlDays: 15 } };
  assert.equal(await instance.context.translateRouted({ ...base, accountId: 'account-a' }), 'Hola, encantado.');
  assert.equal(await instance.context.translateRouted({ ...base, accountId: 'account-b' }), 'Hola, encantado.');
  assert.equal(calls.filter(call=>call.url.endsWith('/v1/config')).length,2);
  assert.equal(calls.filter(call=>call.url.endsWith('/v1/translate')).length,1);
  assert.ok(calls.every(call=>new URL(call.url).origin==='https://cache.example'));
});

test('独立Docker模式合并配置版本查询，避免每条翻译重复往返',async()=>{
  const calls=[];
  const instance=worker({},async(url,options)=>{
    calls.push({url,body:JSON.parse(options.body)});
    return {ok:true,json:async()=>url.endsWith('/v1/config')?{ok:true,version:'runtime-3'}:{ok:true,text:'Hola'}};
  });
  await instance.context.setTranslationServiceConfig({requestMode:'docker',dockerUrl:'https://cache.example',dockerToken:'test-token'});
  const base={accountId:'10001@c.us',source:'zh-CN',target:'es',cache:{enabled:false}};
  assert.equal(await instance.context.translateRouted({...base,text:'第一句'}),'Hola');
  assert.equal(await instance.context.translateRouted({...base,text:'第二句'}),'Hola');
  assert.equal(calls.filter(call=>call.url.endsWith('/v1/config')).length,1);
  assert.equal(calls.filter(call=>call.url.endsWith('/v1/translate')).length,2);
});

test('普通翻译使用自己的 Docker 地址和令牌，不转发到客户同步连接',async()=>{
  const calls=[];let syncReads=0;
  const instance=worker({},async(url,options)=>{
    calls.push({url,auth:options.headers.Authorization,body:JSON.parse(options.body)});
    return {ok:true,json:async()=>url.endsWith('/v1/config')?{ok:true,version:'translation-v4'}:{ok:true,text:'Hola local'}};
  });
  await instance.context.setTranslationServiceConfig({requestMode:'docker',dockerUrl:'http://10.0.0.18:8999',dockerToken:'SAMPLE-translation-token'});
  instance.context.syncConnection=async()=>{syncReads++;return {enabled:true,url:'https://sync.example',token:'SAMPLE-sync-token'};};
  assert.equal(await instance.context.translateRouted({accountId:'10001@c.us',requestId:'tr-sample',text:'你好',source:'zh-CN',target:'es',configVersion:'sync-v99',cache:{enabled:false}}),'Hola local');
  assert.ok(calls.every(call=>call.url.startsWith('http://10.0.0.18:8999/')));
  assert.ok(calls.every(call=>call.auth==='Bearer SAMPLE-translation-token'));
  assert.equal(calls.filter(call=>call.url.endsWith('/v1/config')).length,1);
  assert.equal(calls.filter(call=>call.url.endsWith('/v1/translate')).length,1);
  assert.equal(syncReads,1,'只读取同步连接用于比较配置版本，没有向其发送翻译');
});

test('翻译 Docker 地址更换后不沿用旧服务令牌',async()=>{
  const instance=worker();
  await instance.context.setTranslationServiceConfig({requestMode:'docker',dockerUrl:'https://old.example',dockerToken:'SAMPLE-old-token'});
  await instance.context.setTranslationServiceConfig({requestMode:'docker',dockerUrl:'https://old.example'});
  assert.equal((await instance.context.getTranslationServiceConfig()).dockerToken,'SAMPLE-old-token');
  await instance.context.setTranslationServiceConfig({requestMode:'docker',dockerUrl:'https://new.example'});
  assert.equal((await instance.context.getTranslationServiceConfig()).dockerToken,'');
});

test('Docker普通翻译复用同步到的配置版本，不额外请求/v1/config', async () => {
  const calls=[];
  const instance=worker({},async(url,options)=>{
    calls.push({url,body:JSON.parse(options.body)});
    return {ok:true,json:async()=>({ok:true,text:'Hola'})};
  });
  await instance.context.setTranslationServiceConfig({requestMode:'docker',dockerUrl:'https://cache.example',dockerToken:'test-token'});
  instance.context.syncConnection=async()=>({enabled:true,url:'https://cache.example',token:'test-token'});
  const base={accountId:'10001@c.us',text:'你好',source:'zh-CN',target:'es',cache:{enabled:true,ttlDays:15}};
  assert.equal(await instance.context.translateRouted({...base,configVersion:'runtime-1'}),'Hola');
  assert.equal(await instance.context.translateRouted({...base,configVersion:'runtime-2'}),'Hola');
  assert.equal(await instance.context.translateRouted({...base,configVersion:'runtime-1'}),'Hola');
  assert.equal(calls.length,2);
  assert.ok(calls.every(call=>call.url.endsWith('/v1/translate')));
});

test('模型或远程配置版本变化会生成新的缓存键', () => {
  const { context } = contentCache();
  const original = context.stableTranslationCacheKey('es', 'zh-CN', 'Hola');
  context.translationServiceConfig.geminiModel = 'gemini-new-model';
  const modelChanged = context.stableTranslationCacheKey('es', 'zh-CN', 'Hola');
  context.remoteSync.configVersion = 'runtime-2';
  const runtimeChanged = context.stableTranslationCacheKey('es', 'zh-CN', 'Hola');
  assert.notEqual(modelChanged, original);
  assert.notEqual(runtimeChanged, modelChanged);
});

test('同步模式尚无配置版本时直发翻译，复用连接且不缓存未知版本',async()=>{
  const calls=[];
  const instance=worker({},async()=>{throw Error('不应查询配置');});
  instance.context.getTranslationServiceConfig=async()=>({requestMode:'docker',dockerUrl:'',dockerToken:''});
  const connection={enabled:true,url:'https://cache.example',token:'test-token'};
  instance.context.syncConnection=async()=>connection;
  instance.context.syncTranslate=async(message,current)=>{
    assert.equal(current,connection);calls.push(message);return 'Hola';
  };
  const base={accountId:'10001@c.us',text:'你好',source:'zh-CN',target:'es',cache:{enabled:true}};
  await instance.context.translateRouted(base);await instance.context.translateRouted(base);
  assert.equal(calls.length,2);
});
