const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const {BackupQueue} = require('../sync-client.js');
const vm = require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../chat-export.js'),'utf8');
const clone=x=>JSON.parse(JSON.stringify(x));
const off=Object.fromEntries(['includeText','includeSender','includeTime','includeQuote','includeStatus','includeOriginal','includeTranslations','includeAiResults','includeAttachments'].map(k=>[k,false]));
const message={id:'native',index:1,direction:'incoming',isRevoked:false,text:'正文',sender:'客户',time:'12:00',quote:'引用',operator:'操作人',status:'已读',originalText:'原文',translationText:'译文',translations:[{label:'译',text:'译文'}],contextNote:'分析',replySuggestion:'回复',attachments:[{type:'file',url:'https://example.test/file'}]};

test('备份选择在入队及队列重启后上传前过滤，重新开启字段可再次采集',async()=>{
  let state, sent=[];
  const options={save:async x=>{state=clone(x);},request:async(_route,body)=>sent.push(clone(body)),fingerprint:async x=>x};
  let queue=new BackupQueue(options);
  await queue.stage('20001@c.us','客户',[message],Date.now(),{});
  queue=new BackupQueue({...options,state});
  await queue.flush(off);
  assert.deepEqual(sent[0].messages,[{id:'native',direction:'incoming',isRevoked:false}]);
  await queue.stage('20001@c.us','客户',[message],Date.now(),{});
  assert.equal(queue.snapshot().pending,1);
  await queue.flush({});assert.equal(sent[1].messages[0].text,'正文');
  await queue.stage('20001@c.us','客户',[{...message,id:'sparse'}],Date.now(),off);
  assert.deepEqual(state.pending['20001@c.us\nsparse'].value,{id:'sparse',direction:'incoming',isRevoked:false});
});

test('本地待同步备份设置不能减少服务端采集字段',async()=>{
  const context=vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../sync-background.js'),'utf8'),context);
  const pending={pending:{'settings:backup':{value:{includeText:false,includeSender:false},deleted:false}}};
  const effective={config:{backup:{includeText:true}},managed:{backup:[]}};
  let policy=context.effectiveBackupPolicy(effective,pending);
  const queue=new BackupQueue({save:async()=>{},request:async()=>{},fingerprint:async x=>x});
  await queue.stage('20001@c.us','客户',[message],Date.now(),policy);
  assert.equal(queue.state.pending['20001@c.us\nnative'].value.text,'正文');
  effective.managed.backup=['includeText'];
  policy=context.effectiveBackupPolicy(effective,pending);
  assert.equal(policy.includeText,true);assert.equal(policy.includeSender,undefined);
});

function boot(request) {
  const dom=new JSDOM('<body><div id="host"></div></body>',{url:'https://web.whatsapp.com/',runScripts:'outside-only'});
  const w=dom.window, host=w.document.querySelector('#host'), shadow=host.attachShadow({mode:'open'}), panel=w.document.createElement('div');
  shadow.append(panel);
  const values={},downloads=[];let account='10001@c.us';
  w.chrome={storage:{local:{get:async defaults=>({...defaults,...values}),set:async x=>Object.assign(values,x)}}};
  w.Blob=class {constructor(parts){this.parts=parts;}};
  w.URL.createObjectURL=blob=>{downloads.push(blob.parts.join(''));return 'blob:sample';};
  w.URL.revokeObjectURL=()=>{};w.HTMLAnchorElement.prototype.click=function(){};
  w.eval(source);
  const api=w.ShardXChatExporter;
  const exporter=api.create({shadow,currentConversation:()=>({key:'wa:20001@c.us',name:'客户'}),remoteAccount:()=>account,remoteReady:()=>true,remoteIdentity:async()=>({accountId:account,chatId:'20001@c.us',name:'客户'}),remoteRequest:request});
  exporter.render(panel);
  return {dom,w,panel,api,exporter,values,downloads,switchAccount:()=>{account='99999@c.us';}};
}
const tick=()=>new Promise(r=>setTimeout(r,0));
async function click(f,action) {
  f.panel.querySelector(`[data-backup-action="${action}"]`).click();
  for(let i=0;i<100;i++){await tick();if(!f.panel.hasAttribute('aria-busy'))return;}
  throw Error('操作未完成');
}
const list={ok:true,chats:[{chatId:'20001@c.us',name:'客户甲',messageCount:205},{chatId:'70001@lid',name:'隐私客户',messageCount:1}],total:2,cursor:'70001@lid',hasMore:false};
test('登录账号和客户号码可见；读取全部跨页；TXT/JSON只包含选择的字段与可选归属',async()=>{
  const calls=[];
  const f=boot(async body=>{
    calls.push(body);
    if(body.type==='shardx-backup-list')return clone(list);
    const after=body.after||0,end=Math.min(205,after+100);
    return {ok:true,messages:Array.from({length:end-after},(_,i)=>({...message,id:'m'+(after+i),text:'正文'+(after+i)})),cursor:end,total:205,hasMore:end<205};
  });
  try {
    await tick();
    assert.match(f.panel.querySelector('[data-backup-owner]').textContent,/10001@c.us/);
    for(const key of Object.keys(off))assert.equal(f.panel.querySelector(`[data-backup-field="${key}"]`).disabled,true);
    await click(f,'list');
    assert.match(f.panel.querySelector('[data-backup-results]').textContent,/\+20001/);
    assert.match(f.panel.querySelector('[data-backup-results]').textContent,/不是手机号/);
    f.panel.querySelector('[data-backup-message-query]').value='正文';
    await click(f,'all');
    assert.match(f.panel.querySelector('[data-export-count]').textContent,/205 \/ 205/);
    assert.match(f.panel.querySelector('[data-export-account]').textContent,/10001@c.us.*20001@c.us/);
    assert.deepEqual(calls.filter(c=>c.type==='shardx-backup-read').map(c=>c.after),[0,100,200]);
    assert.ok(calls.every(c=>c.accountId==='10001@c.us'));
    for(const key of ['text','session']){const input=f.panel.querySelector(`[data-export-field="${key}"]`);input.checked=true;input.dispatchEvent(new f.w.Event('change'));}
    f.panel.querySelector('[data-export-action="json"]').click();await tick();
    let output=JSON.parse(f.downloads.at(-1));
    assert.equal(output.ownerAccountId,'10001@c.us');assert.equal(output.contact.account,'20001@c.us');assert.equal(output.messageCount,205);
    assert.equal(output.messages[0].originalText,undefined);assert.equal(output.messages[0].attachments,undefined);
    const session=f.panel.querySelector('[data-export-field="session"]');session.checked=false;session.dispatchEvent(new f.w.Event('change'));
    f.panel.querySelector('[data-export-action="json"]').click();await tick();
    output=JSON.parse(f.downloads.at(-1));assert.equal(output.ownerAccountId,undefined);assert.equal(output.contact,undefined);
    f.panel.querySelector('[data-export-action="txt"]').click();await tick();assert.match(f.downloads.at(-1),/正文0/);assert.doesNotMatch(f.downloads.at(-1),/所属登录账号/);
  } finally {f.dom.window.close();}
});

test('读取途中切换登录账号，清除旧结果且禁止导出旧账号数据',async()=>{
  let f;
  f=boot(async body=>{
    if(body.type==='shardx-backup-list')return clone(list);
    if(body.after){f.switchAccount();return {ok:true,messages:[],cursor:101,total:101,hasMore:false};}
    return {ok:true,messages:[message],cursor:100,total:101,hasMore:true};
  });
  try {
    await click(f,'list');await click(f,'all');
    assert.equal(f.panel.querySelector('[data-export-result]').hidden,true);
    assert.equal(f.panel.querySelector('[data-backup-results]').children.length,0);
    assert.match(f.panel.querySelector('[data-backup-status]').textContent,/账号已切换/);
  } finally {f.dom.window.close();}
});

test('全部读取中途失败时保留上次已读取快照，不冒充全部读取成功',async()=>{
  let count=0;
  const f=boot(async body=>{
    if(body.type==='shardx-backup-list')return clone(list);
    if(++count===3)throw Error('模拟离线');
    return {ok:true,messages:[message],cursor:100,total:101,hasMore:true};
  });
  try {
    await click(f,'list');await click(f,'read');await click(f,'all');
    assert.match(f.panel.querySelector('[data-backup-status]').textContent,/模拟离线/);
    assert.match(f.panel.querySelector('[data-export-count]').textContent,/1 \/ 1/);
    assert.equal(f.panel.querySelector('[data-export-result]').hidden,false);
  } finally {f.dom.window.close();}
});

test('个人不能修改备份采集字段；服务端策略可改变且保持只读',async()=>{
  const f=boot(async()=>({ok:true}));
  try{
    await tick();
    for(const field of f.panel.querySelectorAll('[data-backup-field]'))assert.equal(field.disabled,true);
    const before=f.exporter.settings().backup.includeText;
    const input=f.panel.querySelector('[data-backup-field="includeText"]');input.checked=!before;input.dispatchEvent(new f.w.Event('change',{bubbles:true}));await tick();
    assert.equal(f.exporter.settings().backup.includeText,before);
    f.exporter.applySettings({backup:{includeText:false,autoBackup:false}},{backup:['includeText','autoBackup']});
    assert.equal(f.exporter.settings().backup.includeText,false);assert.equal(f.exporter.settings().backup.autoBackup,false);
    assert.equal(input.disabled,true);
  }finally{f.dom.window.close();}
});

test('悬浮导出工具为个人记忆，服务端热更新与备份策略不会覆盖个人选择',async()=>{
  const f=boot(async()=>({ok:true}));
  try{
    await tick();
    const input=f.panel.querySelector('[data-export-floating]');
    assert.equal(input.disabled,false);
    input.checked=false;input.dispatchEvent(new f.w.Event('change',{bubbles:true}));await tick();
    assert.equal(f.values['niuniu.personal.session.v1'].floatingEnabled,false);
    f.exporter.applySettings({session:{floatingEnabled:true},backup:{includeText:true}},{session:['floatingEnabled'],backup:['includeText']});
    assert.equal(input.checked,false);assert.equal(input.disabled,false);
    assert.equal(f.exporter.settings().backup.includeText,true);
  }finally{f.dom.window.close();}
});

test('自动备份默认5秒，2050条已加载消息分批上传且不受导出字段选择影响',async()=>{
 const calls=[];const f=boot(async body=>{calls.push(clone(body));return {ok:true,pending:0,uploaded:body.messages?.length || 0};});try{
  f.w.document.body.insertAdjacentHTML('beforeend','<div id="main"><header><span data-testid="conversation-info-header-chat-title">客户</span></header>'+Array.from({length:2050},(_,i)=>'<div class="message-in" data-id="native-'+i+'"><div data-testid="msg-container"><span data-testid="selectable-text">正文'+i+'</span></div></div>').join('')+'</div>');
  assert.equal(f.exporter.settings().backup.intervalSeconds,5);await f.exporter.autoBackup();
  const stages=calls.filter(c=>c.type==='shardx-backup-stage');assert.equal(stages.length,21);assert.equal(stages.reduce((n,c)=>n+c.messages.length,0),2050);assert.ok(stages.every(c=>c.messages.length<=100));assert.equal(new Set(stages.flatMap(c=>c.messages.map(m=>m.id))).size,2050);assert.ok(stages[0].messages[0].text.includes('正文0'));
  const n=calls.length;await f.exporter.autoBackup();assert.equal(calls.length,n,'5秒内不重复采集');
 }finally{f.dom.window.close();}
});

test('分批入队后切换登录账号，不会把旧账号队列当作新账号上传',async()=>{
 const calls=[];let f;f=boot(async body=>{calls.push(body);if(body.type==='shardx-backup-stage')f.switchAccount();return {ok:true,pending:1};});try{
  f.w.document.body.insertAdjacentHTML('beforeend','<div id="main"><header>客户</header><div class="message-in" data-id="native-1"><div data-testid="msg-container"><span data-testid="selectable-text">原账号正文</span></div></div></div>');
  await assert.rejects(f.exporter.autoBackup(),/账号已切换/);assert.equal(calls.filter(c=>c.type==='shardx-backup-stage').length,1);assert.equal(calls[0].accountId,'10001@c.us');assert.equal(calls.filter(c=>c.type==='shardx-backup-flush').length,0);
 }finally{f.dom.window.close();}
});
