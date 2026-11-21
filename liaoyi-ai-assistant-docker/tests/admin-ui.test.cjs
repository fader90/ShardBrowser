const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require('jsdom');
const html=fs.readFileSync(path.join(__dirname,'../admin/index.html'),'utf8');
const source=fs.readFileSync(path.join(__dirname,'../admin/admin.js'),'utf8');
const stylesheet=fs.readFileSync(path.join(__dirname,'../admin/admin.css'),'utf8');
const defaults=JSON.parse(fs.readFileSync(path.join(__dirname,'../runtime-defaults.json'),'utf8'));
const token='test-only-admin-ui-token-1234567890';
const a='10001@c.us',b='10002@c.us',chat='20001@c.us';
const clone=x=>JSON.parse(JSON.stringify(x));
const tick=()=>new Promise(r=>setTimeout(r,0));
async function wait(fn){for(let i=0;i<100;i++){if(fn())return;await tick();}throw Error('界面未完成预期操作');}
function boot(override) {
  const dom=new JSDOM(html,{url:'https://archive.example.test/admin/',runScripts:'outside-only'}),w=dom.window,calls=[],downloads=[],filenames=[];
  w.AbortSignal={timeout:()=>undefined,any:signals=>signals[0]};
  let tickAutomatic;const interval=w.setInterval.bind(w);w.setInterval=(callback,ms)=>{if(ms===5000)tickAutomatic=callback;return interval(callback,ms);};
  w.Blob=class{constructor(parts){this.parts=parts;}};
  w.URL.createObjectURL=blob=>{downloads.push(blob.parts.join(''));return 'blob:sample';};w.URL.revokeObjectURL=()=>{};
  const anchorClick=w.HTMLAnchorElement.prototype.click;
  w.HTMLAnchorElement.prototype.click=function(){if(this.download)filenames.push(this.download);else anchorClick.call(this);};
  w.fetch=async(url,options)=>{
    const body=JSON.parse(options.body),route=url.split('/').at(-1);calls.push({route,body,auth:options.headers.Authorization});
    let data=override?await override(route,body):undefined;
    if(data===undefined){
      if(route==='connections')data={reports:[]};
      if(route==='snapshots')data={enabled:true,intervalMinutes:60,directory:'/snapshots',total:1,recent:[{name:'snapshot-test',createdAt:'2026-11-02T00:00:00Z',sha256:'abc',bytes:1000}]};
      if(route==='overview')data={workspace:'default',accountCount:2,conversationCount:2,messageCount:104,lastBackupAt:Date.now()};
      if(route==='runtime-config')data={pathConfigured:true,stale:false,config:{ai:{contextMessageCount:'all'},backup:{enabled:true,autoBackup:true,intervalSeconds:5}}};
      if(route==='secrets')data={pathConfigured:true,stale:false,configured:{},overridden:{}};
      if(route==='model-config')data={pathConfigured:true,stale:false,config:{GEMINI_DEFAULT_TEXT_MODEL:'gemini-test',OPENAI_DEFAULT_TEXT_MODEL:'gpt-test',CACHE_DEFAULT_TTL_DAYS:15,CACHE_MAX_ENTRIES_PER_NAMESPACE:100000}};
      if(route==='models')data={provider:body.provider,kind:body.kind,models:[{id:'model-from-list',displayName:'Model from list'}]};
      if(route==='translation-models')data={provider:body.provider,models:[{id:body.provider+'-translation-model',displayName:'Translation model'}]};
      if(route==='translation-test')data={text:'Hola',durationMs:12};
      if(route==='accounts')data={accounts:[{accountId:a,conversationCount:1,messageCount:102},{accountId:b,conversationCount:1,messageCount:2}],total:2,cursor:b,hasMore:false};
      if(route==='customers')data={customers:[{chatId:chat,name:body.accountId===a?'客户甲':'客户乙',associationStatus:'linked',messageCount:body.accountId===a?102:2,preview:'已备份消息'}],summary:{linked:1,profileOnly:0,backupOnly:0,nameMismatch:0},total:1,cursor:chat,hasMore:false};
      if(route==='messages'){
        if(body.chatId==='20003@c.us'){data={accountId:body.accountId,chatId:body.chatId,messages:[],total:0,cursor:0,hasMore:false,customer:{accountId:body.accountId,chatId:body.chatId,name:'只有资料的客户',profile:{note:'客户备注'},tags:[],association:{workspace:'default',accountId:body.accountId,chatId:body.chatId,recordKey:'contact:'+body.chatId,status:'profile-only',hasProfile:true,hasBackup:false,profileName:'只有资料的客户',backupName:''}}};}
        else {
        const total=body.accountId===a?102:2,start=body.after || 0,end=Math.min(total,start+100);
        data={accountId:body.accountId,chatId:chat,messages:Array.from({length:end-start},(_,i)=>({id:'m'+(start+i),text:(body.accountId===a?'甲正文':'乙正文')+(start+i),direction:'incoming',sender:'客户',time:'12:00',originalText:'输入原文',translations:[{label:'译文',text:'你好'}],attachments:[]})),total,cursor:end,hasMore:end<total,customer:{accountId:body.accountId,chatId:chat,name:'客户',profile:{note:'客户备注'},tags:[{name:'重点客户'}],association:{workspace:'default',accountId:body.accountId,chatId:chat,recordKey:'contact:'+chat,status:'linked',hasProfile:true,hasBackup:true,profileName:body.accountId===a?'新资料名称':'客户甲',backupName:body.accountId===a?'旧聊天名称':'客户甲',nameMismatch:body.accountId===a}}};
        }
      }
    }
    if(route==='runtime-config')data={defaults,...data};
    if(data.status===401)return {status:401,ok:false,json:async()=>({ok:false,error:'管理令牌无效'})};
    return {status:200,ok:true,json:async()=>({ok:true,...clone(data)})};
  };
  w.eval(source);
  const $=id=>w.document.getElementById(id);
  const submit=id=>$(id).dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
  const login=async()=>{$('token').value=token;submit('login-form');await wait(()=>$('read-count').textContent.includes('100 / 102'));};
  return {dom,w,$,calls,downloads,filenames,submit,login,poll:()=>tickAutomatic()};
}
test('服务器管理页登录后列出全部账号、显示正确归属、客户资料和译文',async()=>{
  const f=boot();try{
    await f.login();
    assert.equal(f.$('console').hidden,false);assert.equal(f.$('token').value,'');
    assert.equal(f.$('accounts').querySelectorAll('[data-account]').length,2);
    assert.equal(f.$('owner-id').textContent,a);assert.equal(f.$('customer-id').textContent,chat);
    assert.match(f.$('customer-profile').textContent,/客户备注.*重点客户/);
    assert.match(f.$('messages').textContent,/输入原文.*你好/s);
    assert.ok(f.calls.every(c=>c.auth==='Bearer '+token));assert.equal(f.w.localStorage.length,0);assert.equal(f.w.sessionStorage.length,1);
    f.$('accounts').querySelector(`[data-account="${b}"]`).click();await wait(()=>f.$('messages').textContent.includes('乙正文'));
    assert.equal(f.$('owner-id').textContent,b);assert.doesNotMatch(f.$('messages').textContent,/甲正文/);
  }finally{f.dom.window.close();}
});
test('管理页跨页全部导出及字段白名单，未选信息不进入文件',async()=>{
  const f=boot();try{
    await f.login();f.$('export-json').click();await wait(()=>f.downloads.length===1);
    let data=JSON.parse(f.downloads[0]);assert.equal(data.messageCount,102);assert.equal(data.ownerAccountId,a);assert.equal(data.contact.account,chat);
    assert.equal(data.messages[0].originalText,undefined);assert.equal(data.messages[0].translations,undefined);
    for(const input of f.w.document.querySelectorAll('[data-export-field]'))input.checked=input.value==='text';
    f.$('export-all').checked=false;f.$('export-json').click();await wait(()=>f.downloads.length===2);
    data=JSON.parse(f.downloads[1]);assert.equal(data.messageCount,100);assert.equal(data.ownerAccountId,undefined);assert.deepEqual(Object.keys(data.messages[0]),['text']);
    assert.doesNotMatch(f.filenames[1],/-10001-|-20001-/);
    f.$('export-txt').click();await wait(()=>f.downloads.length===3);assert.match(f.downloads[2],/甲正文0/);assert.doesNotMatch(f.downloads[2],/所属登录账号|输入原文/);
  }finally{f.dom.window.close();}
});
test('切换账号时，旧账号的在途消息和导出结果不会混入新账号',async()=>{
  let resolve;const f=boot(async(route,body)=>{
    if(route==='messages' && body.accountId===a && body.after===100)return new Promise(r=>{resolve=r;});
  });try{
    await f.login();f.$('more-messages').click();await wait(()=>resolve);
    f.$('accounts').querySelector(`[data-account="${b}"]`).click();await wait(()=>f.$('messages').textContent.includes('乙正文'));
    resolve({messages:[{id:'late',text:'旧账号晚到消息',direction:'incoming'}],total:101,cursor:101,hasMore:false,customer:{profile:{}}});await tick();await tick();
    assert.equal(f.$('owner-id').textContent,b);assert.doesNotMatch(f.$('messages').textContent,/旧账号晚到消息/);
  }finally{f.dom.window.close();}
});
test('筛选请求进行中阻止把旧消息按新条件导出',async()=>{
  let resolve;const f=boot(async(route,body)=>{
    if(route==='messages' && body.query==='新筛选')return new Promise(r=>{resolve=r;});
  });try{
    await f.login();f.$('message-query').value='新筛选';f.submit('message-form');await wait(()=>resolve);
    assert.equal(f.$('export-json').disabled,true);assert.doesNotMatch(f.$('messages').textContent,/甲正文/);
    resolve({messages:[],cursor:0,total:0,hasMore:false,customer:{profile:{},tags:[]}});await tick();
  }finally{f.dom.window.close();}
});
test('全部导出期间切换账号会取消旧范围下载',async()=>{
  let resolve;const f=boot(async(route,body)=>{
    if(route==='messages' && body.accountId===a && body.after===100)return new Promise(r=>{resolve=r;});
  });try{
    await f.login();f.$('export-json').click();await wait(()=>resolve);
    f.$('accounts').querySelector(`[data-account="${b}"]`).click();await wait(()=>f.$('messages').textContent.includes('乙正文'));
    resolve({messages:[{id:'late',text:'甲账号晚到消息',direction:'incoming'}],cursor:101,total:101,hasMore:false});await tick();await tick();
    assert.equal(f.downloads.length,0);assert.equal(f.$('owner-id').textContent,b);assert.equal(f.$('export-json').disabled,false);
  }finally{f.dom.window.close();}
});
test('管理台显示资料与聊天对应状态及名称差异，资料搜索和状态筛选立即生效',async()=>{
  const f=boot(async(route,body)=>{
    if(route==='customers'){
      if(body.kind==='profile-only')return {customers:[{chatId:'20003@c.us',name:'只有资料的客户',associationStatus:'profile-only',hasProfile:true,hasBackup:false,messageCount:0}],summary:{linked:2,profileOnly:1,backupOnly:0,nameMismatch:1},total:1,hasMore:false};
      return {customers:[{chatId:chat,name:'新资料名称',backupName:'旧聊天名称',nameMismatch:true,associationStatus:'linked',messageCount:2,preview:'已备份摘要'}],summary:{linked:1,profileOnly:0,backupOnly:1,nameMismatch:1},total:2,hasMore:false};
    }
  });try{
    await f.login();
    assert.equal(f.$('chats').querySelector('[data-kind="linked"]')!==null,true);
    assert.match(f.$('chats').textContent,/资料与聊天已对应/);assert.match(f.$('chats').textContent,/名称有差异/);
    assert.match(f.$('customer-profile').textContent,/资料名称.*新资料名称/s);assert.match(f.$('customer-profile').textContent,/聊天备份名.*旧聊天名称/s);
    f.$('customer-kind').value='profile-only';f.$('customer-kind').dispatchEvent(new f.w.Event('change'));
    await wait(()=>f.$('chats').textContent.includes('只有资料的客户'));
    assert.match(f.$('association-summary').textContent,/仅资料 1/);
    assert.match(f.$('messages').textContent,/尚无聊天备份/);
  }finally{f.dom.window.close();}
});
test('聊天与客户名称中的 HTML 按文本展示，附件拒绝脚本 URL',async()=>{
  const attack='<img src=x onerror=alert(1)>';
  const f=boot(async(route,body)=>{
    if(route==='customers')return {customers:[{chatId:chat,name:attack,messageCount:1,preview:attack}],total:1,hasMore:false};
    if(route==='messages')return {messages:[{id:'m1',direction:'incoming',text:attack,translations:[{text:attack}],attachments:[{url:'javascript:alert(1)',name:attack}]}],cursor:1,total:1,hasMore:false,customer:{name:attack,profile:{note:attack},tags:[]}};
  });try{
    f.$('token').value=token;f.submit('login-form');await wait(()=>f.$('read-count').textContent.includes('1 / 1'));
    assert.match(f.$('messages').textContent,/<img/);assert.equal(f.$('messages').querySelector('img'),null);assert.equal(f.$('messages').querySelector('a'),null);assert.equal(f.$('chats').querySelector('img'),null);
  }finally{f.dom.window.close();}
});

test('客户目录直接展示联系人备注，详情明确标名；切换账号时不串备注或执行HTML',async()=>{
  const f=boot(async(route,body)=>{
    if(route==='customers')return {customers:[{chatId:chat,name:'客户',note:body.accountId===a?'甲的联系人备注 <img src=x onerror=alert(1)>':'乙的联系人备注',hasProfile:true,messageCount:2,associationStatus:'linked'}],summary:{linked:1},total:1,cursor:chat,hasMore:false};
  });try{
    await f.login();
    assert.match(f.$('chats').textContent,/联系人备注：甲的联系人备注/);
    assert.equal(f.$('chats').querySelector('img'),null);
    assert.match(f.$('customer-profile').textContent,/联系人备注客户备注/);
    f.$('accounts').querySelector(`[data-account="${b}"]`).click();
    await wait(()=>f.$('chats').textContent.includes('乙的联系人备注'));
    assert.doesNotMatch(f.$('chats').textContent,/甲的联系人备注/);
  }finally{f.dom.window.close();}
});
test('客户资料完整展示统计和关闭的显示设置，标签颜色可见，导出按字段选择且不暗带客户身份',async()=>{
  const customer={accountId:a,chatId:chat,name:'完整客户',backupMessageCount:102,profile:{name:'完整客户',nameKey:'完整客户',note:'隐藏开关不应丢失备注',stage:'跟进中',intent:'高意向',source:'官网',important:false,lastContactAt:1700000000000,messageCount:0,updatedAt:1700000000100,tagIds:['tag-a'],displayConfig:{showTags:false,showNote:false,showStage:true,showIntent:false,showSource:true,showStats:false,showImportant:true,floatingEnabled:false}},
    tags:[{id:'tag-a',name:'已选红色',color:'#ff0000',order:4,customerKey:'wa:'+chat}],availableTags:[{id:'tag-unused',name:'未选蓝色',color:'#0000ff',order:0,customerKey:'wa:'+chat},{id:'tag-a',name:'已选红色',color:'#ff0000',order:4,customerKey:'wa:'+chat}],association:{status:'linked',hasProfile:true,hasBackup:true,profileRevision:8,profileUpdatedAt:1700000000200}};
  const f=boot(async route=>route==='customer'?{customer}:undefined);try{
    await f.login();
    const details=f.$('customer-profile').textContent;
    assert.match(details,/隐藏开关不应丢失备注/);assert.match(details,/插件记录消息数0 条/);assert.match(details,/Docker已备份消息数102 条/);
    assert.match(details,/显示联系人备注关闭/);assert.match(details,/显示客户快捷悬浮球关闭/);
    assert.ok(f.$('customer-profile').querySelector('circle[fill="#ff0000"]'));
    f.$('export-profile-json').click();await wait(()=>f.downloads.length===1);const all=JSON.parse(f.downloads[0]);
    assert.equal(all.profile.messageCount,0);assert.equal(all.profile.important,false);assert.equal(all.profile.displayConfig.showTags,false);assert.equal(all.backupMessageCount,102);assert.equal(all.profile.lastContactAt,1700000000000);
    assert.equal(all.profile.nameKey,'完整客户');assert.deepEqual(all.profile.tagIds,['tag-a']);assert.equal(all.tagCatalog[0].color,'#0000ff');
    f.$('export-profile-txt').click();await wait(()=>f.downloads.length===2);
    assert.match(f.downloads[1],/插件记录消息数：0 条/);assert.match(f.downloads[1],/显示联系人备注：关闭/);assert.match(f.downloads[1],/未选蓝色 · 未选 · 颜色 #0000ff · 排序 0/);
    for(const input of f.w.document.querySelectorAll('[data-profile-field]'))input.checked=input.value==='tags';
    f.$('export-profile-json').click();await wait(()=>f.downloads.length===3);const tagsOnly=JSON.parse(f.downloads[2]);
    assert.deepEqual(tagsOnly.profile,{});assert.equal(tagsOnly.ownerAccountId,undefined);assert.equal(tagsOnly.tagCatalog[0].customerKey,undefined);assert.equal(tagsOnly.tagCatalog[0].id,undefined);assert.equal(tagsOnly.tagCatalog[0].color,'#0000ff');
    assert.doesNotMatch(f.downloads[2],/20001@c.us|10001@c.us|lastContactAt|displayConfig/);
    assert.doesNotMatch(f.filenames[2],/-10001-|-20001-/);
    f.$('export-profile-txt').click();await wait(()=>f.downloads.length===4);assert.doesNotMatch(f.downloads[3],/20001@c.us|10001@c.us|标签ID/);
  }finally{f.dom.window.close();}
});

test('目录展示客户已选标签和颜色，资料更新晚于聊天时显示最新资料时间',async()=>{
  const f=boot(async(route,body)=>route==='customers'?{customers:[{chatId:chat,name:'客户',note:'备注',hasProfile:true,tags:[{id:'t',name:body.accountId===a?'甲标签':'乙标签',color:'#aabbcc',customerKey:'wa:'+chat}],updatedAt:1000,profileUpdatedAt:2000,latestUpdatedAt:2000}],summary:{},total:1,hasMore:false}:undefined);try{
    await f.login();assert.match(f.$('chats').textContent,/甲标签/);assert.ok(f.$('chats').querySelector('circle[fill="#aabbcc"]'));
    const expected=new f.w.Date(2000).toLocaleString('zh-CN',{hour12:false});assert.equal(f.$('chats').querySelector('.time-cell').textContent,expected);
    f.$('accounts').querySelector(`[data-account="${b}"]`).click();await wait(()=>f.$('chats').textContent.includes('乙标签'));assert.doesNotMatch(f.$('chats').textContent,/甲标签/);
  }finally{f.dom.window.close();}
});

test('自动更新保留已加载消息与展开状态，不覆盖未提交筛选、不更新导出快照且可关闭',async()=>{
  let revision=1;
  const f=boot(async route=>route==='overview'?{workspace:'default',accountCount:2,conversationCount:2,messageCount:104,customerRevision:revision,lastBackupAt:1}:undefined);try{
    Object.defineProperty(f.w.document,'hidden',{value:false,configurable:true});
    await f.login();f.$('more-messages').click();await wait(()=>f.$('read-count').textContent==='102 / 102 条');
    f.$('customer-profile').querySelector('details').open=true;
    revision=2;await f.poll();assert.equal(f.$('read-count').textContent,'102 / 102 条');assert.equal(f.$('customer-profile').querySelector('details').open,true);assert.match(f.$('auto-refresh-status').textContent,/聊天记录保持当前阅读位置/);
    const before=f.calls.filter(c=>c.route==='customers').length;
    f.$('chat-query').value='未提交草稿';revision=3;await f.poll();assert.equal(f.$('chat-query').value,'未提交草稿');assert.equal(f.calls.filter(c=>c.route==='customers').length,before);
    f.$('chat-query').value='';f.w.document.querySelector('[data-view="export"]').click();await f.poll();assert.match(f.$('auto-refresh-status').textContent,/导出页保留当前快照/);assert.equal(f.calls.filter(c=>c.route==='customers').length,before);
    f.$('auto-refresh').checked=false;const count=f.calls.length;await f.poll();assert.equal(f.calls.length,count);
  }finally{f.dom.window.close();}
});

test('系统配置页读取业务热配置并保存校验后的 JSON，不触碰客户数据流程',async()=>{
  const f=boot();try{
    await f.login();f.$('config-nav').click();await wait(()=>f.$('runtime-config-json').value.includes('contextMessageCount'));
    assert.equal(f.$('config-panel').hidden,false);assert.equal(f.$('reader').hidden,true);
    const config=JSON.parse(f.$('runtime-config-json').value);config.ai.temperature=0.2;f.$('runtime-config-json').value=JSON.stringify(config);
    f.$('runtime-config-save').click();await wait(()=>f.$('runtime-config-status').textContent.includes('已保存'));
    const request=f.calls.filter(call=>call.route==='runtime-config').at(-1);assert.equal(request.body.config.ai.temperature,0.2);assert.equal(request.auth,'Bearer '+token);
    assert.equal(f.$('workbench').dataset.view,'config');assert.equal(f.$('customers-panel').hidden,true);assert.equal(f.$('reader').hidden,true);
  }finally{f.dom.window.close();}
});

test('聊天记录支持全屏查看并可通过按钮或 Esc 退出',async()=>{
  const f=boot();try{
    await f.login();
    f.$('open-messages').click();
    await wait(()=>f.$('messages-fullscreen-toggle').isConnected && f.$('read-count').textContent.includes('100 / 102'));
    const toggle=f.$('messages-fullscreen-toggle');
    const messageCount=f.$('messages').querySelectorAll('.message').length;
    assert.equal(messageCount,100);
    assert.equal(f.w.document.body.classList.contains('message-fullscreen'),false);
    toggle.click();
    assert.equal(f.w.document.body.classList.contains('message-fullscreen'),true);
    assert.equal(f.$('messages').querySelectorAll('.message').length,messageCount,'全屏缩放只调整视图，不移除聊天数据');
    assert.match(stylesheet,/body\.message-fullscreen #console>\.sidebar\{display:none\}/,'全屏时隐藏侧栏，避免挤占聊天内容区高度');
    assert.equal(toggle.getAttribute('aria-pressed'),'true');
    assert.match(toggle.textContent,/退出全屏/);
    f.w.document.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    assert.equal(f.w.document.body.classList.contains('message-fullscreen'),false);
    assert.equal(toggle.getAttribute('aria-pressed'),'false');
    toggle.click();
    assert.equal(f.w.document.body.classList.contains('message-fullscreen'),true);
    toggle.click();
    assert.equal(f.w.document.body.classList.contains('message-fullscreen'),false);
  }finally{f.dom.window.close();}
});

test('系统配置支持显式表单开关输入和配置文件双模式，均保存到同一热配置接口',async()=>{
  const f=boot();try{
    await f.login();f.$('config-nav').click();await wait(()=>f.$('runtime-config-status').textContent.includes('已读取当前业务热配置'));
    assert.equal(f.$('config-explicit-view').hidden,false);assert.equal(f.$('config-file-view').hidden,true);
    const cards=f.w.document.querySelectorAll('#runtime-config-form > .config-card');assert.ok(cards.length>=6);assert.equal(cards[0].querySelector('.config-card-body').hidden,false);assert.equal(cards[1].querySelector('.config-card-body').hidden,true);
    cards[1].querySelector('.config-card-toggle').click();assert.equal(cards[1].querySelector('.config-card-body').hidden,false);
    const auto=f.$('runtime-config-form').querySelector('[data-config-field="backup.autoBackup"]');assert.equal(auto.checked,true);
    const timeZone=f.$('runtime-config-form').querySelector('[data-config-field="translation.floatingTimeZone"]');assert.equal(timeZone.tagName,'SELECT');assert.equal(timeZone.value,'America/Mexico_City');assert.equal(timeZone.options[0].textContent,'墨西哥城（中部时间）');assert.ok(timeZone.querySelector('option[value="Asia/Shanghai"]'));
    const floatingPosition=f.$('runtime-config-form').querySelector('[data-config-field="translation.floatingPosition"]');assert.equal(floatingPosition.value,'chat-header');assert.match(floatingPosition.options[0].textContent,/聊天顶部右侧操作区/);
    const floatingFontSize=f.$('runtime-config-form').querySelector('[data-config-field="translation.floatingFontSize"]');assert.equal(floatingFontSize.value,'20');floatingFontSize.value='22';floatingFontSize.dispatchEvent(new f.w.Event('change',{bubbles:true}));
    const temperature=f.$('runtime-config-form').querySelector('[data-config-field="ai.temperature"]');temperature.value='0.4';temperature.dispatchEvent(new f.w.Event('input',{bubbles:true}));
    f.$('runtime-config-form-save').click();await wait(()=>f.$('runtime-config-status').textContent.includes('显式配置会在下一次'));
    let request=f.calls.filter(call=>call.route==='runtime-config').at(-1);assert.equal(request.body.config.ai.temperature,0.4);assert.equal(request.body.config.backup.enabled,true);assert.equal(request.body.config.translation.floatingFontSize,22);
    f.$('config-file-mode').click();assert.equal(f.$('config-explicit-view').hidden,true);assert.equal(f.$('config-file-view').hidden,false);
    f.$('runtime-config-json').value=JSON.stringify({ai:{temperature:0.6}});f.$('runtime-config-save').click();await wait(()=>f.$('runtime-config-status').textContent.includes('已保存。模型'));
    request=f.calls.filter(call=>call.route==='runtime-config').at(-1);assert.equal(request.body.config.ai.temperature,0.6);
  }finally{f.dom.window.close();}
});

test('空备份配置按实际服务策略显示开启，保存其他字段保留继承和显式关闭',async()=>{
  const {createRuntimeConfig,BACKUP_DEFAULTS}=await import('../runtime-config.js');
  const view=createRuntimeConfig('',{}).editable();
  const backupFields=Object.entries(BACKUP_DEFAULTS).filter(([,value])=>typeof value==='boolean');
  for(const enabled of [true,false]){
    const backup=enabled?{}:Object.fromEntries(backupFields.map(([key])=>[key,false]));
    const f=boot(async(route,body)=>route==='runtime-config'?{...view,config:body.config || {backup}}:undefined);
    try{
      await f.login();f.$('config-nav').click();await wait(()=>f.$('runtime-config-status').textContent.includes('已读取当前业务热配置'));
      const get=key=>f.w.document.querySelector('[data-config-field="'+key+'"]');
      for(const [key] of backupFields)assert.equal(get('backup.'+key).checked,enabled,key);
      assert.equal(get('backup.intervalSeconds').value,'5');assert.equal(get('backup.batchSize').value,'50');
      assert.deepEqual(JSON.parse(f.$('runtime-config-json').value).backup,backup);
      get('ai.temperature').value='0.3';get('ai.temperature').dispatchEvent(new f.w.Event('input',{bubbles:true}));
      f.$('runtime-config-form-save').click();await wait(()=>f.$('runtime-config-status').textContent.includes('已保存。显式配置'));
      const saved=f.calls.filter(call=>call.route==='runtime-config' && call.body.config).at(-1).body.config;
      assert.equal(saved.ai.temperature,0.3);assert.deepEqual(saved.backup,backup);
      for(const [key] of backupFields)assert.equal(get('backup.'+key).checked,enabled,key);
    }finally{f.dom.window.close();}
  }
});

test('系统配置显示模型选择、兜底顺序与模型文件参数，并可分别保存',async()=>{
  const f=boot();try{
    await f.login();f.$('config-nav').click();await wait(()=>f.$('model-config-json').value.includes('OPENAI_DEFAULT_TEXT_MODEL'));
    assert.ok(f.$('runtime-config-form').querySelector('[data-config-field="ai.fallbackVoiceModel"]'));
    assert.equal(f.$('runtime-config-form').querySelectorAll('[data-fallback-order-index]').length,3);
    assert.equal(f.$('model-config-form-save')?.id,undefined);
    f.$('load-text-models-file').click();await wait(()=>f.$('runtime-config-form').querySelector('[data-model-config-field="GEMINI_DEFAULT_TEXT_MODEL"] option[value="model-from-list"]'));
    const model=f.$('runtime-config-form').querySelector('[data-model-config-field="GEMINI_DEFAULT_TEXT_MODEL"]');model.value='model-from-list';model.dispatchEvent(new f.w.Event('change',{bubbles:true}));
    f.$('model-config-save').click();await wait(()=>f.$('runtime-config-status').textContent.includes('模型与缓存参数已保存'));
    let request=f.calls.filter(call=>call.route==='model-config').at(-1);assert.equal(request.body.config.GEMINI_DEFAULT_TEXT_MODEL,'model-from-list');
    const apiFormat=f.$('runtime-config-form').querySelector('[data-config-field="ai.apiFormat"]');apiFormat.value='openai-chat';apiFormat.dispatchEvent(new f.w.Event('change',{bubbles:true}));
    f.$('load-text-models-file').click();await wait(()=>f.$('runtime-config-form').querySelector('[data-model-config-field="OPENAI_DEFAULT_TEXT_MODEL"] option[value="model-from-list"]'));
    f.$('load-text-models').click();await wait(()=>f.$('runtime-config-form').querySelector('[data-model-select="ai.model"] option[value="model-from-list"]'));
    const zhipuButton=f.$('load-zhipu-translation-models');zhipuButton.click();await wait(()=>f.$('translation-zhipu-model').querySelector('option[value="zhipu-translation-model"]'));
    f.$('translation-zhipu-model').value='zhipu-translation-model';f.$('translation-zhipu-model').dispatchEvent(new f.w.Event('change',{bubbles:true}));
    const order1=f.$('translation-fallback-1'),order2=f.$('translation-fallback-2'),order3=f.$('translation-fallback-3');
    order1.value='gemini';order1.dispatchEvent(new f.w.Event('change',{bubbles:true}));order2.value='groq';order2.dispatchEvent(new f.w.Event('change',{bubbles:true}));order3.value='zhipu';order3.dispatchEvent(new f.w.Event('change',{bubbles:true}));
    const provider=f.$('runtime-config-form').querySelector('[data-config-field="translationService.provider"]');provider.value='zhipu';provider.dispatchEvent(new f.w.Event('change',{bubbles:true}));assert.equal(order3.value,'');
    provider.value='google';provider.dispatchEvent(new f.w.Event('change',{bubbles:true}));order3.value='zhipu';order3.dispatchEvent(new f.w.Event('change',{bubbles:true}));
    f.$('runtime-config-form-save').click();await wait(()=>f.$('runtime-config-status').textContent.includes('已保存。显式配置'));
    request=f.calls.filter(call=>call.route==='runtime-config' && call.body.config).at(-1);assert.deepEqual(request.body.config.translationService.fallbackOrder,['gemini','groq','zhipu']);assert.equal(request.body.config.translationService.zhipuModel,'zhipu-translation-model');
  }finally{f.dom.window.close();}
});

test('配置文件的自定义上下文和语言可回显，兜底可禁用或恢复继承',async()=>{
  const f=boot(async(route,body)=>route==='runtime-config'?{pathConfigured:true,config:body.config || {ai:{contextMessageCount:30,fallbackModel:''},translation:{incomingTarget:'de'}}}:undefined);
  try{
    await f.login();f.$('config-nav').click();await wait(()=>f.$('runtime-config-json').value.includes('30'));
    const get=path=>f.w.document.querySelector('[data-config-field="'+path+'"]');
    assert.equal(get('ai.contextMessageCount').value,'30');assert.equal(get('translation.incomingTarget').value,'de');
    assert.ok(get('translation.outgoingTarget').querySelector('option[value="ja"]'));
    assert.ok(get('translation.incomingSource').querySelector('option[value="auto"]'));
    assert.equal(get('translation.outgoingTarget').querySelector('option[value="auto"]'),null);
    const fallback=get('ai.fallbackModel');assert.equal(fallback.value,'__disable_fallback__');
    fallback.value='';fallback.dispatchEvent(new f.w.Event('change',{bubbles:true}));f.$('runtime-config-form-save').click();
    await wait(()=>f.calls.some(call=>call.route==='runtime-config' && call.body.config));
    assert.equal(Object.hasOwn(f.calls.filter(call=>call.route==='runtime-config' && call.body.config).at(-1).body.config.ai,'fallbackModel'),false);
    await wait(()=>!f.$('runtime-config-form-save').disabled);
    fallback.value='__disable_fallback__';fallback.dispatchEvent(new f.w.Event('change',{bubbles:true}));f.$('runtime-config-form-save').click();
    await wait(()=>f.calls.filter(call=>call.route==='runtime-config' && call.body.config).length===2);
    assert.equal(f.calls.filter(call=>call.route==='runtime-config' && call.body.config).at(-1).body.config.ai.fallbackModel,'');
    await wait(()=>!f.$('runtime-config-form-save').disabled);
  }finally{f.dom.window.close();}
});

test('空覆盖展示完整缺省值，一键补齐只填写缺失字段且保留自定义值',async()=>{
  const f=boot(async(route,body)=>route==='runtime-config'?{pathConfigured:true,stale:false,config:body.config || {ai:{temperature:0.7}}}:undefined);
  try{
    await f.login();f.$('config-nav').click();await wait(()=>f.$('runtime-config-json').value.includes('0.7'));
    const get=key=>f.w.document.querySelector('[data-config-field="'+key+'"]');
    for(const key of ['ai.sourceLanguage','ai.thinkingMode','translation.inputPrimaryLanguage','translation.inputTertiaryLanguage','ai.ttsProvider','ai.ttsFormat','ai.ttsVoice','ai.ttsSpeakingRate','ai.rolePrompt','ai.replyPrompt','translation.incomingSource'])assert.ok(get(key).value,key);
    assert.equal(get('ai.temperature').value,'0.7');
    assert.equal(get('ai.ttsSampleRate').value,'24000');
    assert.deepEqual(JSON.parse(f.$('runtime-config-json').value),{ai:{temperature:0.7}});
    f.$('runtime-config-defaults').click();await wait(()=>!f.$('runtime-config-save').disabled && f.calls.some(call=>call.route==='runtime-config'&&call.body.config));
    const saved=f.calls.filter(call=>call.route==='runtime-config'&&call.body.config).at(-1).body.config;
    assert.equal(saved.ai.temperature,0.7);assert.ok(saved.ai.rolePrompt);assert.equal(saved.ai.model,undefined);
    f.$('translation-test-outgoing').click();await wait(()=>f.$('translation-test-result').textContent.includes('Hola'));
    assert.equal(f.calls.filter(call=>call.route==='translation-test').at(-1).body.direction,'outgoing');
  }finally{f.dom.window.close();}
});
test('配置错误独立提示且禁止一键默认值覆盖无法读取的服务器文件',async()=>{
  const f=boot(async(route)=>route==='runtime-config'?{pathConfigured:true,stale:true,diagnostic:{code:'EACCES',message:'容器无读取权限'},config:{}}:undefined);
  try{
    await f.login();f.$('config-nav').click();await wait(()=>f.$('runtime-config-health').textContent.includes('容器无读取权限'));
    assert.equal(f.$('config-mode').textContent,'配置异常');
    f.$('runtime-config-defaults').click();await tick();
    assert.equal(f.calls.filter(call=>call.route==='runtime-config'&&call.body.config).length,0);
    assert.match(f.$('runtime-config-status').textContent,/未改动/);
  }finally{f.dom.window.close();}
});
test('系统配置密钥区只写不读，保存后清空输入且页面不回显密钥',async()=>{
  const f=boot();try{
    await f.login();f.$('config-nav').click();await wait(()=>f.$('secret-config-save'));
    const field=f.w.document.querySelector('[data-secret-field="GEMINI_API_KEY"]');field.value="secret-only-test";
    f.$('secret-config-save').click();await wait(()=>f.$('runtime-config-status').textContent.includes('服务端密钥与上游地址已保存'));
    const calls=f.calls.filter(call=>call.route==='secrets');assert.ok(calls.some(call=>call.body.config?.GEMINI_API_KEY==='secret-only-test'));
    assert.equal(field.value,'');assert.doesNotMatch(f.$('runtime-config-status').textContent,/secret-only-test/);
  }finally{f.dom.window.close();}
});

test('SOCKS5 开关反映环境配置，可热关闭、重新设置并恢复启动环境',async()=>{
  let enabled=true,overridden=false;
  const f=boot(async(route,body)=>{
    if(route!=='secrets')return;
    if(body.config && Object.hasOwn(body.config,'SOCKS5_PROXY')){enabled=Boolean(body.config.SOCKS5_PROXY);overridden=true;}
    if(body.clear?.includes('SOCKS5_PROXY')){enabled=true;overridden=false;}
    return {pathConfigured:true,configured:{SOCKS5_PROXY:enabled},overridden:{SOCKS5_PROXY:overridden}};
  });
  try{
    await f.login();f.$('config-nav').click();
    const toggle=f.$('proxy-enabled'),address=f.w.document.querySelector('[data-secret-field="SOCKS5_PROXY"]');
    await wait(()=>f.$('proxy-toggle-status').textContent.includes('已开启'));
    const secretPanel=f.w.document.querySelector('.secret-settings');
    assert.equal(secretPanel.closest('#config-file-view'),null,'密钥区不应放在默认隐藏的配置文件标签页里');
    assert.equal(secretPanel.closest('#config-explicit-view'),null,'密钥区应由两个配置模式共用');
    assert.equal(secretPanel.hidden,false);assert.match(secretPanel.textContent,/SOCKS5 代理开关/);
    assert.equal(toggle.checked,true);assert.match(f.w.document.querySelector('[data-secret-status="SOCKS5_PROXY"]').textContent,/来自启动环境/);
    toggle.checked=false;toggle.dispatchEvent(new f.w.Event('change',{bubbles:true}));
    await wait(()=>!enabled && f.$('runtime-config-status').textContent.includes('SOCKS5 代理已关闭'));
    let save=f.calls.filter(call=>call.route==='secrets'&&call.body.config).at(-1);
    assert.equal(save.body.config.SOCKS5_PROXY,'');assert.equal(toggle.checked,false);assert.equal(enabled,false);assert.equal(overridden,true);
    assert.match(f.w.document.querySelector('[data-secret-status="SOCKS5_PROXY"]').textContent,/已关闭/);
    toggle.checked=true;toggle.dispatchEvent(new f.w.Event('change',{bubbles:true}));
    f.$('secret-config-save').click();await tick();
    assert.equal(f.calls.filter(call=>call.route==='secrets'&&call.body.config).length,1,'未填写代理地址不得保存启用状态');
    assert.equal(toggle.checked,false,'没有代理地址时立即恢复关闭状态');
    address.value='socks5://new-proxy.test:1080';toggle.checked=true;toggle.dispatchEvent(new f.w.Event('change',{bubbles:true}));await wait(()=>enabled && f.$('runtime-config-status').textContent.includes('SOCKS5 代理已启用'));
    save=f.calls.filter(call=>call.route==='secrets'&&call.body.config).at(-1);assert.equal(save.body.config.SOCKS5_PROXY,'socks5://new-proxy.test:1080');assert.equal(toggle.checked,true);
    const restore=f.w.document.querySelector('[data-clear-secret="SOCKS5_PROXY"]');assert.equal(restore.textContent,'恢复启动环境设置');restore.click();await wait(()=>!overridden && toggle.checked && f.w.document.querySelector('[data-secret-status="SOCKS5_PROXY"]').textContent.includes('来自启动环境'));
    assert.equal(enabled,true);assert.match(f.w.document.querySelector('[data-secret-status="SOCKS5_PROXY"]').textContent,/来自启动环境/);
  }finally{f.dom.window.close();}
});

test('退出与401失效清理令牌和已显示的账号、客户、消息内容',async()=>{
  let expired=false;const f=boot(async()=>expired?{status:401}:undefined);try{
    await f.login();assert.equal(f.w.sessionStorage.length,1);
    const secret=f.w.document.querySelector('[data-secret-field="GEMINI_API_KEY"]');secret.value='unsaved-test-key';
    expired=true;f.$('refresh').click();await wait(()=>f.$('console').hidden);assert.equal(secret.value,'');
    assert.equal(f.$('accounts').children.length,0);assert.doesNotMatch(f.$('messages').textContent,/甲正文/);assert.equal(f.$('token').value,'');assert.match(f.$('login-error').textContent,/令牌无效/);
    assert.equal(f.w.sessionStorage.length,0);
  }finally{f.dom.window.close();}
});

 test('系统配置展示三套连接与数据去向，离线报告不显示绿色可用',async()=>{
  const f=boot(async(route)=>route==='connections'?{reports:[{accountId:a,clientId:'sample-device',extensionVersion:'1.7.32',lastSeen:Date.now(),stale:false,connections:[{key:'translation',mode:'docker',url:'http://10.0.0.10:8999',location:'local',status:'ok',latencyMs:8},{key:'ai',mode:'docker',url:'http://10.0.0.10:8999',location:'local',status:'error',latencyMs:null},{key:'sync',mode:'docker',url:'https://remote.example',location:'remote',status:'ok',latencyMs:80}],backup:{enabled:true,autoBackup:true}}]}:undefined);
  try{await f.login();f.$('config-nav').click();await wait(()=>f.$('connections-list').textContent.includes('remote.example'));
   assert.match(f.$('connections-list').textContent,/普通翻译 · 本地 Docker · 可用/);
   assert.match(f.$('connections-list').textContent,/资料 \/ 聊天同步 · 远程服务/);
   assert.doesNotMatch(f.$('connections-list').textContent,/10001@c.us|sample-device|最近上报|插件 1/);
   assert.equal(f.w.document.querySelector('[data-secret-field="TRANSLATION_DOCKER_URL"]').value,'http://10.0.0.10:8999');
   assert.equal(f.w.document.querySelectorAll('.connection-route i[data-status=ok]').length,2);
   assert.equal(f.w.document.querySelectorAll('[data-config-field="ai.inputTranslationMode"]').length,0);
   assert.equal(f.w.document.querySelector('[data-config-field="translation.inputTranslationMode"]').options.length,3);
  }finally{f.dom.window.close();}
 });

test('账号备注和后台客户私有资料独立编辑，文本转义且不覆盖插件资料或混入导出',async()=>{
  const records={};const f=boot((route,body)=>{
    if(route==='account-note' || route==='customer-private'){
      records[route]=clone(body);return {privateRecord:{value:body.value,revision:1,updatedAt:Date.now()}};
    }
  });try{
    await f.login();
    f.$('accounts').querySelector('.account-note-edit').click();
    assert.equal(f.$('private-editor').open,true);
    f.$('private-field-note').value='<img src=x onerror=alert(1)>销售负责人';
    f.submit('private-editor-form');await wait(()=>!f.$('private-editor').open);
    assert.equal(records['account-note'].accountId,a);assert.equal(records['account-note'].baseRevision,0);
    assert.match(f.$('accounts').textContent,/销售负责人/);assert.equal(f.$('accounts').querySelectorAll('img').length,0);
    f.$('edit-customer-private').click();f.$('private-field-name').value='后台姓名';f.$('private-field-note').value='内部跟进计划';f.$('private-field-important').checked=true;
    f.submit('private-editor-form');await wait(()=>!f.$('private-editor').open);
    assert.equal(records['customer-private'].accountId,a);assert.equal(records['customer-private'].chatId,chat);
    assert.equal(records['customer-private'].value.important,true);
    assert.match(f.$('customer-profile').textContent,/后台姓名/);assert.match(f.$('customer-profile').textContent,/客户备注/);
    f.$('export-profile-json').click();await wait(()=>f.downloads.length===1);
    assert.doesNotMatch(f.downloads[0],/后台姓名|内部跟进计划|销售负责人/);
    f.$('accounts').querySelector(`[data-account="${b}"]`).click();await wait(()=>f.$('messages').textContent.includes('乙正文'));
    assert.doesNotMatch(f.$('customer-profile').textContent,/后台姓名|内部跟进计划/);
  }finally{f.dom.window.close();}
});
test('后台私有编辑取消不写入；退出清空私有草稿并关闭窗口',async()=>{
  const f=boot();try{
    await f.login();f.$('accounts').querySelector('.account-note-edit').click();f.$('private-field-note').value='未保存';f.$('private-editor-cancel').click();
    assert.equal(f.calls.filter(c=>c.route==='account-note').length,0);
    f.$('accounts').querySelector('.account-note-edit').click();assert.equal(f.$('private-field-note').value,'');
    f.$('private-field-note').value='敏感草稿';f.$('logout').click();
    assert.equal(f.$('private-editor').open,false);assert.equal(f.$('private-editor-fields').textContent,'');
    assert.doesNotMatch(f.$('accounts').textContent,/敏感草稿/);
  }finally{f.dom.window.close();}
});

test('聊天历史版本按需读取并转义旧正文与译文，快捷跳转只计当前消息',async()=>{
 const f=boot((route,body)=>{
  if(route==='messages')return {accountId:body.accountId,chatId:chat,messages:Array.from({length:100},(_,i)=>({id:'m'+i,text:'当前正文'+i,direction:'incoming',historyCount:i===0?1:0})),total:102,cursor:100,hasMore:true,customer:{accountId:body.accountId,chatId:chat,profile:{},tags:[]}};
  if(route==='message-history')return {versions:[{versionId:1,capturedAt:123,message:{id:'m0',direction:'incoming',text:'修改前正文<script>alert(1)</script>',translations:[{label:'旧译文',text:'Hola anterior'}]}}],total:1,cursor:1,hasMore:false};
 });try{
  await f.login();
  f.$('open-messages').click();await wait(()=>f.calls.some(c=>c.route==='messages' && c.body.latest) && !f.w.document.querySelector('[data-message-jump="10"]').disabled);
  assert.equal(f.calls.filter(c=>c.route==='message-history').length,0);
  const history=f.$('messages').querySelector('.message-history');history.open=true;history.dispatchEvent(new f.w.Event('toggle'));
  await wait(()=>history.textContent.includes('Hola anterior'));
  assert.match(history.textContent,/修改前正文/);assert.equal(history.querySelector('script'),null);
  const request=f.calls.find(c=>c.route==='message-history');assert.equal(request.body.accountId,a);assert.equal(request.body.chatId,chat);assert.equal(request.body.messageId,'m0');
  assert.equal(history.querySelector('button').hidden,true);
  // Expanded versions are not live chat rows for the +/-10/20/30 shortcuts.
  const messages=f.$('messages');let jumpedTop;
  messages.getBoundingClientRect=()=>({top:0});
  [...messages.children].forEach((item,i)=>{item.getBoundingClientRect=()=>({top:i*100,bottom:(i+1)*100});});
  messages.scrollTo=options=>{jumpedTop=options.top;};
  f.w.document.querySelector('[data-message-jump="10"]').click();await wait(()=>jumpedTop!==undefined);
  assert.equal(jumpedTop,1000);
 }finally{f.dom.window.close();}
});


test('快照面板展示目录、时间、失败状态；手动创建、关闭和退出清理',async()=>{
 let enabled=true;const f=boot((route,body)=>route==='snapshots'?{storageMode:'compressed-dedup',enabled,intervalMinutes:60,total:2,directory:'/snapshots',eventLog:'/snapshots/events/backup-events.jsonl',lastErrorCode:body.create?'':'ENOSPC',recent:[{name:'snapshot-real',createdAt:'2026-11-02T00:00:00Z',sha256:'a'.repeat(64),bytes:4096,addedBytes:128}]}:undefined);
 try{
  await f.login();f.$('config-nav').click();await wait(()=>f.$('snapshots-status').textContent.includes('ENOSPC'));
  assert.match(f.$('snapshots-list').textContent,/snapshot-real|snapshot/);
  assert.match(f.$('snapshots-list').textContent,/4096|4,096/);assert.match(f.$('snapshots-status').textContent,/压缩去重/);assert.match(f.$('snapshots-list').textContent,/新增压缩块 128 字节/);
  await wait(()=>!f.$('snapshots-create').disabled);f.$('snapshots-create').click();await wait(()=>f.calls.some(c=>c.route==='snapshots'&&c.body.create===true));await wait(()=>!f.$('snapshots-status').textContent.includes('ENOSPC') && !f.$('snapshots-reload').disabled);
  enabled=false;f.$('snapshots-reload').click();await wait(()=>f.$('snapshots-status').textContent.includes('已关闭'));
  assert.equal(f.$('snapshots-create').disabled,true);
  f.$('logout').click();assert.equal(f.$('snapshots-list').textContent,'');
 }finally{f.dom.window.close();}
});

test('模式B后台配置在没有浏览器报告时显示已配置但不伪报可用',async()=>{
 const configuredRoutes={translation:{url:'http://192.168.9.22:18999',configured:true},ai:{url:'http://192.168.9.22:18999',configured:true},sync:{url:'https://fjniu.88honpay.com',configured:true}};
 const f=boot(async route=>route==='connections'?{reports:[],configuredRoutes}:undefined);
 try{
  await f.login();f.$('config-nav').click();await wait(()=>f.$('connections-list').children.length===3);
  const text=f.$('connections-list').textContent;
  assert.match(text,/后台已配置/);assert.match(text,/等待浏览器上报/);assert.match(text,/192\.168\.9\.22:18999/);assert.match(text,/fjniu\.88honpay\.com/);
  assert.doesNotMatch(text,/待配置|可用/);assert.ok([...f.$('connections-list').querySelectorAll('i')].every(dot=>dot.dataset.status!=='ok'));
 }finally{f.dom.window.close();}
});

test('后台目标与浏览器报告不一致时不展示旧地址为已连接',async()=>{
 const f=boot(async route=>route==='connections'?{configuredRoutes:{sync:{url:'https://fjniu.88honpay.com',configured:true}},reports:[{stale:false,connections:[{key:'sync',url:'http://192.168.9.22:18999',mode:'docker',location:'local',status:'ok'}]}]}:undefined);
 try{
  await f.login();f.$('config-nav').click();await wait(()=>f.$('connections-list').children.length===3);
  const row=[...f.$('connections-list').children].find(row=>row.textContent.includes('资料 / 聊天同步'));
  assert.match(row.textContent,/尚未应用后台地址/);assert.match(row.textContent,/fjniu\.88honpay\.com/);assert.notEqual(row.querySelector('i').dataset.status,'ok');
 }finally{f.dom.window.close();}
});
