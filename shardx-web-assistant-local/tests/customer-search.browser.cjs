// Runs the production search, index, customer identity and navigation functions
// against synthetic WhatsApp DOM. No real contacts or external services are used.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const source=fs.readFileSync(path.join(__dirname,'../content.js'),'utf8');
const output=process.env.CUSTOMER_SEARCH_ARTIFACTS || '/tmp/niuniu-customer-search';
function production(name) {
  const start=source.search(new RegExp(`  (?:async )?function ${name}\\(`));
  assert.ok(start>=0,name);
  return source.slice(start,source.indexOf('\n  }',start)+4);
}
const names=['cleanConversationTitle','normalizeContactKeyPart','isPhoneTitle','escapeHtml','canonicalSyncJid',
  'nativeTitleText','titleTextElement','contactRowTitle','contactListRows','contactProfileForRow',
  'normalizeCustomerSearchText','customerSearchScope','customerSearchKeyForRow','customerSearchIndex','customerSearchNearWord',
  'matchCustomerSearch','searchSavedCustomers','selectSavedCustomer','locateSavedCustomer','mountCustomerSearch'];

(async()=>{
  fs.mkdirSync(output,{recursive:true});
  const browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  try {
    const page=await browser.newPage({viewport:{width:1216,height:889}}),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>
      body{margin:0;font:14px system-ui;background:#f0f2f5;color:#223b32}#shell{display:flex;height:100vh}
      #sidebar{width:400px;display:flex;flex-direction:column;background:white}h2{padding:16px;margin:0}
      #side{display:flex;flex-direction:column;flex:1;min-height:0}#native-search{margin:12px;padding:12px;border:0;border-radius:8px;background:#eef3f1}
      nav{padding:10px 20px;color:#008069}#pane-side{flex:1;overflow:auto;border-top:1px solid #ddd}
      [data-testid="cell-frame-container"]{padding:18px;border-bottom:1px solid #ddd;cursor:pointer;height:84px;box-sizing:border-box}
      #main{flex:1;padding:24px}#main footer{margin-top:80px}button,input{font:inherit}.hidden{display:none}
    </style><div id="shell"><div id="sidebar"><h2>WhatsApp · SAMPLE</h2><div id="side"><input id="native-search" type="search" placeholder="搜索或开始新聊天"><nav>所有　未读　特别关注　群组</nav><div id="pane-side"></div></div></div>
    <main id="main"><h2>客户资料搜索预览</h2><p>按姓名、备注、手机号或尾号4位搜索。</p><footer><input id="composer" placeholder="输入消息"></footer></main></div>
    <aside id="fixture-panel" class="hidden"><button data-tab="customer">客户资料</button><span class="customer-name"></span></aside>`);
    await page.addScriptTag({content:`
      let customerSearchController=null,customerSearchCache=null,customerSearchRevision=0,contactChatLookup=null,contactFilterFocusTimer=0;
      let contactStoreModeReady=true,contactFilter={query:'',tagId:''},customerSelection={};
      const customerSections=new Set(),tagCatalog=[{id:'a',name:'重点客户'}],runtimeState={invalidated:false};
      const remoteSync={enabled:true,ready:true,accountId:'10001@c.us',chats:[
        {id:'5218114663824@c.us',name:'SAMPLE Alice'}, {id:'8613812349082@c.us',name:'SAMPLE 李先生'},
        {id:'8613811112233@c.us',name:'SAMPLE 未加载客户'},
        {id:'1112223334@c.us',name:'SAMPLE 同名'}, {id:'1112225555@c.us',name:'SAMPLE 同名'}, {id:'8613811116677@c.us',name:'SAMPLE 延迟客户'},
        {id:'8613999912344@c.us',name:'+86 13999912344'}]};
      let contactProfiles={
        'wa:5218114663824@c.us':{name:'SAMPLE Alice',note:'SAMPLE 张女士 墨西哥',stage:'已联系',tagIds:['a']},
        'wa:8613812349082@c.us':{name:'SAMPLE 李先生',note:'SAMPLE 需回访',stage:'新客户',tagIds:[]},
        'wa:8613811112233@c.us':{name:'SAMPLE 未加载客户',note:'SAMPLE 远端资料',tagIds:[]},
        'wa:1112223334@c.us':{name:'SAMPLE 同名',note:'第一个',tagIds:[]},
        'wa:1112225555@c.us':{name:'SAMPLE 同名',note:'第二个',tagIds:[]},
        'wa:8613811116677@c.us':{name:'SAMPLE 延迟客户',note:'用于取消过期导航',tagIds:[]}};
      const panel=document.querySelector('#fixture-panel');
      window.scanCalls=0;window.openedKeys=[];window.profileRenders=0;window.scrollCalls=[];
      function scanContactList(){window.scanCalls++;}
      function renderCustomerManagement(){window.profileRenders++;panel.querySelector('.customer-name').textContent=contactProfiles[customerSelection.key]?.name || '';}
      ${names.map(production).join('\n')}
      function addRow(jid,name){const row=document.createElement('div');row.dataset.testid='cell-frame-container';row.dataset.id=jid;
        row.scrollIntoView=options=>window.scrollCalls.push({jid,options});
        const title=document.createElement('div');title.dataset.testid='cell-frame-title';const span=document.createElement('span');span.title=name;span.textContent=name;title.append(span);row.append(title);
        row.addEventListener('click',()=>{window.openedKeys.push('wa:'+jid);document.querySelector('#main h2').textContent=name;});document.querySelector('#pane-side').append(row);}
      addRow('5218114663824@c.us','SAMPLE Alice');addRow('8613812349082@c.us','SAMPLE 李先生');
      document.querySelector('#native-search').addEventListener('input',event=>{if(event.target.value==='8613811112233')setTimeout(()=>addRow('8613811112233@c.us','SAMPLE 未加载客户'),30);if(event.target.value==='8613811116677')setTimeout(()=>addRow('8613811116677@c.us','SAMPLE 延迟客户'),250);if(event.target.value==='8613999912344')setTimeout(()=>addRow('8613999912344@c.us','+86 13999912344'),30);});
      window.fixture={mountCustomerSearch,searchSavedCustomers,locateSavedCustomer,remoteSync,get controller(){return customerSearchController;},
        edit(){contactProfiles['wa:5218114663824@c.us'].note='SAMPLE 新备注';customerSearchRevision++;customerSearchController.refresh();},
        switchAccount(){remoteSync.accountId='10002@c.us';remoteSync.ready=false;contactProfiles={};customerSearchController.mount(document.querySelector('#pane-side'));},
        seedMany(){for(let i=0;i<200;i++)contactProfiles['wa:'+String(8613900000000+i)+'@c.us']={name:'SAMPLE 客户'+i,note:'SAMPLE 多结果',tagIds:[]};customerSearchRevision++;},
        injectMarkup(){contactProfiles['wa:5218114663824@c.us'].note='<img src=x onerror="window.injected=true">';customerSearchRevision++;},
        addRow,selection(){return customerSelection;},scrollCalls(){return window.scrollCalls;}};
      mountCustomerSearch();
    `});
    const input=page.getByRole('searchbox',{name:'搜索客户资料',exact:true});
    const results=page.locator('#shardx-customer-search').locator('.results');
    await page.evaluate(()=>{for(let i=0;i<10;i++)fixture.mountCustomerSearch();});
    assert.equal(await input.count(),1,'repeated mount must preserve one search input');
    await input.fill('3824');
    await page.waitForFunction(()=>document.querySelector('#shardx-customer-search').shadowRoot.querySelectorAll('[data-key]').length===1);
    assert.match(await results.innerText(),/SAMPLE Alice/);
    assert.match(await results.innerText(),/手机号/);
    assert.equal(await page.evaluate(()=>scanCalls),0,'typing must not scan or scroll native rows');
    assert.equal(await page.locator('#pane-side [data-testid="cell-frame-container"]').count(),2,'search must not hide or rebuild native rows');
    await page.screenshot({path:path.join(output,'customer-search-desktop.png')});
    await input.press('Enter');
    await page.waitForFunction(()=>openedKeys.length===1);
    assert.deepEqual(await page.evaluate(()=>openedKeys),['wa:5218114663824@c.us']);
    assert.equal(await page.locator('#shardx-customer-search .popup').isVisible(),false);
    const composition=await page.evaluate(()=>{const ui=document.querySelector('#shardx-customer-search').shadowRoot,input=ui.querySelector('input'),before=ui.querySelector('.results').innerHTML;input.dispatchEvent(new CompositionEvent('compositionstart'));input.value='不存在的中文';input.dispatchEvent(new InputEvent('input',{isComposing:true,bubbles:true}));return{before,after:ui.querySelector('.results').innerHTML};});
    assert.equal(composition.before,composition.after,'IME composition must not rebuild result DOM');
    await input.evaluate(el=>el.dispatchEvent(new CompositionEvent('compositionend')));
    await page.waitForFunction(()=>document.querySelector('#shardx-customer-search').shadowRoot.querySelector('.status').textContent.includes('未找到'));
    await input.fill('Alice');await page.waitForFunction(()=>document.querySelector('#shardx-customer-search').shadowRoot.querySelector('.popup').hidden===false);
    await page.getByRole('button',{name:'模糊',exact:true}).click();
    assert.equal(await results.locator('[data-key]').count(),0,'precise mode rejects partial names');
    await page.getByRole('button',{name:'精准',exact:true}).click();
    await input.fill('张女士');await page.waitForFunction(()=>document.querySelector('#shardx-customer-search').shadowRoot.querySelectorAll('[data-key]').length===1);
    await input.press('ArrowDown');
    assert.match(await page.evaluate(()=>document.querySelector('#shardx-customer-search').shadowRoot.activeElement?.dataset.key),/3824/);
    await page.locator('#shardx-customer-search [data-key]').press('Escape');
    assert.equal(await page.locator('#shardx-customer-search .popup').isVisible(),false);
    await input.fill('2233');await page.waitForFunction(()=>document.querySelector('#shardx-customer-search').shadowRoot.querySelector('.results').textContent.includes('未加载客户'));
    await results.locator('[data-key="wa:8613811112233@c.us"]').click();
    await page.waitForFunction(()=>openedKeys.includes('wa:8613811112233@c.us'));
    assert.equal(await page.locator('#native-search').inputValue(),'8613811112233','offscreen navigation must search exact target number');
    await input.fill('2344');
    await page.waitForFunction(()=>document.querySelector('#shardx-customer-search').shadowRoot.querySelectorAll('[data-key]').length===1);
    assert.equal(await results.locator('[data-key]').getAttribute('data-key'),'wa:8613999912344@c.us','an unprofiled chat from the native chat directory remains searchable');
    assert.match(await results.innerText(),/12344/);
    assert.equal(await page.evaluate(()=>contactProfiles['wa:8613999912344@c.us']),undefined,'search index must not create a customer profile');
    await results.locator('[data-key=\"wa:8613999912344@c.us\"]').click();
    await page.waitForFunction(()=>openedKeys.includes('wa:8613999912344@c.us'));
    assert.equal(await page.evaluate(()=>fixture.scrollCalls().at(-1).options.block),'center','the selected chat row must be centered in the list');
    await page.evaluate(()=>fixture.addRow('8613999912348@c.us','+86 13999912348'));
    await input.fill('2348');
    await page.waitForFunction(()=>document.querySelector('#shardx-customer-search').shadowRoot.querySelector('[data-key="wa:8613999912348@c.us"]'));
    assert.equal(await results.locator('[data-key]').getAttribute('data-key'),'wa:8613999912348@c.us','a visible phone-only native row is indexed without profile metadata');
    await page.evaluate(()=>{fixture.addRow('1112223334@c.us','SAMPLE 同名');fixture.addRow('1112225555@c.us','SAMPLE 同名');});
    await input.fill('同名');await page.waitForFunction(()=>document.querySelector('#shardx-customer-search').shadowRoot.querySelectorAll('[data-key]').length===2);
    await results.locator('[data-key="wa:1112225555@c.us"]').click();
    assert.equal(await page.evaluate(()=>openedKeys.at(-1)),'wa:1112225555@c.us','duplicate names must open the selected key');
    await input.fill('6677');await page.waitForFunction(()=>document.querySelector('#shardx-customer-search').shadowRoot.querySelectorAll('[data-key]').length===1);
    await results.locator('[data-key="wa:8613811116677@c.us"]').click();
    await input.fill('回访');
    await page.waitForFunction(()=>document.querySelector('[data-id="8613811116677@c.us"]'));
    assert.equal(await page.evaluate(()=>openedKeys.includes('wa:8613811116677@c.us')),false,'changing the search must cancel pending navigation');
    await input.fill('新备注');await page.evaluate(()=>fixture.edit());
    await page.waitForFunction(()=>document.querySelector('#shardx-customer-search').shadowRoot.querySelectorAll('[data-key]').length===1);
    await page.evaluate(()=>fixture.seedMany());await input.fill('多结果');
    await page.waitForFunction(()=>document.querySelector('#shardx-customer-search').shadowRoot.querySelectorAll('[data-key]').length===30);
    await page.getByRole('button',{name:'显示更多客户',exact:true}).click();
    assert.equal(await results.locator('[data-key]').count(),60,'pagination caps DOM size');
    // Repeat the same search: the result DOM must be retained.
    const stable=await page.evaluate(()=>{const ui=document.querySelector('#shardx-customer-search').shadowRoot,first=ui.querySelector('[data-key]');ui.querySelector('input').dispatchEvent(new FocusEvent('focus'));return first===ui.querySelector('[data-key]');});
    assert.equal(stable,true);
    await input.fill('3824');await page.waitForFunction(()=>document.querySelector('#shardx-customer-search').shadowRoot.querySelectorAll('[data-key]').length===1);
    for(const width of [320,390,560]){
      await page.locator('#sidebar').evaluate((el,width)=>el.style.width=width+'px',width);
      const geometry=await page.locator('#shardx-customer-search').evaluate(el=>{const root=el.getBoundingClientRect(),popup=el.shadowRoot.querySelector('.popup').getBoundingClientRect(),input=el.shadowRoot.querySelector('input').getBoundingClientRect(),pane=document.querySelector('#pane-side').getBoundingClientRect();return{rootWidth:root.width,popupWidth:popup.width,inputWidth:input.width,rootBottom:root.bottom,paneTop:pane.top,overflow:el.scrollWidth>el.clientWidth};});
      assert.ok(geometry.popupWidth<=geometry.rootWidth && geometry.inputWidth>80 && !geometry.overflow,JSON.stringify(geometry));
      assert.ok(geometry.rootBottom<=geometry.paneTop+1,'search occupies its own row above the native list');
    }
    await page.locator('#sidebar').evaluate(el=>el.style.width='320px');
    await page.screenshot({path:path.join(output,'customer-search-narrow.png')});
    await page.evaluate(()=>fixture.injectMarkup());await input.fill('<img');
    await page.waitForFunction(()=>document.querySelector('#shardx-customer-search').shadowRoot.querySelector('.results').textContent.includes('<img'));
    assert.equal(await results.locator('img').count(),0,'customer fields must remain escaped text');
    await page.evaluate(()=>fixture.switchAccount());
    assert.equal(await input.inputValue(),'');
    assert.equal(await results.locator('[data-key]').count(),0,'account switch clears result keys');
    assert.equal(await page.locator('#shardx-customer-search .popup').isVisible(),false);
    assert.deepEqual(errors,[]);
    console.log('PASS: phone/name/note search, exact mode, keyboard, stable DOM, offscreen navigation, cache invalidation, account isolation, escaped HTML, 30/60 pagination, 320/390/560px layout');
    console.log('Screenshots: '+output);
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
