const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {JSDOM}=require('jsdom');
const source=fs.readFileSync(process.env.HISTORY_DOCK_SOURCE || path.join(__dirname,'../content.js'),'utf8');
function production(name){
  const start=source.indexOf(`  function ${name}(`);
  assert.ok(start>=0,name);
  return source.slice(start,source.indexOf('\n  }',start)+4);
}
function fixture(){
  const dom=new JSDOM('<div id="main"><header></header><div id="scroller"><div data-testid="msg-container">原生消息</div></div><footer></footer></div>',{pretendToBeVisual:true});
  const rect={left:320,right:1000,top:80,bottom:720,width:680,height:640};
  dom.window.document.querySelector('#scroller').getBoundingClientRect=()=>rect;
  dom.window.document.querySelector('footer').getBoundingClientRect=()=>({...rect,top:720,bottom:800});
  dom.window.document.querySelector('header').getBoundingClientRect=()=>({...rect,top:0,bottom:80});
  const c=vm.createContext({document:dom.window.document,window:dom.window,
    archivedHistory:{matched:true,accountId:'10002@c.us',chatId:'525512345678@c.us',messages:[{id:'old',direction:'outgoing',text:'历史回复 <script>不会执行</script>',time:'12:00'}],hasMore:false,
      sources:[{accountId:'10002@c.us',chatId:'525512345678@c.us',messageCount:20},{accountId:'10001@c.us',chatId:'525512345678@c.us',messageCount:1}]},
    archivedHistoryBusy:false,archivedHistoryError:'',archivedIdentityKey:'phone:525512345678',archivedHistoryRequestKey:'phone:525512345678',
    archivedConversationKey:'wa:525512345678@c.us',archivedAccountKey:'10001@c.us',remoteSync:{enabled:true,ready:true,accountId:'10001@c.us'},
    key:'wa:525512345678@c.us',loads:[],currentConversation(){return {key:c.key};},
    conversationMessageScroller(){return dom.window.document.getElementById('scroller');},
    loadArchivedHistoryPage(older){c.loads.push({older,account:c.archivedHistory.accountId});},
  });
  const functions=['archivedMessageNode','paintArchivedHistory','renderArchivedHistory'];
  if(source.includes('  function positionArchivedHistoryDock('))functions.push('positionArchivedHistoryDock');
  vm.runInContext(functions.map(production).join('\n'),c);
  return {c,dom};
}

test('history restores after native scroller rebuild without repainting unchanged messages or altering native messages',()=>{
  const {c,dom}=fixture();
  c.renderArchivedHistory();
  const doc=dom.window.document,section=doc.querySelector('.shardx-archived-history');
  const bubble=section.querySelector('.shardx-archived-message');
  assert.equal(bubble.dataset.direction,'outgoing');
  assert.match(bubble.textContent,/<script>不会执行<\/script>/);
  assert.equal(section.querySelector('script'),null);
  c.renderArchivedHistory();
  assert.equal(section.querySelector('.shardx-archived-message'),bubble,'unchanged scans keep existing DOM');
  section.closest('#shardx-archived-history-dock')?.remove();section.remove();c.renderArchivedHistory();
  assert.equal(doc.querySelectorAll('.shardx-archived-history').length,1);
  assert.equal(doc.querySelectorAll('[data-testid="msg-container"]').length,1);
  assert.equal(doc.querySelector('[data-testid="msg-container"]').textContent,'原生消息');
  c.key='wa:525599999999@c.us';c.renderArchivedHistory();
  assert.equal(doc.querySelector('.shardx-archived-history'),null,'customer switch removes prior history');
  dom.window.close();
});

test('source switch reads selected account and invalidated buttons do not cross customers',()=>{
  const {c,dom}=fixture();
  c.renderArchivedHistory();
  const button=dom.window.document.querySelector('.shardx-archived-history-sources button:not(:disabled)');
  assert.ok(button);
  button.click();
  assert.equal(c.loads.length,1);
  assert.equal(c.loads[0].account,'10001@c.us');
  assert.equal(c.archivedHistoryRequestKey,'');
  c.key='wa:525599999999@c.us';button.click();
  assert.equal(c.loads.length,1);
  dom.window.close();
});

test('history is docked above composer, collapsed by default and independent of native message scrolling',()=>{
  const {c,dom}=fixture(),doc=dom.window.document;
  const scroller=doc.getElementById('scroller');scroller.scrollTop=450;
  c.renderArchivedHistory();
  const dock=doc.getElementById('shardx-archived-history-dock');
  assert.ok(dock,'history must have a persistent dock outside the native message scroller');
  assert.equal(scroller.contains(dock),false);
  assert.equal(dock.style.bottom,'54px');
  const button=dock.querySelector('.shardx-archived-history-toggle');
  const body=doc.getElementById('shardx-archived-history-body');
  assert.equal(button.getAttribute('aria-expanded'),'false');assert.equal(body.hidden,true);
  button.click();assert.equal(body.hidden,false);assert.equal(button.getAttribute('aria-expanded'),'true');
  assert.equal(scroller.scrollTop,450);
  body.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  assert.equal(body.hidden,true);assert.equal(doc.activeElement,button);assert.equal(scroller.scrollTop,450);
  c.key='wa:525599999999@c.us';c.renderArchivedHistory();assert.equal(dock.isConnected,false);
  dom.window.close();
});

test('loading and errors stay available at the dock without forcing open a message panel',()=>{
  const {c,dom}=fixture(),doc=dom.window.document;
  c.archivedHistory=null;c.archivedHistoryBusy=true;c.renderArchivedHistory();
  const toggle=doc.querySelector('.shardx-archived-history-toggle');assert.ok(toggle);
  assert.match(toggle.textContent,/读取中/);assert.equal(toggle.getAttribute('aria-expanded'),'false');
  c.archivedHistoryBusy=false;c.archivedHistoryError='HTTP 404，服务端缺少接口';c.renderArchivedHistory();
  assert.match(toggle.textContent,/读取失败/);toggle.click();
  assert.match(doc.querySelector('.shardx-archived-history-status').textContent,/HTTP 404/);
  dom.window.close();
});
