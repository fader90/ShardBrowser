const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const base = path.join(__dirname, '..');
const read = name => fs.readFileSync(path.join(base, name), 'utf8');
const content = read('content.js');
function fn(name) {
  const start = content.indexOf(`  function ${name}(`);
  assert.ok(start >= 0);
  return content.slice(start, content.indexOf('\n  }', start) + 4);
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
function boot() {
  const dom = new JSDOM('<!doctype html><body><div id="host"></div></body>', { url:'https://web.whatsapp.com/', runScripts:'outside-only', pretendToBeVisual:true });
  const w = dom.window;
  const values = {}, requests = [];
  w.chrome = { runtime:{}, storage:{local:{
    get(keys, cb) { const result = typeof keys === 'string' ? { [keys]:values[keys] } : {...keys,...values}; if(cb)cb(result); return Promise.resolve(result); },
    set(data, cb) { Object.assign(values, data); cb?.(); return Promise.resolve(); },
  }}};
  w.ResizeObserver = class { observe() {} disconnect() {} };
  w.URL.createObjectURL = () => 'blob:sample-audio';
  w.URL.revokeObjectURL = () => {};
  w.HTMLMediaElement.prototype.pause = () => {};
  w.HTMLMediaElement.prototype.load = () => {};
  w.eval(read('floating-tools.js'));
  w.eval(read('voice-manager.js'));
  w.request = async message => {
    requests.push(message);
    if(message.type === 'shardx-tts-config')return {ok:true, config:{provider:'gemini',requestMode:'local',voice:'Kore',model:'gemini-3.8-flash-tts'}};
    if(message.type === 'shardx-tts-generate')return {ok:true, mime:'audio/mpeg',base64:'SUQzBAAAAAAA',voice:'Kore'};
    return {ok:true};
  };
  return {dom, w, values, requests};
}
function pointer(w, node, name, x, y) {
  const event = new w.Event(name, {bubbles:true,cancelable:true});
  Object.assign(event, {isPrimary:true,button:0,pointerId:1,clientX:x,clientY:y});
  node.dispatchEvent(event);
}

test('默认四个按钮尺寸及竖向坐标一致，清单提前加载共用模块', () => {
  const {dom,w} = boot();
  try {
    const api = w.ShardXFloatingTools;
    assert.equal(api.SIZE,46);
    const points = ['translation','export','customer','voice'].map(name=>api.defaultPosition(name));
    assert.deepEqual(points.map(p=>p.top),[76,140,204,268]);
    assert.equal(new Set(points.map(p=>p.left)).size,1);
    const css=read('chat-export-floating.css');
    assert.match(css, /right: 18px;\s+top: 140px;\s+width: 46px;\s+height: 46px;/);
    assert.doesNotMatch(css, /width: 36px; height: 36px/);
    const scripts=JSON.parse(read('manifest.json')).content_scripts.find(s=>s.js.includes('content.js')).js;
    assert.ok(scripts.indexOf('floating-tools.js')<scripts.indexOf('content.js'));
  } finally {dom.window.close();}
});

test('拖动保存位置、恢复位置、拖动后抑制点击、缩窗时限制在视口', async () => {
  const {dom,w,values} = boot();
  try {
    const el=w.document.createElement('div'), handle=w.document.createElement('button');
    el.append(handle);w.document.body.append(el);
    el.getBoundingClientRect=()=>({left:parseFloat(el.style.left)||10,top:parseFloat(el.style.top)||10,width:46,height:46});
    const drag=w.ShardXFloatingTools.installDrag({element:el,handle,key:'sample-position'});
    await drag.ready;
    pointer(w,handle,'pointerdown',20,20);pointer(w,handle,'pointermove',120,160);pointer(w,handle,'pointerup',120,160);
    assert.equal(values['sample-position'].left,110);assert.equal(values['sample-position'].top,150);
    assert.equal(drag.suppressClick,true);
    drag.destroy();el.style.left='0px';el.style.top='0px';
    const restored=w.ShardXFloatingTools.installDrag({element:el,handle,key:'sample-position'});
    await restored.ready;assert.equal(el.style.left,'110px');assert.equal(el.style.top,'150px');
    w.innerWidth=120;w.innerHeight=120;w.dispatchEvent(new w.Event('resize'));
    assert.equal(el.style.left,'66px');assert.equal(el.style.top,'66px');restored.destroy();
  } finally {dom.window.close();}
});

test('设置面板标题栏可拖动及键盘移动，关闭按钮不会启动拖动', async () => {
  const {dom,w,values} = boot();
  try {
    const panel=w.document.createElement('section'),header=w.document.createElement('div'),close=w.document.createElement('button');
    header.append(close);panel.append(header);w.document.body.append(panel);
    panel.getBoundingClientRect=()=>({left:parseFloat(panel.style.left)||80,top:parseFloat(panel.style.top)||76,width:320,height:400});
    const drag=w.ShardXFloatingTools.installDrag({element:panel,handle:header,key:'panel'});await drag.ready;
    pointer(w,close,'pointerdown',10,10);pointer(w,header,'pointermove',90,90);pointer(w,header,'pointerup',90,90);
    assert.equal(values.panel,undefined);
    pointer(w,header,'pointerdown',90,90);pointer(w,header,'pointermove',130,110);pointer(w,header,'pointerup',130,110);
    assert.equal(values.panel.left,120);assert.equal(values.panel.top,96);
    header.dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
    assert.equal(values.panel.left,128);drag.destroy();
  } finally {dom.window.close();}
});

test('语音快捷窗输入生成、试听下载和设置页共用同一份工作区', async () => {
  const {dom,w,requests} = boot();
  try {
    w.eval(`
      var shadow=document.getElementById('host').attachShadow({mode:'open'});
      var panel=document.createElement('section');panel.className='hidden';
      panel.innerHTML='<button data-tab="voice"></button><div data-content="voice"></div>';
      shadow.append(panel);
      var trigger=document.createElement('button');shadow.append(trigger);
      var voiceManager=ShardXVoiceManager.create({request,bridge:async()=>({})});
      var voiceWorkspace=document.createElement('div');
      var customerQuickController={close(){}};
      var panelDrag={keepInViewport(){}};
      var voiceQuickController=null;
      ${fn('mountVoiceWorkspace')}
      ${fn('createVoiceQuickTools')}
      function setTab(){ voiceQuickController.close();mountVoiceWorkspace(panel.querySelector('[data-content="voice"]')); }
      voiceQuickController=createVoiceQuickTools();
    `);
    const root=w.shadow.querySelector('.voice-quick'),toggle=root.querySelector('button');
    toggle.click();await settle();await settle();
    const text=root.querySelector('[data-voice-text]');assert.ok(text);
    text.value='Hola SAMPLE';text.dispatchEvent(new w.Event('input',{bubbles:true}));
    const generate=root.querySelector('[data-voice-action="generate"]');assert.equal(generate.disabled,false);
    generate.click();await settle();await settle();
    assert.equal(requests.filter(r=>r.type==='shardx-tts-generate').length,1);
    assert.equal(requests.find(r=>r.type==='shardx-tts-generate').text,'Hola SAMPLE');
    assert.equal(root.querySelector('[data-voice-preview]').hidden,false);
    assert.match(root.querySelector('[data-voice-download]').download,/\.mp3$/);
    assert.equal(root.querySelector('audio').getAttribute('src'),'blob:sample-audio');
    root.querySelector('[data-voice-quick-settings]').click();
    assert.strictEqual(w.panel.querySelector('[data-voice-text]'),text);
    assert.equal(text.value,'Hola SAMPLE');
    assert.ok(!w.voiceWorkspace.classList.contains('voice-quick-workspace'));
    toggle.click();assert.strictEqual(root.querySelector('[data-voice-text]'),text);
    assert.equal(root.querySelector('[data-voice-preview]').hidden,false);
    assert.equal(requests.filter(r=>r.type==='shardx-tts-generate').length,1);
    w.dispatchEvent(new w.Event('pagehide'));w.voiceManager.dispose();
  } finally {dom.window.close();}
});

test('完整脚本启动、语音入口及客户快捷标签回车/选色/切换保护', async () => {
  const {dom,w,values} = boot();
  try {
    const version=JSON.parse(read('manifest.json')).version;
    w.document.body.innerHTML='<div id="main"><header><span data-testid="conversation-info-header-chat-title">SAMPLE</span></header><footer></footer></div><div id="pane-side" data-testid="chat-list"></div>';
    w.document.querySelector('[data-testid="conversation-info-header-chat-title"]').getBoundingClientRect=()=>({width:100,height:20});
    w.chrome.runtime.id='sample-extension';
    w.chrome.runtime.getURL=p=>p;
    w.chrome.runtime.sendMessage=(message,callback)=> {
      const response=message.type==='shardx-health'?{ok:true,version,scriptVersion:version}:
        message.type==='shardx-sync-status'?{ok:true,enabled:false}:
        {ok:true,config:{requestMode:'local',provider:'gemini',voice:'Kore',model:'gemini-3.8-flash-tts'}};
      if(callback)callback(response);return Promise.resolve(response);
    };
    w.chrome.storage.onChanged={addListener(){},removeListener(){}};
    w.eval(read('chat-export.js'));
    w.eval(read('chat-export-floating.js'));
    w.eval(content);
    await settle();await settle();
    const shadow=w.document.getElementById('shardx-web-assistant').shadowRoot;
    assert.equal(JSON.parse(read('manifest.json')).name,'niuniu');
    assert.equal(shadow.querySelector('.eyebrow').textContent,'niuniu');
    const visibleCopy=shadow.querySelector('.panel').cloneNode(true);
    visibleCopy.querySelectorAll('style,script').forEach(node=>node.remove());
    assert.doesNotMatch(visibleCopy.textContent,/shardx/i,'界面文案移除旧品牌');
    assert.ok(shadow.querySelector('.voice-quick-toggle, .voice-quick button'));
    assert.ok(w.document.getElementById('shardx-chat-exporter-float'));
    shadow.querySelector('.voice-quick button').click();await settle();await settle();
    assert.ok(shadow.querySelector('.voice-quick [data-voice-text]'));
    shadow.querySelector('[data-voice-quick-settings]').click();
    assert.equal(shadow.querySelector('.panel').classList.contains('hidden'),false);
    assert.equal(shadow.querySelector('.panel .header').tabIndex,0);
    assert.ok(shadow.querySelector('.panel [data-voice-text]'));
    shadow.querySelector('.panel .close').click();
    shadow.querySelector('.customer-quick-toggle').click();
    const quick=shadow.querySelector('.customer-quick-popover');
    assert.equal(quick.querySelector('[data-quick-query]'),null,'移除标签搜索框');
    assert.equal(quick.querySelector('[data-quick-name]').closest('details'),null,'创建入口默认直接显示');
    assert.equal(shadow.activeElement,quick.querySelector('[data-quick-name]'),'打开时聚焦标签名称');
    const typeName=value=>{
      const input=quick.querySelector('[data-quick-name]');
      input.value=value;input.dispatchEvent(new w.Event('input',{bubbles:true}));return input;
    };
    const enter=(input,options={})=>input.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,...options}));
    const catalog=()=>values['shardx.webAssistant.tagCatalog'];
    const count=catalog().length;
    let name=typeName('  SAMPLE 回车标签  ');
    quick.querySelector('[data-quick-swatch="#eb2f96"]').click();
    enter(name,{isComposing:true});enter(name,{keyCode:229});enter(name,{repeat:true});
    assert.equal(catalog().length,count,'IME 选词及长按回车不创建');
    enter(name);
    const created=catalog().find(tag=>tag.name==='SAMPLE 回车标签');
    assert.equal(created?.color,'#eb2f96','回车使用所选颜色创建');
    assert.equal(quick.querySelector('[data-quick-name]').value,'','成功后清空名称');
    assert.equal(shadow.activeElement,quick.querySelector('[data-quick-name]'),'连续创建保持输入焦点');
    const profile=values['shardx.webAssistant.contactProfiles']['chat:sample'];
    assert.ok(profile.tagIds.includes(created.id),'创建后立即绑定当前客户');
    enter(typeName('sample 回车标签'));
    assert.equal(catalog().length,count+1,'同名标签复用');
    enter(typeName('   '));
    assert.equal(catalog().length,count+1,'空白不创建');
    const custom=quick.querySelector('[data-quick-color]');custom.value='#123456';custom.dispatchEvent(new w.Event('input',{bubbles:true}));
    typeName('SAMPLE 点击标签');quick.querySelector('[data-quick-create]').click();
    assert.equal(catalog().find(tag=>tag.name==='SAMPLE 点击标签')?.color,'#123456','点击创建支持自定义色');
    // A stale popover must not bind the entered tag to the newly opened customer.
    const before=catalog().length;
    name=typeName('SAMPLE 旧客户草稿');
    w.document.querySelector('[data-testid="conversation-info-header-chat-title"]').textContent='OTHER';
    enter(name);
    assert.equal(catalog().length,before,'切换客户后旧表单不创建标签');
    assert.match(quick.querySelector('[role="status"]').textContent,/客户或账号已切换/);
    shadow.querySelector('.customer-quick-toggle').click();
    shadow.querySelector('.customer-quick-toggle').click();
    assert.doesNotMatch(quick.querySelector('.tag-cloud').textContent,/SAMPLE 回车标签|SAMPLE 点击标签/,'客户2不显示客户1的可选标签');
    enter(typeName('SAMPLE 回车标签'));
    const sameNames=catalog().filter(tag=>tag.name==='SAMPLE 回车标签');
    assert.equal(sameNames.length,2,'同名标签分别属于两个客户');
    assert.notEqual(sameNames[0].id,sameNames[1].id);
    assert.notEqual(sameNames[0].customerKey,sameNames[1].customerKey);
    const bTag=sameNames.find(tag=>tag.customerKey==='chat:other');
    quick.querySelector(`[data-quick-delete-tag="${bTag.id}"]`).click();
    assert.ok(catalog().some(tag=>tag.id===created.id),'删除客户2标签不会删除客户1的同名标签');
    w.dispatchEvent(new w.Event('pagehide'));
    w.ShardXChatExporter.floatingController.destroy();
  } finally {w.ShardXChatExporter?.floatingController?.destroy();dom.window.close();}
});
