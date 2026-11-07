// Browser geometry regression with SAMPLE contacts; no account or network access.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const source = fs.readFileSync(process.env.CONTACT_LAYOUT_SOURCE || path.join(__dirname, '../content.js'), 'utf8');
const out = process.env.CONTACT_LAYOUT_ARTIFACTS || '/tmp/niuniu-contact-layout';
const css = source.match(/hostStyle\.textContent = `([\s\S]*?)`;/)[1];
function functionSource(name) {
  const start = source.indexOf(`  function ${name}(`);
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf('\n  }', start) + 4);
}
const functions = ['cleanConversationTitle', 'nativeTitleText', 'titleTextElement', 'setConversationTitle',
  'isPhoneTitle', 'normalizeContactKeyPart', 'canonicalSyncJid', 'contactPhoneForRow',
  'contactTitleForProfile', 'contactRowTitle', 'contactListRows', 'escapeHtml', 'contactMetaMarkup',
  'contactLayoutStyle', 'updateContactListLayout', 'patchContactMeta', 'renderContactMeta', 'scheduleContactScan',
  'isAssistantNode', 'isAssistantMutation', 'handleObservedMutation'];
if (source.includes('  function contactContentColumn(')) functions.push('contactContentColumn');
const scanContactListSource = functionSource('scanContactList').replace('function scanContactList() {','function scanContactList() { window.contactScanCount++;');
const rows = ['a', 'b', 'c'].map((id, index) => `
  <div data-testid="list-item-${index}" style="position:absolute;width:100%;height:76px;transform:translateY(${index * 76}px)">
    <div data-testid="${index === 0 ? 'message-yourself-row' : 'cell-frame-container'}" data-id="${id}">
      <div class="avatar" aria-label="SAMPLE 头像">${id.toUpperCase()}</div>
      <div class="native-column">
        <div class="native-title-line"><div data-testid="cell-frame-title"><span title="SAMPLE ${id}" dir="auto">SAMPLE ${id}</span></div><time data-testid="cell-frame-primary-detail">08:54</time></div>
        <div class="native-message-line"><span class="native-message">✓ SAMPLE 最新消息，保持在备注下方</span><button aria-label="SAMPLE 菜单">⌄</button></div>
      </div>
    </div>
  </div>`).join('');
const html = `<!doctype html><meta charset="utf-8"><title>SAMPLE 联系人位置回归</title>
  <style>body{margin:0;padding:20px;font:16px/1.4 sans-serif;background:#f2f4f3}h1{font-size:16px}#pane-side{width:440px;background:white;position:relative}.grid{position:relative;height:228px}
  [data-testid="cell-frame-container"],[data-testid="message-yourself-row"]{display:flex;align-items:center;height:76px;width:100%;box-sizing:border-box;padding:8px 12px;gap:12px;border-bottom:1px solid #e3e6e4}
  .avatar{width:48px;height:48px;flex-shrink:0;border-radius:50%;display:grid;place-items:center;background:#d5e6de;color:#295340;font-weight:700}
  .native-column{display:flex;flex-direction:column;justify-content:center;flex:1 1 auto;width:100%;min-width:0;height:100%}
  .native-title-line,.native-message-line{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
  [data-testid="cell-frame-title"]{flex:1;min-width:0;overflow:hidden}.native-title-line span{white-space:nowrap}.native-title-line time{font-size:12px;color:#69756e;flex-shrink:0}
  .native-message{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#69756e;font-size:14px}.native-message-line button{flex-shrink:0;border:0;background:none}
  </style><h1>SAMPLE 联系人列表 · 仅虚构资料</h1><div id="pane-side"><div class="grid" style="height:228px">${rows}</div></div>`;

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({headless:true, executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  try {
    const page = await browser.newPage({viewport:{width:800,height:900}});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const mountFixture = async () => {
    await page.goto('about:blank');
    await page.setContent(html);
    await page.addStyleTag({content:css});
    await page.addScriptTag({content:`
      const defaults=Object.fromEntries(['showTags','showNote','showStage','showIntent','showSource','showStats','showImportant'].map(k=>[k,true]));
      const profiles={a:{note:'SAMPLE 联系人备注（自己）',stage:'新客户',intent:'未评估',source:'广告',messageCount:19,tagIds:['t']},b:{note:'',stage:'新客户',intent:'未评估',source:'转介绍',messageCount:1,tagIds:[]}};
      const tagCatalog=[{id:'t',name:'SAMPLE 已同步标签',color:'#8068c7'}];
      const copy={stage:'客户阶段',intent:'意向',source:'来源',important:'重点客户'};
      const CONTACT_STATUS_CLASSES={stage:{'新客户':'stage-new','已联系':'stage-contacted','跟进中':'stage-follow-up','已成交':'stage-won','已流失':'stage-lost'},intent:{'未评估':'intent-unassessed','低意向':'intent-low','中意向':'intent-medium','高意向':'intent-high'}};
      const contactListLayouts=new WeakMap(),contactLayoutObservedNodes=new Set(),contactMetaRenderStates=new WeakMap();
      const remoteSync={enabled:false,chats:[]};
      let contactLayoutUpdating=false;
      let contactStoreModeReady=false;
      const contactListResizeObserver={observe(){},unobserve(){}};
      function contactDisplayConfigForProfile(p){return {...defaults,...p?.displayConfig};}
      function contactProfileForRow(row){return profiles[row.dataset.id] || null;}
      function contactMatchesFilter(){return true;}
      function formatContactTime(){return '刚刚';}
      function renderConversationHeaderTitle(){}
      const runtimeState={invalidated:false};
      let contactScanFrame=0;
      window.contactScanCount=0;
      ${functions.filter(name=>name!=='scanContactList').map(functionSource).join('\n')}
      ${scanContactListSource}
      window.fixture={profiles,tagCatalog,scanContactList,scheduleContactScan,handleObservedMutation,selectDataSource:()=>{contactStoreModeReady=true;scanContactList();},runtimeState};
      scanContactList();
    `});
    assert.equal(await page.locator('[data-shardx-contact-meta], [data-shardx-contact-avatar-meta]').count(),0,'startup must not paint legacy local profiles before choosing data source');
    await page.evaluate(()=>fixture.selectDataSource());
    assert.equal(await page.locator('.shardx-contact-profile').first().evaluate(el=>getComputedStyle(el.parentElement.parentElement).visibility),'visible','first mount must not hide fields until a later frame');
    assert.equal(await page.locator('[data-id="a"] .stage').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(23, 105, 194)','新客户阶段应应用高反差蓝色');
    await page.evaluate(()=>{fixture.profiles.a.stage='已成交';fixture.scanContactList();});
    assert.equal(await page.locator('[data-id="a"] .stage').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(22, 125, 61)','已成交阶段应应用高反差绿色');
    };
    await mountFixture();
    const row = page.locator('[data-id="a"]');
    const geometry = async () => row.evaluate(el => {
      const rect = selector => { const r=el.querySelector(selector).getBoundingClientRect();return {x:r.x,y:r.y,right:r.right,bottom:r.bottom,width:r.width,height:r.height}; };
      return {avatar:rect('.avatar'),title:rect('[data-testid="cell-frame-title"]'),message:rect('.native-message-line'),meta:rect('[data-shardx-contact-meta]'),profile:rect('.shardx-contact-profile'),tags:rect('.shardx-contact-tags'),stage:rect('.stage'),intent:rect('.intent'),source:rect('.source'),rowDisplay:getComputedStyle(el).display,contentDisplay:getComputedStyle(el.querySelector('.native-column')).display};
    });
    await page.screenshot({path:path.join(out,'contact-list.png')});
    const verify = async width => {
      await page.locator('#pane-side').evaluate((el, w) => {el.style.width=w+'px';window.fixture.scanContactList();}, width);
      const g=await geometry();
      assert.ok(g.title.x>=g.avatar.right, `备注应位于头像右侧 (${width}px): ${JSON.stringify(g)}`);
      assert.ok(g.title.y<g.avatar.bottom, '备注与头像应位于同一顶部区域');
      assert.ok(g.message.x>=g.avatar.right && g.message.y>=g.title.bottom-1, '最新消息应在头像右侧、备注下方');
      assert.ok(g.meta.x>=g.avatar.right && g.meta.y>=g.message.bottom-1, '标签应在右侧文字列、最新消息下方');
      assert.ok(Math.abs(g.profile.x-g.avatar.x)<1 && g.profile.y>=g.avatar.bottom-1, '客户阶段、意向、来源固定在头像正下方');
      assert.ok(g.intent.y>=g.stage.bottom && g.source.y>=g.intent.bottom, '头像下方按阶段、意向、来源纵向排列');
      assert.ok(g.tags.x>=g.avatar.right && g.tags.y>=g.message.bottom-1, '标签默认在最新消息下方');
      const rows=await page.locator('[data-testid^="list-item-"]').evaluateAll(items=>items.map(item=>{const r=item.getBoundingClientRect();return {y:r.y,bottom:r.bottom};}));
      for(let i=1;i<rows.length;i++)assert.ok(rows[i].y>=rows[i-1].bottom-1,'虚拟列表行不得重叠');
      const pane=await page.locator('#pane-side').evaluate(el=>({scroll:el.scrollWidth,width:el.clientWidth}));
      assert.ok(pane.scroll<=pane.width+1,'侧栏不得横向溢出');
    };
    for(const width of [440,320,560])await verify(width);
    await page.evaluate(()=>{fixture.profiles.a.note='SAMPLE 长备注 '.repeat(8);fixture.profiles.a.source='SAMPLE 长客户来源'.repeat(6);fixture.tagCatalog[0].name='SAMPLE 长标签'.repeat(12);fixture.scanContactList();});
    await verify(320);
    // Migrate an already-injected old row and tolerate replacement of the native text column.
    await row.evaluate(el=>{el.append(el.querySelector('[data-shardx-contact-meta]'));const column=el.querySelector('.native-column');const next=column.cloneNode(true);column.replaceWith(next);window.fixture.scanContactList();});
    await verify(440);
    const stability=await page.evaluate(async()=>{
      fixture.tagCatalog[0].name='SAMPLE 标签 "引号" & <尖括号> \'单引号\'';
      fixture.profiles.a.source='SAMPLE 来源 "广告" & <渠道>';
      fixture.scanContactList();
      const pane=document.querySelector('#pane-side'),row=pane.querySelector('[data-id="a"]');
      const tag=row.querySelector('.shardx-contact-tag'),stage=row.querySelector('.stage'),intent=row.querySelector('.intent'),source=row.querySelector('.source');
      const observer=new MutationObserver(()=>{});
      observer.observe(pane,{childList:true,characterData:true,attributes:true,subtree:true});
      for(let i=0;i<30;i++)fixture.scanContactList();
      const unchangedMutations=observer.takeRecords().length;
      fixture.profiles.a.messageCount++;
      fixture.scanContactList();
      const statMutations=observer.takeRecords();
      fixture.profiles.a.stage='跟进中';fixture.tagCatalog[0].color='#1677ff';
      fixture.scanContactList();
      const fieldMutations=observer.takeRecords();
      // Metadata edits are assistant mutations and must not schedule new scans.
      const ownMutations=[...statMutations,...fieldMutations].every(isAssistantMutation);
      const sameNodes=tag===row.querySelector('.shardx-contact-tag')&&stage===row.querySelector('.stage')&&intent===row.querySelector('.intent')&&source===row.querySelector('.source');
      const removedNodes=[...statMutations,...fieldMutations].reduce((n,m)=>n+m.removedNodes.length,0);
      const frames=[];
      for(let i=0;i<6;i++){
        // Switching open conversations changes main content, not these sidebar customers.
        document.body.dataset.sampleConversation=i%2?'SAMPLE b':'SAMPLE a';
        fixture.scanContactList();
        await new Promise(requestAnimationFrame);
        frames.push([...row.querySelectorAll('.shardx-contact-meta')].every(el=>getComputedStyle(el).visibility==='visible'&&getComputedStyle(el).display!=='none'));
      }
      observer.disconnect();
      return {unchangedMutations,sameNodes,removedNodes,ownMutations,frames};
    });
    assert.equal(stability.unchangedMutations,0,'unchanged repeated scans must not write DOM or classes');
    assert.equal(stability.sameNodes,true,'stats, stage and color updates must preserve existing tag/field nodes');
    assert.equal(stability.removedNodes,0,'updates must not remove/rebuild metadata nodes');
    assert.equal(stability.ownMutations,true,'metadata changes must not trigger observer scan loops');
    assert.ok(stability.frames.every(Boolean),'metadata must stay visible across sampled frames');
    const churn=await page.evaluate(()=>{
      const el=document.querySelector('[data-id="a"]'),column=el.querySelector('.native-column'),avatar=el.querySelector('.avatar');
      const before={row:getComputedStyle(el).display,content:getComputedStyle(column).display,titleWhitespace:getComputedStyle(el.querySelector('[data-testid="cell-frame-title"] span')).whiteSpace,...(()=>{const t=el.querySelector('[data-testid="cell-frame-title"]').getBoundingClientRect(),m=el.querySelector('.native-message-line').getBoundingClientRect(),a=avatar.getBoundingClientRect();return{titleX:t.x,messageX:m.x,avatarRight:a.right}})()};
      el.classList.remove('shardx-contact-row-has-meta');column.classList.remove('shardx-contact-content-column');avatar.classList.remove('shardx-contact-avatar-column');
      const after={row:getComputedStyle(el).display,content:getComputedStyle(column).display,titleWhitespace:getComputedStyle(el.querySelector('[data-testid="cell-frame-title"] span')).whiteSpace,...(()=>{const t=el.querySelector('[data-testid="cell-frame-title"]').getBoundingClientRect(),m=el.querySelector('.native-message-line').getBoundingClientRect(),a=avatar.getBoundingClientRect();return{titleX:t.x,messageX:m.x,avatarRight:a.right}})()};
      fixture.scanContactList();return{before,after};
    });
    assert.equal(churn.after.row,'grid','native rerendered classes must not revert row layout');
    assert.equal(churn.after.content,'flex','native rerendered classes must not revert content column');
    assert.equal(churn.after.titleWhitespace,churn.before.titleWhitespace,'title wrapping must remain stable during React class replacement');
    assert.equal(churn.after.titleX,churn.before.titleX,'metadata selectors must prevent title movement during class churn');
    assert.equal(churn.after.messageX,churn.before.messageX,'metadata selectors must prevent message movement during class churn');
    const scanScheduling=await page.evaluate(async()=>{
      const pane=document.querySelector('#pane-side'),row=pane.querySelector('[data-id="a"]');
      const observer=new MutationObserver(records=>records.forEach(fixture.handleObservedMutation));
      observer.observe(pane,{attributes:true,attributeFilter:['class','data-id'],childList:true,characterData:true,subtree:true});
      let before=window.contactScanCount;
      row.classList.remove('shardx-contact-row-has-meta');
      row.querySelector('.native-column').classList.remove('shardx-contact-content-column');
      row.querySelector('.avatar').classList.remove('shardx-contact-avatar-column');
      const during={row:getComputedStyle(row).display,content:getComputedStyle(row.querySelector('.native-column')).display};
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      const after=window.contactScanCount-before;
      observer.disconnect();
      return {during,after,rowClass:row.classList.contains('shardx-contact-row-has-meta'),contentClass:row.querySelector('.native-column').classList.contains('shardx-contact-content-column')};
    });
    assert.equal(scanScheduling.during.row,'grid','metadata selector must hold grid geometry during React class replacement');
    assert.equal(scanScheduling.during.content,'flex','content selector must hold the right text column during React class replacement');
    assert.ok(scanScheduling.after>=1&&scanScheduling.after<=2,'class/id mutations must coalesce and rescan before a painted frame');
    assert.equal(scanScheduling.rowClass,true,'the next-frame scan restores row markers');
    assert.equal(scanScheduling.contentClass,true,'the next-frame scan restores content markers');
    assert.equal(await row.locator('[data-shardx-contact-meta]').count(),1);
    await page.evaluate(()=>{fixture.profiles.a.note='SAMPLE 联系人备注（自己）';fixture.profiles.a.source='广告';fixture.tagCatalog[0].name='SAMPLE 已同步标签';fixture.scanContactList();});
    await page.screenshot({path:path.join(out,'contact-list.png')});
    // React reuses the row for a different contact; no note or tags may leak.
    await row.evaluate(el=>{el.dataset.id='c';const title=el.querySelector('[data-testid="cell-frame-title"] span');title.textContent='SAMPLE c';title.title='SAMPLE c';window.fixture.scanContactList();});
    const reused=page.locator('[data-testid="message-yourself-row"]');
    assert.equal(await reused.locator('[data-testid="cell-frame-title"]').innerText(),'SAMPLE c');
    assert.equal(await reused.locator('[data-shardx-contact-meta]').count(),0);
    assert.equal(await reused.locator('[data-shardx-contact-avatar-meta]').count(),0);
    assert.equal(await reused.locator('.shardx-contact-content-column').count(),0);
    await reused.evaluate(el=>{el.dataset.id='a';const title=el.querySelector('[data-testid="cell-frame-title"] span');title.textContent='SAMPLE a';title.title='SAMPLE a';window.fixture.scanContactList();});
    await verify(440);
    // Either column may be empty; avatar-only fields must still expand virtual rows.
    await page.evaluate(()=>{fixture.profiles.a.displayConfig={showTags:false,showImportant:false,showStats:false};fixture.scanContactList();});
    assert.equal(await row.locator('[data-shardx-contact-meta]').count(),0);
    assert.equal(await row.locator('[data-shardx-contact-avatar-meta]').count(),1);
    assert.ok(await row.evaluate(el=>{const r=el.getBoundingClientRect(),p=el.querySelector('.shardx-contact-avatar-meta').getBoundingClientRect();return r.bottom>=p.bottom;}));
    await page.evaluate(()=>{fixture.profiles.a.displayConfig={showStage:false,showIntent:false,showSource:false};fixture.scanContactList();});
    assert.equal(await row.locator('[data-shardx-contact-avatar-meta]').count(),0);
    assert.equal(await row.locator('[data-shardx-contact-meta]').count(),1);
    // The native message/menu nodes stay intact; turning fields off restores virtual occupancy.
    await page.evaluate(()=>{window.nativeMessage=document.querySelector('[data-id="a"] .native-message-line');for(const p of Object.values(fixture.profiles))p.displayConfig=Object.fromEntries(['showTags','showNote','showStage','showIntent','showSource','showStats','showImportant'].map(k=>[k,false]));fixture.scanContactList();});
    assert.equal(await row.locator('[data-shardx-contact-meta]').count(),0);
    assert.equal(await row.locator('[data-shardx-contact-avatar-meta]').count(),0);
    assert.equal(await row.locator('.shardx-contact-content-column').count(),0);
    assert.equal(await row.locator('[data-testid="cell-frame-title"]').innerText(),'SAMPLE a');
    assert.equal(await page.evaluate(()=>nativeMessage===document.querySelector('[data-id="a"] .native-message-line')),true);
    assert.equal(await page.locator('.grid').evaluate(el=>el.style.height),'228px');
    for(let refresh=0;refresh<2;refresh++){
      await mountFixture();
      await verify(320);
    }
    await page.evaluate(()=>{
      fixture.profiles.c={note:'',stage:'新客户',intent:'未评估',source:'',messageCount:0,tagIds:[]};
      fixture.profiles.a.stage='已成交';fixture.profiles.a.intent='高意向';
      fixture.profiles.b.stage='已联系';fixture.profiles.b.intent='低意向';
      fixture.profiles.c.stage='已流失';fixture.profiles.c.intent='中意向';
      fixture.scanContactList();
    });
    const palette=await page.evaluate(()=>{
      const classes=['stage-new','stage-contacted','stage-follow-up','stage-won','stage-lost','intent-unassessed','intent-low','intent-medium','intent-high'];
      const probes=classes.map(statusClass=>{const el=document.createElement('span');el.className=`shardx-contact-profile-item ${statusClass.startsWith('stage-')?'stage':'intent'} ${statusClass}`;document.body.append(el);return el;});
      const colors=probes.map(el=>getComputedStyle(el).backgroundColor);
      probes.forEach(el=>el.remove());
      return Object.fromEntries(classes.map((statusClass,index)=>[statusClass,colors[index]]));
    });
    assert.equal(new Set(Object.values(palette)).size,9,'全部阶段和意向状态应使用互不相同的背景色');
    assert.notEqual(palette['stage-contacted'],palette['stage-won'],'已联系不得与已成交共用绿色');
    assert.equal(palette['stage-won'],'rgb(22, 125, 61)','已成交阶段继续使用绿色');
    const whiteContrast=color=>{
      const [r,g,b]=color.match(/\d+/g).map(Number).map(channel=>{const value=channel/255;return value<=0.04045?value/12.92:((value+0.055)/1.055)**2.4;});
      return 1.05/(0.2126*r+0.7152*g+0.0722*b+0.05);
    };
    assert.ok(Object.values(palette).every(color=>whiteContrast(color)>=4.5),'所有状态底色与白字的对比度应达到 4.5:1');
    await page.screenshot({path:path.join(out,'contact-status-colors.png')});
    assert.deepEqual(errors,[]);
    console.log('Chrome SAMPLE contact layout passed: geometry, long fields, row reuse, startup source selection, repeated mount, zero DOM writes in 30 unchanged scans, stable nodes for live updates, no observer feedback or hidden frames. Screenshots: '+path.join(out,'contact-list.png')+' and '+path.join(out,'contact-status-colors.png'));
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
