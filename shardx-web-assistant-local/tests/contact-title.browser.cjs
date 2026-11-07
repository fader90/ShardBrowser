const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const source = fs.readFileSync(process.env.CONTACT_TITLE_SOURCE || path.join(__dirname, '../content.js'), 'utf8');
function functionSource(name) {
  const start = source.indexOf(`  function ${name}(`);
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf('\n  }', start) + 4);
}
const functions = [
  'visibleElement', 'cleanConversationTitle', 'nativeTitleText', 'titleTextElement',
  'setConversationTitle', 'isPhoneTitle', 'normalizeContactKeyPart',
  'canonicalSyncJid', 'contactPhoneForRow', 'conversationPhoneForDisplay', 'contactTitleForProfile', 'conversationHeaderTitleElement',
  'profileForKey', 'currentConversation', 'renderConversationHeaderTitle',
];

(async () => {
  const browser = await chromium.launch({headless:true, executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(Number(process.env.CONTACT_TITLE_TIMEOUT_MS) || 30000);
    await page.setContent(`<!doctype html><div id="main"><header><div data-testid="conversation-info-header-chat-title"><span dir="auto" title="+8613800138000">+8613800138000</span></div></header><div data-testid="msg-container" data-id="false_8613800138000_1"></div></div>`);
    await page.addScriptTag({content:`
      const host={contains:()=>false};
      const copy={unknownCustomer:'未知客户'};
      const contactDisplayConfig={showNote:true};
      const remoteSync={enabled:false,ready:true,accountId:'',activeId:'',headerName:'',chats:[]};
      let contactProfiles={'chat:+8613800138000':{note:'客户备注',displayConfig:{showNote:true}}};
      function normalizeContactDisplayConfig(value){return {showNote:value?.showNote!==false};}
      function contactDisplayConfigForProfile(profile){return {showNote:profile?.displayConfig?.showNote!==false};}
      function canonicalSyncJid(value){const jid=String(value||'').replace(/:\\d+(?=@)/,'').replace(/@s\\.whatsapp\\.net$/,'@c.us');return /^[0-9]+(?:-[0-9]+)?@(c\\.us|lid|g\\.us)$/.test(jid)?jid:'';}
      ${functions.map(functionSource).join('\n')}
      window.fixture={renderConversationHeaderTitle,currentConversation,contactProfiles,contactPhoneForRow,contactTitleForProfile};
    `});
    await page.evaluate(() => fixture.renderConversationHeaderTitle());
    const local = await page.locator('[data-testid="conversation-info-header-chat-title"] span').evaluate(el => ({text:el.textContent,native:el.getAttribute('data-shardx-native-title'),same:el.parentElement.firstElementChild===el}));
    assert.deepEqual(local,{text:'客户备注 +8613800138000',native:'+8613800138000',same:true});
    const sidebarTitle = await page.evaluate(() => {
      const row=document.createElement('div');row.setAttribute('data-id','8613800138000@c.us');
      const title=document.createElement('span');title.textContent='客户';row.append(title);document.body.append(row);
      const phone=fixture.contactPhoneForRow(row,'客户');
      return fixture.contactTitleForProfile(fixture.contactProfiles['chat:+8613800138000'],'客户',phone);
    });
    assert.equal(sidebarTitle,'客户备注 +8613800138000');

    await page.evaluate(() => {
      remoteSync.enabled=true;remoteSync.ready=true;remoteSync.accountId='10001@c.us';remoteSync.activeId='';remoteSync.headerName='旧标题';
      remoteSync.chats=[{id:'8613800138000@c.us',name:'+8613800138000'}];
      contactProfiles={'wa:8613800138000@c.us':{note:'客户备注',displayConfig:{showNote:true}}};
    });
    const remote = await page.evaluate(() => {const conversation=fixture.currentConversation();fixture.renderConversationHeaderTitle(conversation);return {key:conversation.key,text:document.querySelector('[data-testid="conversation-info-header-chat-title"] span').textContent};});
    assert.deepEqual(remote,{key:'wa:8613800138000@c.us',text:'客户备注 +8613800138000'});
    console.log('PASS: header note uses nested title node, local phone prefix, and remote JID fallback');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
