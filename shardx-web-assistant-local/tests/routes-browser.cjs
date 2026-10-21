// Exercise production worker and content scripts with SAMPLE services and no customer data.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const version=JSON.parse(fs.readFileSync(path.join(root,'manifest.json'))).version;
const scripts=['sync-client.js','sync-background.js','background.js','connection-status.js','floating-tools.js','chat-export.js','chat-export-floating.js','voice-manager.js','content.js'];
const out=process.env.ROUTES_BROWSER_ARTIFACTS || '/tmp/niuniu-routes-browser';
const html=`<!doctype html><meta charset="utf-8"><title>SAMPLE 三套连接验收</title><style>body{background:#eff4f1;font:14px sans-serif}#main{margin:30px;background:white;padding:24px}header{height:90px}footer{margin-top:120px;min-height:100px}[contenteditable]{min-height:40px;border:1px solid #777;padding:10px}</style><div id="main"><header><span data-testid="conversation-info-header-chat-title">SAMPLE 客户</span></header><p>SAMPLE 三套独立连接，无真实客户数据。</p><footer><div><div contenteditable="true" role="textbox" data-testid="conversation-compose-box-input"></div></div><button data-testid="compose-btn-send">发送</button></footer></div><div id="pane-side" data-testid="chat-list"></div>
<script>
window.fixtureCalls=[];window.previewDefault='auto';let handler;
window.fixtureValues=JSON.parse(localStorage.getItem('fixture-storage') || JSON.stringify({
'aiConfig':{requestMode:'docker',dockerDefaultsVersion:2,aiDockerUrl:'http://10.0.0.10:8999',aiDockerToken:'SAMPLE-local-credential-123456789'},
'shardx.sync.connection.v1':{enabled:true,url:'https://remote.example',token:'SAMPLE-remote-credential-123456789'},
'shardx.webAssistant.translationServiceConfig.v1':{requestMode:'docker',dockerUrl:'http://10.0.0.10:8999',dockerToken:'SAMPLE-local-credential-123456789'},
'shardx.webAssistant.aiCacheReset.v1':{completed:true}}));
window.dockerConfig=JSON.parse(localStorage.getItem('fixture-docker-config') || JSON.stringify({
translation:{schemaVersion:3,inputTranslationMode:'auto',inputPrimaryLanguage:'zh-CN',inputSecondaryLanguage:'es',inputTertiaryLanguage:'same-as-first',inputQuaternaryLanguage:'zh-CN',outgoingSource:'zh-CN',outgoingTarget:'es',incomingSource:'auto',incomingTarget:'zh-CN',autoIncoming:true,translateOnSend:true,cacheEnabled:true,cacheTtlDays:15,floatingShowTime:true,floatingTimeZone:'America/Mexico_City',floatingFontSize:20},
translationService:{provider:'zhipu',fallbackOrder:['groq','google','gemini'],zhipuModel:'GLM-Docker'},
ai:{rolePrompt:'SERVER role',replyPrompt:'SERVER reply',targetLanguage:'zh-CN',outgoingTargetLanguage:'zh-CN',showMessageButtons:true,voiceEnabled:true,autoTranslateIncoming:false,autoTranslateOutgoing:false,contextMessageCount:'all',cacheEnabled:true,remoteCacheEnabled:true,inputSelector:'#main footer [contenteditable="true"]'},
backup:{enabled:true,autoBackup:true,includeText:true},session:{floatingEnabled:true},modelConfig:{version:'model-v1',effectiveAi:{model:'server-model-one',voiceModel:'server-voice-one',fallbackModel:'server-fallback-one',fallbackVoiceModel:'server-fallback-voice-one',cacheTtlDays:7},cachePolicy:{CACHE_DEFAULT_TTL_DAYS:7,CACHE_MAX_ENTRIES_PER_NAMESPACE:7000}}}));
localStorage.setItem('niuniu.personal.settings.v3',JSON.stringify({ai:{rolePrompt:'SAMPLE stale role',targetLanguage:'en',contextMessageCount:0,cacheEnabled:false,showMessageButtons:false},translation:{outgoingTarget:'en',autoIncoming:false,cacheEnabled:false,floatingFontSize:27,floatingTimeZone:'America/Cancun'}}));
localStorage.setItem('shardx.webAssistant.contactProfiles',JSON.stringify({'wa:sample-contact@c.us':{name:'SAMPLE local contact',note:'SAMPLE local profile',tagIds:[],displayConfig:{showTags:true}}}));
window.fetch=async(url,options)=>{window.fixtureCalls.push({url,body:options?.body});return {ok:true,status:200,json:async()=>url.endsWith('/v1/config')?{ok:true,version:'fixture-v1',config:window.dockerConfig,modelConfig:window.dockerConfig.modelConfig,configured:{zhipu:true}}:url.endsWith('/v1/connections/report')?{ok:true,received:true}:url.endsWith('/v1/translate')?{ok:true,text:JSON.parse(options.body).target==='es'?'Hola':'你好'}:{ok:true}};};
const storage={get(keys,cb){const values=window.fixtureValues;const result=typeof keys==='string'?{[keys]:values[keys]}:Array.isArray(keys)?Object.fromEntries(keys.map(key=>[key,values[key]])):{...keys,...values};cb?.(result);return Promise.resolve(result);},set(change,cb){Object.assign(window.fixtureValues,change);localStorage.setItem('fixture-storage',JSON.stringify(window.fixtureValues));cb?.();return Promise.resolve();}};
window.chrome={runtime:{id:'fixture-test',getManifest:()=>({version:'${version}',host_permissions:['http://10.0.0.10/*']}),getURL:path=>path,onMessage:{addListener(fn){handler=fn;}},sendMessage(message,cb){return new Promise((resolve,reject)=>{try{handler(message,{url:'https://web.whatsapp.com/'},result=>{cb?.(result);resolve(result);});}catch(error){reject(error);}});}},storage:{local:storage,sync:storage,onChanged:{addListener(){},removeListener(){}}}};
</script>${scripts.map(script=>'<script src="/'+script+'"></script>').join('')}`;
(async()=>{
 fs.mkdirSync(out,{recursive:true});
 const server=http.createServer((req,res)=>{
  if(req.url==='/'){res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html);return;}
  const name=req.url.slice(1);if(!scripts.includes(name)){res.writeHead(404);res.end();return;}
  let source=fs.readFileSync(path.join(root,name),'utf8');
  if(name==='content.js')source=source.replace(/\}\)\(\);\s*$/,`remoteSync.accountId='10001@c.us';window.fixtureContent={inputTranslationSettings,refreshConnectionLights,personalSettings,applyRemoteSnapshot,remoteSync,getAi:()=>aiConfig,getTranslation:()=>translationConfig,getTranslationService:()=>translationServiceConfig};\n})();`);
  res.setHeader('Content-Type','text/javascript; charset=utf-8');res.end(source);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let browser;
 try{
  browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const page=await browser.newPage({viewport:{width:1300,height:1000}});const errors=[];page.on('pageerror',error=>errors.push('pageerror: '+error.message));page.on('console',message=>{if(message.type()==='error'&&!/404/.test(message.text()))errors.push('console: '+message.text());});
  await page.goto('http://127.0.0.1:'+server.address().port);
  const host=page.locator('#shardx-web-assistant');await host.locator('.trigger').click();
  await page.evaluate(()=>window.fixtureContent.refreshConnectionLights());
  await page.waitForFunction(()=>document.querySelector('#shardx-web-assistant').shadowRoot.querySelectorAll('.connection-lamp[data-state="ok"]').length===3);
  await page.waitForFunction(()=>window.fixtureContent.getAi().model==='server-model-one' && window.fixtureContent.getAi().fallbackModel==='server-fallback-one' && window.fixtureContent.getAi().cacheTtlDays===7);
  assert.match(await host.locator('.connection-lights').innerText(),/普通翻译 · 本地 · 连接可用/);
  assert.match(await host.locator('.connection-lights').innerText(),/资料 \/ 聊天 · 远程 · 连接可用/);
  assert.equal(await host.locator('.connection-report-status').isVisible(),false);
  await host.locator('[data-tab="translation"]').click();
  const serviceSection=host.locator('[data-settings-section="translation-service"]');
  assert.equal(await serviceSection.locator('select[aria-label="翻译服务"]').inputValue(),'zhipu');
  assert.equal(await serviceSection.locator('[aria-label="第 1 兜底翻译服务"]').inputValue(),'groq');
  assert.equal(await serviceSection.locator('[aria-label="第 2 兜底翻译服务"]').inputValue(),'google');
  assert.equal(await serviceSection.locator('[aria-label="第 1 兜底翻译服务"]').isDisabled(),true);
  await host.locator('[data-settings-section="translation-languages"]').evaluate(el=>el.open=true);
  assert.equal(await host.locator('[data-language-setting="outgoingTarget"]').isDisabled(),true);
  assert.equal(await host.locator('[data-translation-config="cacheEnabled"]').isDisabled(),true);
  assert.equal(await host.locator('[data-translation-config="floatingTimeZone"]').isDisabled(),false);
  await host.locator('[data-settings-section="translation-input"]').evaluate(el=>el.open=true);
  const mode=host.locator('[data-input-translation-field="inputTranslationMode"]');assert.equal(await mode.isEnabled(),true);
  assert.equal(await mode.inputValue(),'auto');
  await mode.selectOption('manual');
  const composer=page.locator('[contenteditable="true"]');await composer.fill('你好');
  await page.waitForSelector('.shardx-composer-translation-panel');
  assert.ok(await page.locator('.shardx-composer-tools').isVisible());
  const before=await page.evaluate(()=>window.fixtureCalls.filter(value=>value.url.endsWith('/v1/translate')).length);
  await page.waitForTimeout(850);
  assert.equal(await page.evaluate(()=>window.fixtureCalls.filter(value=>value.url.endsWith('/v1/translate')).length),before,'manual mode must not translate on typing');
  await page.locator('.shardx-composer-translate').first().click();
  await page.waitForFunction(()=>window.fixtureCalls.filter(value=>value.url.endsWith('/v1/translate')).length===1);
  assert.equal(await page.evaluate(()=>window.fixtureCalls.filter(value=>value.url.includes('/v1/ai/')).length),0,'preview uses ordinary translation');
  await host.locator('.panel').screenshot({path:path.join(out,'plugin-connections-and-input.png')});
  await mode.selectOption('off');
  assert.equal(await page.locator('.shardx-composer-translation-panel').count(),0);
  await page.reload();await page.waitForTimeout(300);
  if(!await host.locator('.trigger').isVisible())throw Error('插件入口刷新后未显示；页面错误：'+errors.join('；')+'；状态：'+await host.locator('.panel').innerText().catch(()=>''));
  await host.locator('.trigger').click();await host.locator('[data-tab="translation"]').click();await host.locator('[data-settings-section="translation-input"]').evaluate(el=>el.open=true);
  assert.equal(await mode.inputValue(),'off');
  await page.evaluate(()=>window.fixtureContent.refreshConnectionLights());
  assert.equal(await mode.inputValue(),'off','Docker defaults must not overwrite personal choice');
  await host.locator('[data-input-translation-reset]').click();assert.equal(await mode.inputValue(),'auto');
  await host.locator('[data-tab="ai"]').click();assert.equal(await host.locator('[data-ai-field="inputTranslationMode"]').count(),0);
  for(const section of ['ai-languages','ai-messages','ai-prompts','ai-cache'])await host.locator('[data-settings-section="'+section+'"]').evaluate(el=>el.open=true);
  for(const field of ['sourceLanguage','targetLanguage','outgoingTargetLanguage','showMessageButtons','voiceEnabled','autoTranslateIncoming','autoTranslateOutgoing','rolePrompt','replyPrompt','contextMessageCount','cacheEnabled','remoteCacheEnabled'])assert.equal(await host.locator('[data-ai-field="'+field+'"]').isDisabled(),true,field);
  assert.equal(await page.evaluate(()=>window.fixtureContent.personalSettings().ai.rolePrompt),'SAMPLE stale role');
  assert.equal(await page.evaluate(()=>window.fixtureContent.getAi().rolePrompt),'SERVER role','stale saved personal AI settings must not override Docker hot config');
  for(const field of ['inputSelector','outgoingSelector','voiceSelector'])assert.equal(await host.locator('[data-ai-field="'+field+'"]').isEnabled(),false,field);
  await host.locator('[data-tab="translation"]').click();
  for(const section of ['translation-languages','translation-floating-time'])await host.locator('[data-settings-section="'+section+'"]').evaluate(el=>el.open=true);
  assert.equal(await host.locator('[data-language-setting="outgoingTarget"]').inputValue(),'es');
  await host.locator('[data-translation-config="floatingFontSize"]').fill('27');await host.locator('[data-translation-config="floatingFontSize"]').press('Tab');
  await host.locator('[data-translation-config="floatingTimeZone"]').selectOption('America/Cancun');
  await page.evaluate(()=>{
    const f=window.fixtureContent;f.remoteSync.enabled=true;f.remoteSync.ready=true;
    f.remoteSync.url='http://10.0.0.10:8999';
    const config={translation:{schemaVersion:3,outgoingTarget:'pt',autoIncoming:false,cacheEnabled:false,floatingFontSize:12,floatingTimeZone:'America/Mexico_City'},translationService:{provider:'groq',fallbackOrder:['zhipu','gemini'],groqModel:'GLM-Docker-hot'},ai:{targetLanguage:'fr',showMessageButtons:false,voiceEnabled:false,autoTranslateIncoming:true,rolePrompt:'SERVER role hot',replyPrompt:'SERVER reply hot',contextMessageCount:10,remoteCacheEnabled:false,inputSelector:'#main footer [contenteditable="true"]'},backup:{enabled:true,autoBackup:true,includeText:true},session:{floatingEnabled:true},modelConfig:{version:'model-v2',effectiveAi:{model:'server-model-two',voiceModel:'server-voice-two',fallbackModel:'server-fallback-two',fallbackVoiceModel:'server-fallback-voice-two',cacheTtlDays:11},cachePolicy:{CACHE_DEFAULT_TTL_DAYS:11,CACHE_MAX_ENTRIES_PER_NAMESPACE:8000}}};
    localStorage.setItem('fixture-docker-config',JSON.stringify(config));window.dockerConfig=config;
    f.applyRemoteSnapshot({accountId:'10001@c.us',initialized:true,records:{},effective:{config,version:'changed-server',managed:Object.fromEntries(Object.entries(config).map(([key,value])=>[key,Object.keys(value)]))}});
    if(f.getAi().rolePrompt!=='SERVER role hot' || f.getAi().targetLanguage!=='fr' || f.getAi().showMessageButtons!==false || f.getAi().voiceEnabled!==false || f.getAi().autoTranslateIncoming!==true || f.getAi().remoteCacheEnabled!==false)throw Error('Docker snapshot did not replace server-managed AI preferences');
    if(f.getTranslation().outgoingTarget!=='pt' || f.getTranslation().autoIncoming!==false || f.getTranslation().cacheEnabled!==false || f.getTranslation().floatingFontSize!==27 || f.getTranslation().floatingTimeZone!=='America/Cancun')throw Error('Docker hot configuration precedence is incorrect');
  });
  await page.waitForTimeout(5500);await page.evaluate(()=>window.fixtureContent.refreshConnectionLights());
  await page.waitForFunction(()=>window.fixtureContent.getAi().model==='server-model-two' && window.fixtureContent.getAi().fallbackModel==='server-fallback-two' && window.fixtureContent.getAi().cacheTtlDays===11);
  assert.equal(await page.evaluate(()=>window.fixtureContent.getTranslationService().provider),'groq');
  assert.deepEqual(await page.evaluate(()=>window.fixtureContent.getTranslationService().fallbackOrder),['zhipu','gemini']);
  await page.reload();await host.locator('.trigger').click();await host.locator('[data-tab="ai"]').click();
  assert.equal(await host.locator('[data-ai-field="targetLanguage"]').inputValue(),'fr');
  assert.equal(await host.locator('[data-ai-field="rolePrompt"]').inputValue(),'SERVER role hot');
  assert.equal(await host.locator('[data-ai-field="remoteCacheEnabled"]').isChecked(),false);

  assert.deepEqual(errors,[]);
  console.log('Chrome SAMPLE: mixed local/remote connection lamps, personal input auto/manual/off, visible manual buttons, persistence and default reset passed. Screenshots: '+out);
 }finally{if(browser)await browser.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
