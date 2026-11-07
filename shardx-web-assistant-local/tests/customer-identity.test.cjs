// 1.7.70 identity semantics restored at the user's request. Newer object-only
// JID/single-flight requirements are no longer this editor's contract.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const dir=process.env.CUSTOMER_IDENTITY_SOURCE_DIR || path.join(__dirname,'..');
const content=fs.readFileSync(path.join(dir,'content.js'),'utf8'),bridge=fs.readFileSync(path.join(dir,'page-bridge.js'),'utf8');
function fn(source,name){const m=source.match(new RegExp('^  (?:async )?function '+name+'\\(','m'));assert.ok(m,name);return source.slice(m.index,source.indexOf('\n  }',m.index)+4);}
function bridgeFixture(prefs={getMaybeMePnUser:()=> '10001@c.us'},collection={Chat:{toArray:()=>[]}}){
 const c=vm.createContext({getRequire:()=>name=>{const value={WAWebUserPrefsMeUser:prefs,WAWebCollections:collection}[name];if(value instanceof Error)throw value;return value;}});
 vm.runInContext(['getActiveChat','syncIdentity'].map(n=>fn(bridge,n)).join('\n'),c);return c;
}
test('原1.7.70按标准 Wid.toString 读取账号和当前会话',()=>{
 const c=bridgeFixture({getMaybeMePnUser:()=>({toString:()=> '10001@c.us'})},{Chat:{toArray:()=>[{id:{toString:()=> '20002@c.us'},active:true,name:'SAMPLE'}]}});
 const r=c.syncIdentity();assert.equal(r.accountId,'10001@c.us');assert.equal(r.active.id,'20002@c.us');assert.equal(r.chats[0].name,'SAMPLE');
});
test('原版模块未就绪时返回错误，不臆造客户身份',()=>{
 const c=bridgeFixture(undefined,Error('SAMPLE 模块未就绪'));assert.throws(()=>c.syncIdentity(),/模块未就绪/);
});
test('原版 PN 为空时读取 LID 账号，并支持无活动会话',()=>{
 const c=bridgeFixture({getMaybeMePnUser:()=>null,getMaybeMeLidUser:()=> '10001@lid'});const r=c.syncIdentity();assert.equal(r.accountId,'10001@lid');assert.equal(r.active,null);
});
function contentFixture(){
 const resolvers=[];const header={textContent:'SAMPLE'};const main={querySelector:()=>header};
 const c=vm.createContext({remoteSync:{enabled:true,ready:true,accountId:'10001@c.us',chats:[],activeId:''},document:{querySelector:()=>main},
  callComposeBridge:()=>new Promise(resolve=>resolvers.push(resolve)),currentConversation:()=>({name:'SAMPLE',key:'chat:sample'}),
  normalizeContactKeyPart:v=>String(v).toLowerCase(),contactProfiles:{},contactTags:{},activateTranslationSource(){},refreshConnectionLights(){},scanContactList(){},DEFAULT_AI_CONFIG:{},aiConfig:{},remoteTranslationConfig:null});
 vm.runInContext(fn(content,'canonicalSyncJid')+'\n'+fn(content,'refreshSyncIdentity'),c);return {c,header,resolvers};
}
const result={accountId:'10001@c.us',active:{id:'20002@c.us',name:'SAMPLE'},chats:[]};
test('原版身份版本号丢弃过期响应，最新请求绑定当前客户',async()=>{
 const f=contentFixture();const a=f.c.refreshSyncIdentity(),b=f.c.refreshSyncIdentity();assert.equal(f.resolvers.length,2);
 f.resolvers[0](result);await assert.rejects(a,/账号识别已更新/);f.resolvers[1](result);await b;assert.equal(f.c.remoteSync.activeId,'20002@c.us');
});
test('原版头部发生实际切换时丢弃在途旧客户绑定',async()=>{
 const f=contentFixture();const p=f.c.refreshSyncIdentity();f.header.textContent='其他客户';f.resolvers[0](result);await p;assert.equal(f.c.remoteSync.activeId,'');
});
