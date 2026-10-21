const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const source=fs.readFileSync(path.join(__dirname,'../content.js'),'utf8');
const start=source.indexOf('  function setComposerTranslationLayout(');
const end=source.indexOf('\n  }',start)+4;
assert.ok(start>=0 && end>start);

test('输入区首次显示时滚到底部一次，后续扫描和输入不强制跳转',()=>{
  let scrolls=0,frames=[];
  const classes=new Set();
  const composer={parentElement:{classList:{toggle:(name,on)=>on?classes.add(name):classes.delete(name)}}};
  const state={layoutVisible:false,panel:{hidden:true}};
  const context=vm.createContext({
    window:{requestAnimationFrame:callback=>frames.push(callback),setTimeout},
    keepConversationBottomVisible:()=>scrolls++,
  });
  vm.runInContext(source.slice(start,end),context);
  context.setComposerTranslationLayout(composer,state,true);
  assert.equal(state.panel.hidden,false);assert.equal(classes.has('shardx-composer-shell-active'),true);
  assert.equal(frames.length,1);
  frames.shift()();assert.equal(scrolls,1);
  context.setComposerTranslationLayout(composer,state,true);
  context.setComposerTranslationLayout(composer,state,true);
  assert.equal(frames.length,0);
  assert.equal(scrolls,1);
  context.setComposerTranslationLayout(composer,state,false);
  assert.equal(state.panel.hidden,true);assert.equal(classes.has('shardx-composer-shell-active'),false);
  context.setComposerTranslationLayout(composer,state,true);
  assert.equal(frames.length,1,'关闭后重新开始输入视为新一轮，先定位最新消息');
});
