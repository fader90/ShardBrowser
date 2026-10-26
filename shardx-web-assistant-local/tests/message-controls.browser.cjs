// Browser regression for quoted message extraction and quick scroll controls.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');

const source=fs.readFileSync(path.join(__dirname,'../content.js'),'utf8');
const out=process.env.MESSAGE_CONTROLS_ARTIFACTS || '/tmp/niuniu-message-controls';
const css=source.match(/hostStyle\.textContent = `([\s\S]*?)`;/)[1];
function functionSource(name){const start=source.indexOf(`  function ${name}(`);assert.ok(start>=0,name);return source.slice(start,source.indexOf('\n  }',start)+4);}
const functions=['messageTextElement','messageText','findNativeScrollBottomButton','setQuickScrollAnchorPosition','setQuickScrollExpanded','loadQuickScrollPosition','saveQuickScrollPosition','moveQuickScrollControl','finishQuickScrollDrag','updateQuickScrollControlPosition','observeQuickScrollPositionChanges','conversationMessageScroller','scrollConversationUp','renderQuickScrollControls','scheduleQuickScrollControls'];
const fixtureState='const STORAGE={quickScrollPosition:"shardx.webAssistant.quickScrollPosition.v1"};let quickScrollControls=null;let quickScrollNativeButton=null;let quickScrollMessageScroller=null;let quickScrollFrame=0;let quickScrollLongPressTimer=0;let quickScrollSuppressClick=false;let quickScrollOutsideClickInstalled=false;let quickScrollPositionLoadStarted=false;let quickScrollSavedPosition=null;let quickScrollAnchorPosition=null;let quickScrollDrag=null;let quickScrollObservedMain=null;let quickScrollObservedNativeButton=null;let quickScrollPositionObserver=null;let quickScrollNativeResizeObserver=null;let quickScrollLayoutResizeObserver=null;let quickScrollObservedLayoutMain=null;let quickScrollObservedLayoutScroller=null;window.chrome={storage:{local:{data:{},get:async defaults=>({...defaults,...window.chrome.storage.local.data}),set:async values=>Object.assign(window.chrome.storage.local.data,values)}}};';
const messages=Array.from({length:50},(_,index)=>`<div data-testid="msg-container" style="height:48px;min-height:48px;display:flex;align-items:center">SAMPLE message ${index+1}</div>`).join('');
const html=`<!doctype html><meta charset="utf-8"><title>SAMPLE 消息快捷操作回归</title>
<style>body{margin:0;padding:24px;font:14px sans-serif;background:#f2f4f3}#main{position:relative;width:560px;height:420px;background:white}#conversation{height:320px;overflow-y:auto;overscroll-behavior:contain}.quoted{padding:8px;background:#eee}#scroll-bottom{position:absolute;right:12px;bottom:12px;width:40px;height:40px;border:0;border-radius:50%;background:#fff;box-shadow:0 1px 4px #777;display:none}</style>
<h1>SAMPLE 消息操作隔离回归</h1><div id="main"><div id="quoted-outgoing" data-testid="msg-container"><div data-testid="quoted-message" class="quoted"><span data-testid="selectable-text">Hola, esta es la prueba de función de traducción</span></div><span data-testid="selectable-text">Problemas de traducción de referencias de prueba</span></div><div id="quoted-incoming" data-testid="msg-container"><div data-testid="quoted-message-container" class="quoted"><span data-testid="selectable-text">SAMPLE quoted incoming text</span></div><span data-testid="selectable-text">SAMPLE incoming sender message</span></div><div id="conversation" data-testid="conversation-panel-messages">${messages}</div><button id="scroll-bottom" aria-label="滚动到底部" type="button"><svg viewBox="0 0 10 10"><path d="M2 3l3 3 3-3"/></svg></button></div>`;

(async()=>{
  fs.mkdirSync(out,{recursive:true});
  const browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  try{
    const page=await browser.newPage({viewport:{width:800,height:700}});
    await page.setContent(html);
    await page.addStyleTag({content:css});
    await page.addScriptTag({content:fixtureState+'\n'+functions.map(functionSource).join('\n')+'\nwindow.messageControlFixture={messageText,messageTextElement,renderQuickScrollControls,scrollConversationUp};'});
    assert.equal(await page.evaluate(()=>messageControlFixture.messageText(document.querySelector('#quoted-outgoing'))),'Problemas de traducción de referencias de prueba');
    assert.equal(await page.evaluate(()=>messageControlFixture.messageText(document.querySelector('#quoted-incoming'))),'SAMPLE incoming sender message');
    await page.locator('#conversation').evaluate(el=>{el.scrollTop=600;});
    await page.evaluate(()=>messageControlFixture.renderQuickScrollControls());
    const controls=page.locator('#shardx-quick-scroll-controls');
    assert.equal(await controls.locator('button').count(),4,'one main control and three hidden size choices should be mounted');
    assert.equal(await controls.locator('button:visible').count(),1,'only the up button is visible by default');
    assert.equal(await controls.locator('button[data-action="up"]').getAttribute('aria-label'),'向上滚动 5 条消息；双击或长按选择滚动数量');
    assert.deepEqual(await controls.locator('button[data-count]').evaluateAll(buttons=>buttons.map(button=>button.getAttribute('aria-label'))),[
      '向上滚动 10 条消息','向上滚动 20 条消息','向上滚动 30 条消息',
    ]);
    assert.equal(await page.locator('#shardx-quick-scroll-controls').getAttribute('data-expanded'),null);
    await page.evaluate(()=>{window.renderRectReadCount=0;window.originalRenderRect=Element.prototype.getBoundingClientRect;Element.prototype.getBoundingClientRect=function(){window.renderRectReadCount++;return window.originalRenderRect.call(this);};});
    await page.evaluate(()=>messageControlFixture.renderQuickScrollControls());
    assert.equal(await page.evaluate(()=>window.renderRectReadCount),0,'ordinary message scans should not reposition or measure the controls');
    await page.evaluate(()=>{Element.prototype.getBoundingClientRect=window.originalRenderRect;});
    const hiddenNativePlacement=await page.evaluate(()=>({controls:document.querySelector('#shardx-quick-scroll-controls').getBoundingClientRect().toJSON(),pane:document.querySelector('#conversation').getBoundingClientRect().toJSON()}));
    assert.ok(hiddenNativePlacement.controls.width>0 && hiddenNativePlacement.controls.height>0,'up controls should remain visible while WhatsApp hides its bottom button');
    assert.ok(hiddenNativePlacement.controls.right<=hiddenNativePlacement.pane.right && hiddenNativePlacement.controls.bottom<=hiddenNativePlacement.pane.bottom,'hidden-bottom state should anchor controls inside the message pane');
    await page.locator('#scroll-bottom').evaluate(button=>{button.style.display='block';});
    await page.waitForFunction(()=>document.querySelector('#shardx-quick-scroll-controls').getBoundingClientRect().bottom<=document.querySelector('#scroll-bottom').getBoundingClientRect().top);
    const placement=await page.evaluate(()=>({controls:document.querySelector('#shardx-quick-scroll-controls').getBoundingClientRect().toJSON(),bottom:document.querySelector('#scroll-bottom').getBoundingClientRect().toJSON()}));
    assert.ok(placement.controls.bottom<=placement.bottom.top,'quick scroll controls must sit above native scroll-to-bottom button');
    await page.locator('#scroll-bottom').evaluate(button=>{button.style.display='none';});
    await page.waitForFunction(()=>{const c=document.querySelector('#shardx-quick-scroll-controls').getBoundingClientRect();const p=document.querySelector('#conversation').getBoundingClientRect();return c.right<=p.right&&c.bottom<=p.bottom;});
    await page.locator('#scroll-bottom').evaluate(button=>{button.style.display='block';});
    await page.waitForFunction(()=>document.querySelector('#shardx-quick-scroll-controls').getBoundingClientRect().bottom<=document.querySelector('#scroll-bottom').getBoundingClientRect().top);
    const scroller=page.locator('#conversation');
    const start=await scroller.evaluate(el=>el.scrollTop);
    await page.evaluate(()=>{window.layoutReadCount=0;window.originalGetBoundingClientRect=Element.prototype.getBoundingClientRect;Element.prototype.getBoundingClientRect=function(){window.layoutReadCount++;return window.originalGetBoundingClientRect.call(this);};});
    await controls.locator('button[data-action="up"]').click();
    await page.waitForTimeout(600);
    const afterFive=await scroller.evaluate(el=>el.scrollTop);
    assert.ok(afterFive<start-180,`single click should move upward by five messages (${start} -> ${afterFive})`);
    assert.ok(await page.evaluate(()=>window.layoutReadCount)<=6,`single-click navigation should make at most six layout reads (got ${await page.evaluate(()=>window.layoutReadCount)})`);
    await page.evaluate(()=>{Element.prototype.getBoundingClientRect=window.originalGetBoundingClientRect;});
    await controls.locator('button[data-action="up"]').dblclick();
    assert.equal(await controls.getAttribute('data-expanded'),'true','double click should reveal the size choices');
    assert.equal(await controls.locator('button:visible').count(),4,'expanded menu should show all three size choices');
    const beforeTwenty=await scroller.evaluate(el=>el.scrollTop);
    await controls.locator('button[data-count="20"]').click();
    await page.waitForTimeout(600);
    const afterTwenty=await scroller.evaluate(el=>el.scrollTop);
    assert.ok(afterTwenty<beforeTwenty-300,`20-message choice should move upward (${beforeTwenty} -> ${afterTwenty})`);
    assert.equal(await controls.getAttribute('data-expanded'),'false','choosing a size should collapse the menu');
    const upButton=controls.locator('button[data-action="up"]');
    await upButton.dispatchEvent('pointerdown',{isPrimary:true,button:0});
    await page.waitForTimeout(500);
    assert.equal(await controls.getAttribute('data-expanded'),'true','long press should reveal the size choices');
    await upButton.dispatchEvent('pointerup',{isPrimary:true,button:0});
    await upButton.dispatchEvent('click',{detail:1});
    assert.equal(await controls.getAttribute('data-expanded'),'true','the synthetic click after long press must not scroll or close the menu');
    await upButton.focus();
    await upButton.press('ArrowDown');
    assert.equal(await controls.getAttribute('data-expanded'),'true','keyboard users should also be able to reveal the size choices');
    assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('data-count')),'10','keyboard expansion should focus the first size choice');
    await controls.evaluate(el=>el.dataset.expanded='false');
    const dragStart=await upButton.boundingBox();
    await page.mouse.move(dragStart.x+20,dragStart.y+20);
    await page.mouse.down();
    await page.mouse.move(dragStart.x+94,dragStart.y+82,{steps:5});
    await page.mouse.up();
    const persistedPosition=await page.evaluate(()=>window.chrome.storage.local.data[STORAGE.quickScrollPosition]);
    assert.ok(persistedPosition&&persistedPosition.left>0&&persistedPosition.top>0,'dragging should save the control position');
    const draggedBox=await upButton.boundingBox();
    assert.ok(Math.abs(draggedBox.x-persistedPosition.left)<2&&Math.abs(draggedBox.y-persistedPosition.top)<2,'drag should move the button to its stored coordinates');
    await page.evaluate(()=>{quickScrollPositionObserver?.disconnect();quickScrollNativeResizeObserver?.disconnect();quickScrollLayoutResizeObserver?.disconnect();quickScrollControls.remove();quickScrollControls=null;quickScrollNativeButton=null;quickScrollAnchorPosition=null;quickScrollSavedPosition=null;quickScrollPositionLoadStarted=false;quickScrollObservedMain=null;quickScrollObservedNativeButton=null;quickScrollObservedLayoutMain=null;quickScrollObservedLayoutScroller=null;messageControlFixture.renderQuickScrollControls(true);});
    await page.waitForFunction(()=>window.chrome.storage.local.data[STORAGE.quickScrollPosition]&&document.querySelector('#shardx-quick-scroll-controls').getBoundingClientRect().left===window.chrome.storage.local.data[STORAGE.quickScrollPosition].left);
    const restoredBox=await page.locator('#shardx-quick-scroll-controls button[data-action="up"]').boundingBox();
    assert.ok(Math.abs(restoredBox.x-persistedPosition.left)<2&&Math.abs(restoredBox.y-persistedPosition.top)<2,'remount should restore the saved coordinates');
    assert.equal(/document\.addEventListener\(["']scroll/.test(source),false,'scroll events must not trigger control searches or layout reads');
    await page.screenshot({path:path.join(out,'message-controls.png')});
    console.log('Chrome SAMPLE message controls passed: quote extraction, native-button avoidance, drag and persisted-position restore, single-button default, double-click/long-press menu, 20-message jump, bounded layout reads, and no document scroll hot-path listener. Screenshot: '+path.join(out,'message-controls.png'));
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
