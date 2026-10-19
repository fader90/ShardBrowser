const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {JSDOM}=require('jsdom');

const source=fs.readFileSync(path.join(__dirname,'../content.js'),'utf8');
const start=source.indexOf('  function waitForComposerText(');
const end=source.indexOf('\n  }\n\n  function findSendButton',start);
assert.ok(start>=0 && end>start,'waitForComposerText function');

test('输入框译文写入后由 DOM 变化立即确认',async()=>{
  const dom=new JSDOM('<main><div contenteditable="true">原文</div></main>');
  const composer=dom.window.document.querySelector('[contenteditable="true"]');
  const context=vm.createContext({
    MutationObserver:dom.window.MutationObserver,
    setTimeout,clearTimeout,
    composerText:node=>node.textContent,
    findComposer:()=>composer,
  });
  vm.runInContext(source.slice(start,end+4),context);
  const startedAt=performance.now();
  const waiting=context.waitForComposerText(composer,'译文',1000);
  setTimeout(()=>{composer.textContent='译文';},15);
  assert.equal(await waiting,true);
  assert.ok(performance.now()-startedAt<250,'resolves on mutation, without polling delay');
  dom.window.close();
});

test('输入框未保留译文时按超时拒绝发送',async()=>{
  const dom=new JSDOM('<main><div contenteditable="true">原文</div></main>');
  const composer=dom.window.document.querySelector('[contenteditable="true"]');
  const context=vm.createContext({
    MutationObserver:dom.window.MutationObserver,
    setTimeout,clearTimeout,
    composerText:node=>node.textContent,
    findComposer:()=>composer,
  });
  vm.runInContext(source.slice(start,end+4),context);
  assert.equal(await context.waitForComposerText(composer,'译文',20),false);
  dom.window.close();
});
