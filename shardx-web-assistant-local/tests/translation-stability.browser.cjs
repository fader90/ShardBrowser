const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');

const source=fs.readFileSync(path.join(__dirname,'../content.js'),'utf8');
function functionSource(name){const start=source.indexOf(`  function ${name}(`);assert.ok(start>=0,name);return source.slice(start,source.indexOf('\n  }',start)+4);}
function asyncFunctionSource(name){const start=source.indexOf(`  async function ${name}(`);assert.ok(start>=0,name);return source.slice(start,source.indexOf('\n  }',start)+4);}
assert.match(functionSource('scanMessages'),/restoreCachedTranslations\(messages, conversationKey, autoTranslationConversationGeneration\)/,'the main scan must restore cached results independently of settle readiness');
const html='<!doctype html><meta charset="utf-8"><title>SAMPLE translation stability</title><style>#main{height:360px;overflow:auto}.message-in{padding:12px}.shardx-translation{margin-top:8px;min-height:24px}</style><div id="main"><header><span data-testid="conversation-info-header-chat-title">Customer A</span></header><div id="message" class="message-in" data-testid="msg-container" data-id="false_customer-a_1"><div data-pre-plain-text="[08:00] Customer A:"><span data-testid="selectable-text">First customer message</span></div></div></div>';
const fixture=`let currentKey='chat:a';let autoTranslationConversationKey='';let autoTranslationConversationGeneration=0;let autoTranslationConversationChangedAt=0;let translationScrollRestoreSnapshot=null;let translationScrollRestoreFrame=0;const AUTO_TRANSLATION_SETTLE_MS=180;const AUTO_TRANSLATION_CONCURRENCY=4;const activeAutoTranslationCounts=new Map();let activeTranslationRequests=0;let maxActiveTranslationRequests=0;const runtimeState={invalidated:false};const remoteSync={ready:true};const translationUsesSyncConnection=()=>false;const scheduleScan=()=>{};const autoTranslationRetries=new WeakMap();const autoTranslatedNodes=new WeakMap();const autoTranslationQueue=[];const autoTranslationQueued=new WeakSet();const FALLBACKS={};const copy={translating:'正在翻译',serviceUnavailable:'服务不可用'};const translationConfig={incomingTarget:'zh-CN',outgoingTarget:'en',outgoingSource:'zh-CN',cacheEnabled:true};const cache=new Map();const requests=new Map();const currentConversation=()=>({key:currentKey});const messageText=node=>node.querySelector('[data-testid="selectable-text"]').textContent;const isOutgoingMessage=node=>node.classList.contains('message-out');const targetForMessage=node=>isOutgoingMessage(node)?'en':'zh-CN';const incomingSourceForText=()=> 'es';const findOutgoingOriginal=()=>'';const translationCacheKey=(source,target,text)=>target+'|'+text.trim();const readTranslationCache=(source,target,text)=>cache.get(translationCacheKey(source,target,text))||'';const writeTranslationCache=(source,target,text,value)=>cache.set(translationCacheKey(source,target,text),value);const messageTranslationKey=node=>translationCacheKey('',targetForMessage(node),messageText(node));const mountMessageTranslation=(node,bubble)=>{if(bubble.parentElement!==node)node.append(bubble)};const renderLocalOriginal=()=>{};const restoreAiMessageResult=()=>false;const fetchTranslation=(text)=>{if(!requests.has(text)){let resolve;const promise=new Promise(done=>{resolve=done});requests.set(text,{promise,resolve:value=>{activeTranslationRequests--;resolve(value)}});activeTranslationRequests++;maxActiveTranslationRequests=Math.max(maxActiveTranslationRequests,activeTranslationRequests)}return requests.get(text).promise};window.resolveTranslation=(text,value)=>requests.get(text).resolve(value);`;

(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  try{
    const page=await browser.newPage();
    await page.setContent(html);
    await page.addScriptTag({content:fixture+'\n'+functionSource('captureTranslationScrollSnapshot')+'\n'+functionSource('restoreTranslationScrollSnapshot')+'\n'+functionSource('scheduleTranslationScrollRestore')+'\n'+functionSource('updateAutoTranslationConversation')+'\n'+functionSource('restoreCachedTranslations')+'\n'+functionSource('restoreTranslationResult')+'\n'+functionSource('processAutoTranslationQueue')+'\n'+asyncFunctionSource('processAutoTranslationEntry')+'\n'+asyncFunctionSource('translateMessage')+'\nwindow.translationFixture={updateAutoTranslationConversation,restoreCachedTranslations,processAutoTranslationQueue,translateMessage,autoTranslationQueue,autoTranslationQueued,cache,requests,setCurrentKey:key=>{currentKey=key},getGeneration:()=>autoTranslationConversationGeneration,setChangedAt:value=>{autoTranslationConversationChangedAt=value},getActiveRequests:()=>activeTranslationRequests,getMaxActiveRequests:()=>maxActiveTranslationRequests};'});
    assert.equal(await page.evaluate(()=>translationFixture.updateAutoTranslationConversation('chat:a')),false,'first sight of a conversation should wait for its view to settle');
    await page.evaluate(()=>{
      const node=document.querySelector('#message');
      translationFixture.cache.set('zh-CN|First customer message','Cached during settling');
      translationFixture.restoreCachedTranslations([node],'chat:a',translationFixture.getGeneration());
    });
    assert.equal(await page.locator('#message .shardx-translation-output').textContent(),'Cached during settling','cached content should render while the conversation settles');
    assert.equal(await page.evaluate(()=>translationFixture.requests.size),0,'cached restoration must not start a translation request');
    await page.evaluate(()=>{document.querySelector('#message .shardx-translation')?.remove();translationFixture.cache.clear();});
    await page.evaluate(()=>translationFixture.setChangedAt(Date.now()-250));
    assert.equal(await page.evaluate(()=>translationFixture.updateAutoTranslationConversation('chat:a')),true,'translation can start after the settle window');

    await page.evaluate(()=>{
      const node=document.querySelector('#message');
      window.oldTranslation=translationFixture.translateMessage(node,'chat:a',translationFixture.getGeneration());
      window.firstBubble=node.querySelector('.shardx-translation');
      window.repeatTranslation=translationFixture.translateMessage(node,'chat:a',translationFixture.getGeneration());
    });
    assert.equal(await page.locator('#message .shardx-translation').count(),1,'repeated scans must keep a single pending translation bubble');
    assert.equal(await page.evaluate(()=>window.firstBubble===document.querySelector('#message .shardx-translation')),true,'pending bubble identity must remain stable');
    assert.equal(await page.evaluate(()=>translationFixture.requests.size),1,'same-message scans should share one translation request');

    await page.evaluate(()=>{
      const node=document.querySelector('#message');
      translationFixture.autoTranslationQueue.push({node,conversationKey:'chat:a'});
      translationFixture.autoTranslationQueued.add(node);
      translationFixture.setCurrentKey('chat:b');
      translationFixture.updateAutoTranslationConversation('chat:b');
      document.querySelector('[data-testid="conversation-info-header-chat-title"]').textContent='Customer B';
      node.querySelector('[data-testid="selectable-text"]').textContent='Second customer message';
      window.newTranslation=translationFixture.translateMessage(node,'chat:b',translationFixture.getGeneration());
      window.newBubble=node.querySelector('.shardx-translation');
    });
    assert.equal(await page.evaluate(()=>translationFixture.autoTranslationQueue.length),0,'switching customers should discard old queued work');
    assert.equal(await page.evaluate(()=>translationFixture.autoTranslationQueued.has(document.querySelector('#message'))),false,'discarded nodes should be eligible for the active conversation');
    await page.evaluate(()=>window.resolveTranslation('First customer message','Old customer result'));
    await page.waitForTimeout(0);
    assert.equal(await page.evaluate(()=>window.newBubble.querySelector('.shardx-translation-output').textContent),'正在翻译','old response must not update the active customer bubble');
    await page.evaluate(()=>window.resolveTranslation('Second customer message','New customer result'));
    await page.waitForFunction(()=>document.querySelector('#message .shardx-translation-output')?.textContent==='New customer result');
    assert.equal(await page.evaluate(()=>window.newTranslation),true,'active customer translation should complete successfully');

    await page.evaluate(()=>{
      const text='Cached customer message';
      document.querySelector('[data-testid="selectable-text"]').textContent=text;
      translationFixture.cache.set('zh-CN|'+text,'Cached translated content');
      window.cachedTranslation=translationFixture.translateMessage(document.querySelector('#message'),'chat:b',translationFixture.getGeneration());
    });
    assert.equal(await page.locator('#message .shardx-translation-output').textContent(),'Cached translated content','cached translation should render immediately on page restore');
    assert.equal(await page.evaluate(()=>window.cachedTranslation),true);

    await page.evaluate(()=>{
      const generation=translationFixture.getGeneration();
      for(let index=0;index<6;index++){
        const node=document.createElement('div');node.className='message-in';node.dataset.testid='msg-container';
        node.innerHTML='<div data-pre-plain-text="sample"><span data-testid="selectable-text">Concurrent message '+index+'</span></div>';
        document.querySelector('#main').append(node);
        translationFixture.autoTranslationQueued.add(node);
        translationFixture.autoTranslationQueue.push({node,conversationKey:'chat:b',conversationGeneration:generation});
      }
      translationFixture.processAutoTranslationQueue();
    });
    await page.waitForFunction(()=>translationFixture.getActiveRequests()===4);
    assert.equal(await page.evaluate(()=>translationFixture.autoTranslationQueue.length),2,'the queue should keep work bounded while four requests run');
    assert.equal(await page.evaluate(()=>translationFixture.getMaxActiveRequests()),4,'no more than four translations should run at once');
    for(let index=0;index<4;index++)await page.evaluate(i=>window.resolveTranslation('Concurrent message '+i,'Concurrent result '+i),index);
    await page.waitForFunction(()=>translationFixture.requests.has('Concurrent message 5'));
    for(let index=4;index<6;index++)await page.evaluate(i=>window.resolveTranslation('Concurrent message '+i,'Concurrent result '+i),index);
    await page.waitForFunction(()=>[...document.querySelectorAll('#main .shardx-translation-output')].filter(el=>el.textContent.startsWith('Concurrent result')).length===6);
    assert.equal(await page.evaluate(()=>translationFixture.getMaxActiveRequests()),4,'the bounded pool should never exceed its concurrency limit');
    console.log('Chrome SAMPLE translation stability passed: immediate cache restoration during settle, stale-queue cleanup, pending bubble reuse, stale response isolation, synchronous cache hits, and bounded parallel translation.');
  }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
