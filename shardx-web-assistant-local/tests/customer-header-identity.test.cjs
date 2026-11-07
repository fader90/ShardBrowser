const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {JSDOM}=require('jsdom');
const source=fs.readFileSync(path.join(process.env.CUSTOMER_IDENTITY_SOURCE_DIR || path.join(__dirname,'..'),'content.js'),'utf8');
function fn(name){const start=source.indexOf(`  function ${name}(`);assert.ok(start>=0,name);return source.slice(start,source.indexOf('\n  }',start)+4);}
function fixture(){
 const dom=new JSDOM('<div id="main"><header><div data-testid="conversation-info-header-chat-title"><span dir="auto" title="SAMPLE 联系人提示">SAMPLE group</span></div></header></div>');
 const c=vm.createContext({document:dom.window.document,visibleElement:()=>true,copy:{unknownCustomer:'未识别的客户'},remoteSync:{enabled:true,ready:true,accountId:'10001@c.us',activeId:'120363411905460760@g.us',headerName:'SAMPLE group',chats:[{id:'120363411905460760@g.us',name:'SAMPLE group'}]}});
 vm.runInContext(['cleanConversationTitle','nativeTitleText','titleTextElement','normalizeContactKeyPart','canonicalSyncJid','conversationHeaderTitleElement','currentConversation'].map(fn).join('\n'),c);
 return c;
}
test('客户身份读取结构标题，不把嵌套提示 title 属性误当客户姓名',()=>{
 const c=fixture();assert.equal(c.nativeTitleText(c.conversationHeaderTitleElement()),'SAMPLE group');
});
test('有效账号与会话在嵌套标题下仍能绑定，不锁定客户资料',()=>{
 const c=fixture();assert.equal(c.currentConversation().key,'wa:120363411905460760@g.us');
 c.document.querySelector('[dir="auto"]').textContent='其他客户';
 assert.equal(c.currentConversation().key,'','真实切换仍丢弃旧绑定');
});
