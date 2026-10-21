const {JSDOM}=require('jsdom'),fs=require('fs'),assert=require('assert/strict'),path=require('path');
const root=path.resolve(__dirname,'..')+path.sep;
const tick=()=>new Promise(r=>setTimeout(r,0));
async function wait(fn){for(let i=0;i<500;i++){if(fn())return;await tick();}throw Error('state check timeout');}
const a='10001@c.us',c='99999@c.us',token='test-only-state-admin-token-1234567',results=[];
function boot(intercept){
 const dom=new JSDOM(fs.readFileSync(root+'admin/index.html','utf8'),{url:'https://example.test/admin/',runScripts:'outside-only'}),w=dom.window,calls=[],downloads=[];
 w.AbortSignal={timeout:()=>undefined,any:signals=>signals[0]};w.Blob=class{constructor(parts){this.parts=parts;}};w.URL.createObjectURL=blob=>{downloads.push(blob.parts.join(''));return 'blob:test';};w.URL.revokeObjectURL=()=>{};w.HTMLAnchorElement.prototype.click=function(){};
 w.fetch=async(url,opts)=>{
  const route=url.split('/').pop(),body=JSON.parse(opts.body);calls.push({route,body,auth:opts.headers.Authorization});
  const override=await intercept?.(route,body,opts);if(override)return override;
  const customer={accountId:body.accountId || a,chatId:body.chatId || c,name:'资料名',profile:{name:'资料名',note:'客户备注',stage:'跟进中'},tags:[{id:'p',name:'重点'}],association:{status:'linked',hasProfile:true,hasBackup:true,profileName:'资料名',backupName:'旧聊天名'}};
  const values={overview:{workspace:'SAMPLE',accountCount:1,customerCount:1,conversationCount:1,messageCount:1},accounts:{accounts:[{accountId:a,customerCount:1}],total:1,hasMore:false,cursor:a},customers:{customers:[{chatId:c,name:'资料名',hasProfile:true,hasBackup:true}],total:1,hasMore:false,cursor:c},customer:{customer},messages:{customer,messages:[{id:'m',text:'消息正文',direction:'incoming'}],total:1,hasMore:false,cursor:1}};
  return {ok:true,status:200,json:async()=>({ok:true,...values[route]})};
 };
 w.eval(fs.readFileSync(root+'admin/admin.js','utf8'));
 const $=id=>w.document.getElementById(id),submit=id=>$(id).dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
 async function login(t=token){$('token').value=t;submit('login-form');await wait(()=>$('read-count').textContent==='1 / 1 条');}
 return {dom,w,$,calls,downloads,submit,login};
}
(async()=>{
 let f=boot();try{await f.login();f.$('chat-query').value='未提交客户草稿';f.$('message-query').value='未提交消息草稿';f.$('refresh').click();await wait(()=>!f.$('refresh').disabled);assert.equal(f.calls.filter(x=>x.route==='customers').at(-1).body.query,'');assert.equal(f.calls.filter(x=>x.route==='messages').at(-1).body.query,'');results.push('Refresh never applies unsubmitted customer/message drafts');
 for(const input of f.w.document.querySelectorAll('[data-profile-field]'))input.checked=input.value==='note';f.$('export-profile-json').click();await wait(()=>f.downloads.length);const data=JSON.parse(f.downloads[0]);assert.deepEqual(data.profile,{note:'客户备注'});assert.equal(data.tags,undefined);assert.equal(data.ownerAccountId,undefined);assert.equal(data.association,undefined);
 for(const input of f.w.document.querySelectorAll('[data-profile-field]'))input.checked=input.value==='identity';f.$('export-profile-json').click();await wait(()=>f.downloads.length===2);const identity=JSON.parse(f.downloads[1]);assert.equal(identity.association.profileName,undefined);assert.equal(identity.association.backupName,undefined);assert.deepEqual(identity.profile,{});results.push('Profile export whitelist excludes name/tags/identity when unchecked; no name via association');
 }finally{f.dom.window.close();}
 let oldBody,hold=true;
 f=boot(async route=>{if(route==='messages' && hold)return {status:401,ok:false,json:()=>new Promise(resolve=>{oldBody=resolve;})};});
 try{f.$('token').value=token;f.submit('login-form');await wait(()=>oldBody);f.$('logout').click();hold=false;await f.login('different-test-only-admin-token-123456');oldBody({ok:false,error:'old unauthorized'});await tick();await tick();assert.equal(f.$('console').hidden,false);assert.equal(f.$('owner-id').textContent,a);results.push('Delayed 401 JSON from old session cannot log out a newer authenticated session');}finally{f.dom.window.close();}
 let inserted=false;
 const initial=Array.from({length:101},(_,i)=>({chatId:String(80000+i)+'@c.us',name:'客户'+i})),incoming=Array.from({length:150},(_,i)=>({chatId:String(20000+i)+'@c.us',name:'新客户'+i}));
 f=boot(async(route,body)=>{if(route!=='customers')return;const rows=(inserted?[...incoming,...initial]:initial).filter(r=>!body.after || r.chatId>body.after);return {ok:true,status:200,json:async()=>({ok:true,customers:rows.slice(0,100),cursor:rows.slice(0,100).at(-1)?.chatId || body.after,total:inserted?251:101,hasMore:rows.length>100})};});
 try{await f.login();f.$('more-chats').click();await wait(()=>f.$('chats').querySelectorAll('button').length===101);f.$('chats').querySelector('[data-chat="80100@c.us"]').click();await wait(()=>f.$('customer-id').textContent==='80100@c.us');inserted=true;f.$('refresh').click();await wait(()=>!f.$('refresh').disabled);assert.equal(f.$('customer-id').textContent,'80100@c.us');results.push('New customers inserted before selected page do not change selection on refresh');}finally{f.dom.window.close();}
 let release,delay=false,failAccounts=false;
 f=boot(async route=>{
  if(route==='accounts' && failAccounts)throw Error('SAMPLE 目录暂不可用');
  if(route==='customers' && delay)return new Promise(resolve=>{release=()=>resolve({ok:true,status:200,json:async()=>({ok:true,customers:[{chatId:c,name:'资料名'}],total:1,hasMore:false,cursor:c})});});
 });
 try{await f.login();f.$('chats').querySelector('button').click();await wait(()=>f.$('read-count').textContent==='1 / 1 条');delay=true;f.$('refresh').click();await wait(()=>release);f.$('close-detail').click();assert.equal(f.$('workbench').dataset.detail,'false');release();await wait(()=>!f.$('refresh').disabled);assert.equal(f.$('workbench').dataset.detail,'false');results.push('Returning to directory during refresh is not undone by delayed response');
 delay=false;failAccounts=true;f.$('refresh').click();await wait(()=>!f.$('refresh').disabled);assert.equal(f.$('owner-id').textContent,a);assert.equal(f.$('customer-id').textContent,c);assert.match(f.$('customer-profile').textContent,/客户备注/);assert.equal(f.$('accounts-retry').hidden,false);results.push('Refresh failure retains the selected customer and previously loaded profile');
 }finally{f.dom.window.close();}
 console.log(results.join('\n'));
})().catch(e=>{console.error(e);process.exitCode=1;});
