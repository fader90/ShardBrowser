// The user explicitly restored the 1.7.70 editor. Exercise its real DOM save
// handler instead of the removed 1.7.74 async saveCustomerProfile API.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {JSDOM}=require('jsdom');
const source=fs.readFileSync(path.join(__dirname,'../content.js'),'utf8');
function fn(name){const m=source.match(new RegExp('^  (?:async )?function '+name+'\\(','m'));assert.ok(m,name);return source.slice(m.index,source.indexOf('\n  }',m.index)+4);}
function fixture({enabled=true,stage=async()=>({ok:true})}={}){
 const dom=new JSDOM('<div id="panel"><div data-content="customer"></div></div>');
 const key='wa:120363411905460760@g.us';
 const profile={name:'SAMPLE group',phone:'525512345678',note:'旧备注',stage:'新客户',intent:'未评估',source:'',important:false,tagIds:[],updatedAt:1};
 const c=vm.createContext({panel:dom.window.document.querySelector('#panel'),copy:{saved:'已保存',note:'备注',stage:'阶段',intent:'意向',source:'来源',important:'重点'},
  customerKey:key,currentKey:key,contactProfiles:{[key]:profile},contactTags:{},tagCatalog:[],deletedTagIds:[],contactDisplayConfig:{},customerDrafts:new Map(),customerSections:new Set(),
  CONTACT_STAGES:['新客户','已联系','跟进中'],CONTACT_INTENTS:['未评估','中意向','高意向'],
  remoteSync:{enabled,ready:true,accountId:'10001@c.us',url:'https://sample.test',records:{['contact:'+key.slice(3)]:{...profile}},dirty:{},managed:{}},runtimeState:{invalidated:false},
  tagEditorCustomer:'',tagEditingId:'',tagQuery:'',contactFilter:{},lastConversationKey:'',customerSearchRevision:0,customerSearchController:null,customerQuickController:null,
  writes:[],queued:[],stage,STORAGE:{tagCatalog:'tags',deletedTagIds:'deleted',contactTags:'contactTags',contactProfiles:'profiles',contactDisplayConfig:'display'},
  currentConversation:()=>({key:c.currentKey,name:'SAMPLE group'}),customerConversation:()=>({key:c.customerKey,name:'SAMPLE group'}),customerProfile:()=>c.contactProfiles[c.customerKey],
  customerSection:(_key,_title,body)=>body,contactStatusClass:()=>'',formatContactTime:()=>'',customerManagementForm:profile=>c.contactProfileForm(profile),
  bindRemoteSyncForm(){},renderCustomerResults(){},scanContactList(){},migrateCustomerTagOwnership(){},updateSyncStatus(){},runRemoteSync(){},
  writeJson:(key,value)=>c.writes.push({key,value:JSON.parse(JSON.stringify(value))}),
  extensionRequest:message=>{c.queued.push(message);return c.stage(message);},setTimeout:()=>1,clearTimeout(){},
 });
 vm.runInContext(['escapeHtml','canonicalSyncJid','contactProfileForm','persistContactStore','queueRemoteChanges','renderCustomerManagement'].map(fn).join('\n'),c);
 c.renderCustomerManagement();
 const field=name=>c.panel.querySelector(`[data-profile-field="${name}"]`);
 const change=(name,value)=>{const el=field(name);if(el.type==='checkbox')el.checked=value;else el.value=value;el.dispatchEvent(new dom.window.Event('input'));el.dispatchEvent(new dom.window.Event('change'));};
 const save=()=>c.panel.querySelector('.save-contact-profile').click();
 return {c,key,dom,field,change,save,profile};
}
test('原1.7.70主资料所有原有字段可编辑，点击保存写入正确群组队列',()=>{
 const f=fixture();f.change('note',' SAMPLE 备注 ');f.save();
 assert.equal(f.profile.note,'SAMPLE 备注');assert.equal(f.c.queued[0].accountId,'10001@c.us');
 assert.equal(f.c.queued[0].changes.find(c=>c.key==='contact:'+f.key.slice(3)).value.note,'SAMPLE 备注');
 assert.equal(f.c.panel.querySelector('[data-status="profile"]').textContent,'已保存');f.dom.window.close();
});
test('原版保存不等待后台队列响应，不锁死输入框和选项',()=>{
 const f=fixture({stage:()=>new Promise(()=>{})});f.change('note','SAMPLE 不等待');f.save();
 for(const el of f.c.panel.querySelectorAll('[data-profile-field],.save-contact-profile'))assert.equal(el.disabled,false);
 f.change('source','SAMPLE 继续输入');assert.equal(f.field('source').value,'SAMPLE 继续输入');f.dom.window.close();
});
test('客户切换后旧保存按钮不修改原客户或其他客户',()=>{
 const f=fixture();f.change('note','不得保存');f.c.customerKey='wa:20002@c.us';f.save();
 assert.equal(f.profile.note,'旧备注');assert.equal(f.c.queued.length,0);f.dom.window.close();
});
test('账号切换后旧保存按钮拒绝写入',()=>{
 const f=fixture();f.change('note','不得保存');f.c.remoteSync.accountId='30003@c.us';f.save();
 assert.equal(f.profile.note,'旧备注');assert.equal(f.c.queued.length,0);f.dom.window.close();
});
test('原版字段保存保持既有手机号，保留历史聊天的匹配数据',()=>{
 const f=fixture();f.change('stage','已联系');f.change('intent','高意向');f.change('source','SAMPLE 网站');f.change('important',true);f.save();
 assert.equal(f.profile.stage,'已联系');assert.equal(f.profile.intent,'高意向');assert.equal(f.profile.source,'SAMPLE 网站');assert.equal(f.profile.important,true);
 assert.equal(f.profile.phone,'525512345678');assert.equal(f.c.queued[0].changes.find(c=>c.key==='contact:'+f.key.slice(3)).value.phone,'525512345678');f.dom.window.close();
});
test('原版本机模式保存到原有资料存储，不进入远程队列',()=>{
 const f=fixture({enabled:false});f.change('note','SAMPLE 本机保存');f.save();
 assert.equal(f.c.queued.length,0);assert.equal(f.c.writes.find(w=>w.key==='profiles').value[f.key].note,'SAMPLE 本机保存');f.dom.window.close();
});
test('后台队列报错保留原版连接状态反馈，输入框仍可继续编辑',async()=>{
 const f=fixture({stage:async()=>({ok:false,error:'SAMPLE 队列失败'})});f.change('note','SAMPLE 待同步');f.save();
 await new Promise(resolve=>setImmediate(resolve));assert.match(f.c.remoteSync.status,/SAMPLE 队列失败/);assert.equal(f.field('note').disabled,false);f.dom.window.close();
});
