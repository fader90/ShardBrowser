"use strict";
(() => {
  const $=id=>document.getElementById(id);
  const fields={text:"消息正文",sender:"发送人 / 方向",time:"消息时间",quote:"引用",status:"状态 / 撤回",original:"输入原文",translations:"译文",context:"AI 分析",reply:"回复建议",attachments:"附件链接",session:"账号 / 会话 / 消息 ID"};
  const SESSION_TOKEN_KEY="niuniu.admin.session-token";
  function readSessionToken(){try{return window.sessionStorage.getItem(SESSION_TOKEN_KEY) || "";}catch{return "";}}
  function writeSessionToken(value){try{if(value)window.sessionStorage.setItem(SESSION_TOKEN_KEY,value);else window.sessionStorage.removeItem(SESSION_TOKEN_KEY);}catch{}}
  function showAuthenticatedNavigation(authenticated){
    document.body.dataset.authenticated=String(authenticated);
    $('main-nav').hidden=!authenticated;
  }
  const state={token:readSessionToken(),captchaId:"",captchaAnswer:"",session:0,account:null,chat:null,accounts:[],chats:[],messages:[],customer:null,accountCursor:"",chatCursor:"",messageCursor:0,messageLatest:false,accountQuery:"",chatQuery:"",customerKind:"all",query:"",direction:"all",hasMore:false,view:"customers",detail:false,profileReady:false,messageReady:false,messageTotal:0,runtimeConfig:{},runtimeConfigLoaded:false,modelConfig:{},modelConfigLoaded:false,configFormDirty:new Set(),modelConfigDirty:new Set(),configMode:"form"};
  const versions={accounts:0,chats:0,messages:0,profile:0,export:0,config:0,secret:0,modelConfig:0,modelOptions:0,refresh:0};
  const loading=new Set();
  let messageJumpVersion=0,messageJumpBusy=false;
  const readControllers=new Map();
  let overviewStamp="",polling=false,runtimeDefaults={},runtimeConfigStale=false,messageLoadKey="",secretStatusLoaded=false;
  const stamp=value=>JSON.stringify([value.customerRevision,value.privateRevision,value.accountCount,value.customerCount,value.conversationCount,value.messageCount,value.lastBackupAt]);
  let privateEdit=null;
  function closePrivateEditor(){
    privateEdit=null;
    const dialog=$("private-editor");
    if(dialog.open){if(dialog.close)dialog.close();else dialog.removeAttribute("open");}
    $("private-editor-fields").replaceChildren();$("private-editor-error").textContent="";
  }
  function editPrivate(kind,item){
    const customer=kind==="customer",record=customer?item.adminPrivate:{value:{note:item.privateNote || ""},revision:item.privateRevision || 0};
    privateEdit={kind,accountId:item.accountId,chatId:customer?item.chatId:undefined,revision:record?.revision || 0};
    $("private-editor-title").textContent=customer?"编辑后台私有客户资料":"编辑账号备注";
    $("private-editor-scope").textContent=customer?`账号 ${jid(item.accountId)} · 客户 ${jid(item.chatId)}`:`登录账号 ${jid(item.accountId)}`;
    $("private-editor-error").textContent="";$("private-editor-save").disabled=false;
    const fields=customer?[["name","客户姓名",200],["phone","联系电话",100],["stage","阶段",200],["intent","意向",200],["source","来源",200],["tags","标签（用顿号分隔）",1000],["note","后台客户备注",10000],["important","重点客户"]]:[["note","后台账号备注",2000]];
    const root=$("private-editor-fields");root.replaceChildren();
    for(const [key,label,limit] of fields){
      const wrapper=node("label",undefined,key==="note"?"private-field-wide":""),input=node(key==="note"?"textarea":"input");
      input.id="private-field-"+key;input.name=key;
      wrapper.append(node("span",label),input);
      if(key==="important"){input.type="checkbox";input.checked=record?.value?.[key]===true;wrapper.className="private-checkbox";}
      else{input.maxLength=limit;input.value=record?.value?.[key] || "";if(key==="note")input.rows=4;}
      root.append(wrapper);
    }
    const dialog=$("private-editor");if(dialog.showModal)dialog.showModal();else dialog.setAttribute("open","");
    root.querySelector("input,textarea")?.focus();
  }
  async function savePrivate(event){
    event.preventDefault();
    if(!privateEdit || $("private-editor-save").disabled)return;
    const editing=privateEdit,value={};
    for(const input of $("private-editor-fields").querySelectorAll("input,textarea"))value[input.name]=input.type==="checkbox"?input.checked:input.value;
    $("private-editor-save").disabled=true;$("private-editor-error").textContent="";
    try{
      const result=await api(editing.kind==="account"?"account-note":"customer-private",{accountId:editing.accountId,chatId:editing.chatId,baseRevision:editing.revision,value});
      if(editing.kind==="account"){
        const account=state.accounts.find(item=>item.accountId===editing.accountId);
        if(account){account.privateNote=result.privateRecord.value.note;account.privateRevision=result.privateRecord.revision;renderAccounts();}
      }else{
        if(state.account===editing.accountId){const chat=state.chats.find(item=>item.chatId===editing.chatId);if(chat){chat.privateProfile=result.privateRecord.value;renderChats();}}
        if(state.customer?.accountId===editing.accountId && state.customer?.chatId===editing.chatId){state.customer.adminPrivate=result.privateRecord;profile(state.customer);}
      }
      if(privateEdit===editing)closePrivateEditor();status("后台私有资料已保存，仅管理后台可见。");
    }catch(error){if(!error.stale && privateEdit===editing)$("private-editor-error").textContent=error.message;}
    finally{if(privateEdit===editing)$("private-editor-save").disabled=false;}
  }
  const profileFields={name:"客户名称",stage:"阶段",intent:"意向",source:"来源",note:"联系人备注",important:"重点客户",tags:"标签",stats:"联系统计 / 资料时间",displayConfig:"客户显示设置",identity:"账号 / 客户 JID / 关联状态"};
  const displayFields={showTags:"显示标签",showNote:"显示联系人备注",showStage:"显示客户阶段",showIntent:"显示客户意向",showSource:"显示客户来源",showStats:"显示联系统计",showImportant:"显示重点客户",floatingEnabled:"显示客户快捷悬浮球"};
  const explicitDefaults={
    "ai.apiFormat":"gemini","ai.contextMessageCount":"all","ai.cacheEnabled":true,"ai.cacheTtlDays":15,"ai.remoteCacheEnabled":true,"ai.voiceEnabled":true,"ai.showMessageButtons":true,"ai.autoTranslateIncoming":false,"ai.autoTranslateOutgoing":false,
    "translation.autoIncoming":true,"translation.translateOnSend":true,"translation.incomingTarget":"zh-CN","translation.outgoingTarget":"es","translation.cacheEnabled":true,"translation.cacheTtlDays":15,"translation.floatingShowTime":true,"translation.floatingTimeZone":"America/Mexico_City","translation.floatingFontSize":20,"translation.floatingPosition":"chat-header",
    "translationService.provider":"zhipu","translationService.fallbackOrder":["groq","google","gemini"],
    "customer.showTags":true,"customer.showNote":true,"customer.showStage":true,"customer.showIntent":true,"customer.showSource":true,"customer.showStats":true,"customer.showImportant":true,"customer.floatingEnabled":true,
    "session.floatingEnabled":true,"session.floatingIncludeSessionInfo":false,
  };
  const clone=value=>JSON.parse(JSON.stringify(value || {}));
  function readConfigPath(config,path){return path.split(".").reduce((value,key)=>value && typeof value==="object" ? value[key] : undefined,config);}
  function writeConfigPath(config,path,value){const parts=path.split("."),last=parts.pop();let target=config;for(const key of parts){if(!target[key] || typeof target[key]!=="object" || Array.isArray(target[key]))target[key]={};target=target[key];}target[last]=value;}
  function deleteConfigPath(config,path){const parts=path.split("."),last=parts.pop();let target=config;for(const key of parts){if(!target || typeof target[key]!=="object")return;target=target[key];}if(target)delete target[last];}
  function configValue(config,path){const value=readConfigPath(config,path);return value===undefined?(readConfigPath(runtimeDefaults,path) ?? explicitDefaults[path]):value;}
  function renderExplicitConfig(config){
    state.runtimeConfig=clone(config);state.configFormDirty.clear();
    for(const field of document.querySelectorAll("[data-config-field]")){
      const path=field.dataset.configField,rawValue=configValue(config,path),value=path==="translation.floatingPosition" && rawValue!=="chat-header" ? "chat-header" : rawValue;
      if(field.type==="checkbox")field.checked=value===true;
      else if(field.matches("[data-model-select],[data-translation-model-select]"))setModelOptions(field,[],field.dataset.modelSelect?.includes("fallback") && value===""?"__disable_fallback__":valueOrEmpty(value),field.options[0]?.textContent || "读取模型后选择");
      else if(field.dataset.configType==="lines")field.value=Array.isArray(value)?value.join("\n"):"";
      else {
        if(field.tagName==="SELECT" && value!==undefined && ![...field.options].some(option=>option.value===String(value)))field.add(new Option(String(value)+" · 当前配置",String(value)));
        field.value=value===undefined || value===null ? "":String(value);
      }
      field.dataset.dirty="false";
    }
    renderFallbackOrder(config);
    renderInheritedModels();
  }
  function renderFallbackOrder(config){
    const values=readConfigPath(config,"translationService.fallbackOrder");
    const order=Array.isArray(values)?values:[];
    for(const field of document.querySelectorAll("[data-fallback-order-index]"))field.value=order[Number(field.dataset.fallbackOrderIndex)] || "";
    updateFallbackOrderOptions();
  }
  function updateFallbackOrderOptions(){
    const fields=[...document.querySelectorAll("[data-fallback-order-index]")],primary=document.querySelector('[data-config-field="translationService.provider"]')?.value,seen=new Set(primary?[primary]:[]);
    for(const field of fields){if(field.value && seen.has(field.value))field.value="";if(field.value)seen.add(field.value);}
    const selected=new Set(fields.map(field=>field.value).filter(Boolean));
    for(const field of fields)for(const option of field.options)option.disabled=Boolean(option.value && (option.value===primary || option.value!==field.value && selected.has(option.value)));
  }
  function markConfigFieldDirty(event){
    const order=event.target?.closest?.("[data-fallback-order-index]");
    if(order){state.configFormDirty.add("translationService.fallbackOrder");updateFallbackOrderOptions();return;}
    const field=event.target?.closest?.("[data-config-field]");if(!field)return;field.dataset.dirty="true";state.configFormDirty.add(field.dataset.configField);
    if(field.matches('[data-config-field="translationService.provider"]')){state.configFormDirty.add("translationService.fallbackOrder");updateFallbackOrderOptions();}
    if(field.dataset.configField==='ai.apiFormat')renderInheritedModels();
  }
  function explicitConfig(){
    const config=clone(state.runtimeConfig);
    for(const field of document.querySelectorAll("[data-config-field]")){
      if(field.dataset.dirty!=="true")continue;
      const path=field.dataset.configField,type=field.dataset.configType,value=field.type==="checkbox"?field.checked:field.value;
      if(field.dataset.modelSelect?.includes("fallback") && value==="__disable_fallback__"){
        writeConfigPath(config,path,"");
      }else if(type==="number"){
        if(value===""){deleteConfigPath(config,path);continue;}
        writeConfigPath(config,path,Number(value));
      }else if(type==="context"){
        writeConfigPath(config,path,value==="all"?"all":Number(value));
      }else if(type==="csv"){
        writeConfigPath(config,path,String(value).split(",").map(item=>item.trim()).filter(Boolean));
      }else if(type==="lines"){
        const lines=String(value).split(/\r?\n/).map(item=>item.trim()).filter(Boolean);
        writeConfigPath(config,path,lines);
      }else if(type==="language-secondary" && value==="same-as-first"){
        writeConfigPath(config,path,value);
      }else if(type==="string" && value==="" && field.dataset.configEmpty==="delete"){
        deleteConfigPath(config,path);
      }else writeConfigPath(config,path,type==="boolean"?Boolean(value):value);
    }
    if(state.configFormDirty.has("translationService.fallbackOrder"))writeConfigPath(config,"translationService.fallbackOrder",[...document.querySelectorAll("[data-fallback-order-index]")].map(field=>field.value).filter(Boolean));
    return config;
  }
  function switchConfigMode(mode){
    state.configMode=mode;
    const form=mode==="form";
    $("config-explicit-view").hidden=!form;$("config-file-view").hidden=form;
    $("config-form-mode").classList.toggle("is-active",form);$("config-file-mode").classList.toggle("is-active",!form);
    $("config-form-mode").setAttribute("aria-selected",String(form));$("config-file-mode").setAttribute("aria-selected",String(!form));
  }
  function setupConfigLanguages(){
    const source=document.querySelector('[data-config-field="ai.sourceLanguage"]');
    const languages=[...source.options].filter(option=>option.value!=="auto");
    for(const select of document.querySelectorAll("select[data-config-field]")){
      if(!/^translation\.(incoming|outgoing)(Source|Target)$/.test(select.dataset.configField))continue;
      const automatic=select.dataset.configField==="translation.incomingSource";
      select.replaceChildren(...(automatic?[new Option("自动识别","auto")]:[]),...languages.map(option=>new Option(option.textContent,option.value)));
    }
  }
  function setupConfigCards(){
    document.querySelectorAll("#runtime-config-form > .config-card").forEach((card,index)=>{
      const heading=card.querySelector(":scope > .config-card-heading");if(!heading || card.dataset.collapsible)return;
      const body=document.createElement("div");body.className="config-card-body";
      [...card.children].filter(child=>child!==heading).forEach(child=>body.append(child));
      card.append(body);card.dataset.collapsible="true";
      const toggle=document.createElement("button");toggle.type="button";toggle.className="config-card-toggle";toggle.setAttribute("aria-expanded",String(index===0));toggle.textContent=index===0?"收起":"展开";heading.append(toggle);
      body.hidden=index!==0;
      const setOpen=open=>{toggle.setAttribute("aria-expanded",String(open));toggle.textContent=open?"收起":"展开";body.hidden=!open;};
      toggle.addEventListener("click",()=>setOpen(toggle.getAttribute("aria-expanded")!=="true"));
      heading.addEventListener("click",event=>{if(event.target.closest("button"))return;setOpen(toggle.getAttribute("aria-expanded")!=="true");});
    });
  }
  function placeContextActions(fullView=false){
    const target=state.view==="messages" && fullView ? $("message-actions") : $("detail-heading-actions");
    if(!target)return;
    target.append($("chat-profile"),$("chat-export"));
  }
  function setMessageFullscreen(enabled){
    const active=Boolean(enabled && state.view==="messages" && state.chat);
    document.body.classList.toggle("message-fullscreen",active);
    const toggle=$("messages-fullscreen-toggle");
    if(toggle){
      toggle.setAttribute("aria-pressed",String(active));
      toggle.setAttribute("aria-label",active?"退出全屏聊天记录":"全屏查看聊天记录");
      toggle.title=active?"退出全屏聊天记录":"全屏查看聊天记录";
      toggle.textContent=active?"⤢ 退出全屏":"⛶ 全屏";
    }
    if(active) afterMessageLayout(()=>$("messages")?.focus?.({preventScroll:true}));
  }
  function sidebar(open){$("accounts-panel").dataset.open=String(open);$("account-toggle").setAttribute("aria-expanded",String(open));}
  function setView(view,write=true){
    state.view=["customers","messages","export","config"].includes(view)?view:"customers";
    if(state.view!=="messages")setMessageFullscreen(false);
    document.body.classList.toggle("config-only",state.view==="config");
    const labels={customers:["客户资料","CUSTOMERS"],messages:["聊天记录","CONVERSATIONS"],export:["数据导出","EXPORT"],config:["系统配置","RUNTIME CONFIG"]};
    $("console-title").textContent=labels[state.view][0];$("view-caption").textContent=labels[state.view][1];
    $("workbench").dataset.view=state.view;
    for(const link of document.querySelectorAll("[data-view]")){if(link.dataset.view===state.view)link.setAttribute("aria-current","page");else link.removeAttribute("aria-current");}
    for(const [panel,name] of [["profile-panel","customers"],["messages-panel","messages"],["export-panel","export"],["config-panel","config"]])$(panel).hidden=state.view!==name;
    // 系统配置不依赖客户选择；隐藏客户详情容器，避免配置面板被父级 hidden 一并遮住。
    $("customers-panel").hidden=state.view==="config";
    $("reader").hidden=state.view==="config";
    $("detail-eyebrow").textContent=labels[state.view][1];
    const hasSelectedChat=Boolean(state.chat || $("customer-id")?.textContent.trim() && $("customer-id").textContent.trim()!=="—");
    const fullView=hasSelectedChat && (state.view==="messages" || state.view==="export");
    $("workbench").dataset.detail=String((state.detail && hasSelectedChat) || fullView);
    placeContextActions(fullView);
    if(write && location.hash!=="#"+state.view)history.pushState(null,"","#"+state.view);
    sidebar(false);updateExportScope();
    if(state.view==="config"){loadRuntimeConfig();loadModelConfig();loadSecretStatus();loadConnectionReports();loadSnapshotStatus();}
  }
  function openView(view,write=true){const hasChat=Boolean(state.chat || $("customer-id")?.textContent.trim() && $("customer-id").textContent.trim()!=="—");state.detail=hasChat;if(view==="messages" && hasChat)state.messageLatest=true;setView(view,write);if(hasChat && (view==="messages" || view==="export"))$("workbench").dataset.detail="true";if(view==="messages" && hasChat)loadMessages(false);}
  function updateExportScope(){
    const filter=(state.query?'关键词「'+state.query+'」':'全部消息')+" · "+({all:"全部方向",incoming:"仅对方",outgoing:"仅我方"}[state.direction] || "全部方向");
    $("message-scope").textContent=filter+" · 按备份入库顺序显示";
    $("export-scope").textContent=state.chat?`账号 ${state.account} → 客户 ${state.customer?.name || state.chat}（${state.chat}）`:"先从客户目录选择需要导出的客户。";
    $("export-message-scope").textContent=filter+` · 匹配 ${number(state.messageTotal)} 条 · 已读取 ${number(state.messages.length)} 条`;
    $("export-help").textContent=!state.messageReady?"消息尚未读取成功，请在聊天记录页重试。":state.messageTotal===0?"当前范围没有聊天消息；客户资料可在上方单独导出。":"";
    for(const id of ["export-json","export-txt"])$(id).disabled=!state.messageReady || !state.messageTotal || loading.has("messages") || loading.has("export");
    for(const id of ["export-profile-json","export-profile-txt"])$(id).disabled=!state.profileReady;
  }
  const stale=()=>Object.assign(new Error("查询范围已改变"),{stale:true});
  function node(tag,text,className) {const el=document.createElement(tag);if(text!==undefined)el.textContent=String(text);if(className)el.className=className;return el;}
  function status(text,error=false){$("status").textContent=text;$("status").dataset.error=String(error);}
  function number(value){return Number(value || 0).toLocaleString("zh-CN");}
  function date(value){return value?new Date(value).toLocaleString("zh-CN",{hour12:false}):"尚无备份";}
  function savedDate(value){return Number.isFinite(Number(value)) && Number(value)>0 && !Number.isNaN(new Date(Number(value)).getTime())?new Date(Number(value)).toLocaleString("zh-CN",{hour12:false}):"未保存";}
  function savedCount(value){return typeof value==="number" && Number.isFinite(value) && value>=0?number(value)+" 条":"未保存";}
  function updateMessageScrollControl(){
    const messages=$("messages"),toggle=$("messages-scroll-toggle");if(!messages || !toggle)return;
    $("message-jumps").hidden=!state.messageReady || !state.messages.length;
    for(const button of $("message-jumps").querySelectorAll("button"))button.disabled=loading.has("messages") || messageJumpBusy;
    toggle.disabled=loading.has("messages") || messageJumpBusy;
    const overflow=messages.scrollHeight-messages.clientHeight>48;
    if(!overflow){toggle.hidden=true;return;}
    const nearBottom=messages.scrollHeight-messages.clientHeight-messages.scrollTop<32;
    toggle.hidden=false;toggle.dataset.direction=nearBottom?"top":"bottom";toggle.textContent=nearBottom?"↑":"↓";
    const label=nearBottom?"跳到最早消息":"跳到最新消息";toggle.setAttribute("aria-label",label);toggle.title=label;
  }
  function afterMessageLayout(callback){
    const version=versions.messages;
    return new Promise(resolve=>{const run=()=>{if(version===versions.messages && state.view==="messages")callback();resolve();};if(window.requestAnimationFrame)window.requestAnimationFrame(run);else setTimeout(run,0);});
  }
  async function jumpMessages(delta){
    if(loading.has("messages") || messageJumpBusy || !state.messageReady)return;
    const messages=$("messages"),items=[...messages.querySelectorAll(":scope > .message")],top=messages.getBoundingClientRect().top+messages.clientTop;
    const index=items.findIndex(item=>item.getBoundingClientRect().bottom>top+1);
    if(index<0)return;
    const anchorId=items[index].dataset.messageId,version=++messageJumpVersion;
    messageJumpBusy=true;updateMessageScrollControl();
    try{
      let target=index+delta;
      // Load an earlier page when the requested number crosses the loaded boundary.
      while(target<0 && state.messageLatest && state.hasMore){
        const count=state.messages.length;
        await loadMessages(true);
        if(version!==messageJumpVersion || state.view!=="messages")return;
        target=state.messages.findIndex(message=>message.id===anchorId)+delta;
        if(state.messages.length===count)return;
      }
      if(version!==messageJumpVersion || state.view!=="messages")return;
      const current=[...messages.querySelectorAll(":scope > .message")],item=current[Math.max(0,Math.min(current.length-1,target))];
      if(item){messages.scrollTo({top:messages.scrollTop+item.getBoundingClientRect().top-messages.getBoundingClientRect().top-messages.clientTop,behavior:"instant"});updateMessageScrollControl();}
    }finally{if(version===messageJumpVersion){messageJumpBusy=false;updateMessageScrollControl();}}
  }
  function tagChip(tag,label=""){
    const chip=node("span",undefined,"tag");
    if(/^#[0-9a-f]{6}$/i.test(tag.color || "")){
      const swatch=document.createElementNS("http://www.w3.org/2000/svg","svg"),circle=document.createElementNS("http://www.w3.org/2000/svg","circle");
      swatch.setAttribute("viewBox","0 0 10 10");swatch.setAttribute("width","10");swatch.setAttribute("height","10");swatch.setAttribute("aria-hidden","true");
      circle.setAttribute("cx","5");circle.setAttribute("cy","5");circle.setAttribute("r","4");circle.setAttribute("fill",tag.color);swatch.append(circle);chip.append(swatch);
      chip.title="标签颜色 "+tag.color;
    }
    chip.append(node("span",(tag.name || tag.id)+(label?" · "+label:"")));
    return chip;
  }
  function jid(value){if(/^\d+@c\.us$/.test(value))return "+"+value.split("@")[0];if(/@lid$/.test(value))return value.split("@")[0]+" · 隐私标识";return value || "—";}
  function associationLabel(value){return {linked:"资料与聊天已对应","profile-only":"仅客户资料","backup-only":"仅聊天备份","profile-deleted":"资料已删除 · 聊天仍保留",missing:"尚无已保存资料或聊天"}[value] || "待核对";}
  function empty(id,text){$(id).replaceChildren(node("p",text,"empty"));}
  function renderChatCustomerSummary(customer){
    const root=$("chat-customer-summary");if(!root)return;
    root.replaceChildren();
    const info=customer?.profile || {};
    const fields=node("div",undefined,"chat-customer-fields");
    for(const [label,value] of [["所属账号",jid(customer?.accountId || "")],["联系人备注",info.note || "未填写"],["阶段",info.stage || "未设置"],["意向",info.intent || "未设置"],["来源",info.source || "未设置"],["重点客户",info.important?"是":"否"],["Docker消息",savedCount(customer?.backupMessageCount)]]){
      const item=node("span",undefined,"chat-customer-field");item.append(node("b",label),node("em",value));fields.append(item);
    }
    if((customer?.tags || []).length){const tags=node("span",undefined,"chat-customer-field chat-customer-tags");tags.append(node("b","标签"));for(const tag of customer.tags)tags.append(tagChip(tag));fields.append(tags);}
    root.append(fields);root.hidden=false;
  }
  let connectionLoadBusy=false;
  const reportedConnectionAddresses={};
  async function loadConnectionReports(){
    if(connectionLoadBusy || !state.token)return;
    connectionLoadBusy=true;const session=state.session;
    try{
      const result=await api("connections",{});
      if(session!==state.session)return;
      const list=$("connections-list");if(!list)return;list.replaceChildren();
      const reports=result.reports || [];
      for(const [key,prefix] of [["translation","TRANSLATION"],["ai","AI"],["sync","SYNC"]]) {
        const value=result.configuredRoutes?.[key]?.url || reports.find(report=>report.connections.some(route=>route.key===key))?.connections.find(route=>route.key===key)?.url;
        const field=document.querySelector(`[data-secret-field="${prefix}_DOCKER_URL"]`);
        if(value)reportedConnectionAddresses[prefix+"_DOCKER_URL"]=value;
        if(field && !field.value && document.activeElement!==field && value)field.value=value;
      }
      $("connections-status").textContent=reports.length?"":Object.keys(result.configuredRoutes || {}).length?"后台配置已读取，尚无浏览器连接报告。":"尚无浏览器连接报告，后台未设置目标地址。";
      for(const key of ["translation","ai","sync"]) {
        const source=reports.find(report=>report.connections.some(route=>route.key===key));
        const route=source?.connections.find(route=>route.key===key);
        const configured=result.configuredRoutes?.[key];
        const notApplied=Boolean(configured?.url && route && (route.mode!=="docker" || route.url!==configured.url));
        const row=document.createElement("div");row.className="connection-route";
        const dot=document.createElement("i");dot.setAttribute("aria-hidden","true");dot.dataset.status=!route || source.stale || notApplied?"stale":route.status;
        const label=document.createElement("span");
        const name={translation:"普通翻译",ai:"AI 翻译",sync:"资料 / 聊天同步"}[key];
        const location=(!route || notApplied) && configured?.url?configured.configured?"后台已配置":"缺少访问令牌":route?.mode==="direct"?"扩展直连":route?.location==="local"?"本地 Docker":route?"远程服务":"未配置目标地址";
        const status=notApplied?"浏览器尚未应用后台地址":!route?"等待浏览器上报":source.stale?"离线":{ok:"可用",error:"失败",disabled:"关闭",direct:"直连",unconfigured:"待配置"}[route.status];
        label.textContent=`${name} · ${location} · ${status}`;
        const address=document.createElement("small");address.textContent=notApplied?`${route.url || "扩展直连"} → ${configured.url}`:route?.url || configured?.url || "—";
        row.append(dot,label,address);list.append(row);
      }
    }catch(error){if(session===state.session && $("connections-status"))$("connections-status").textContent="读取连接报告失败："+error.message;}
    finally{connectionLoadBusy=false;}
  }
  let snapshotBusySession=null;
  async function loadSnapshotStatus(create=false){
    if(snapshotBusySession===state.session || !state.token)return;
    const session=state.session;snapshotBusySession=session;
    $("snapshots-create").disabled=true;$("snapshots-reload").disabled=true;
    $("snapshots-status").textContent=create?"正在创建并校验数据库快照…":"正在读取快照状态…";
    try{
      const result=await api("snapshots",create?{create:true}:{});
      if(session!==state.session)return;
      const root=$("snapshots-list");root.replaceChildren();
      $("snapshots-create").dataset.enabled=String(result.enabled===true);
      if(!result.enabled){$("snapshots-status").textContent="自动快照已关闭，请在 .env 中开启 BACKUP_SNAPSHOT_ENABLED 并重建容器。";return;}
      const error=result.lastErrorCode?" · 最近失败："+result.lastErrorCode:"";
      const logError=result.logErrorCode?" · 事件日志写入失败："+result.logErrorCode:"";
      $("snapshots-status").textContent=`${result.running?"快照进行中":"快照已开启"} · 每 ${result.intervalMinutes} 分钟 · 已保存 ${number(result.total)} 份${result.storageMode==="compressed-dedup"?" · 压缩去重":""}${error}${logError}`;
      root.append(node("p","容器目录："+result.directory,"hint"),node("p","事件日志："+(result.eventLog || "—"),"hint"));
      if(result.cleanup){
        const cleanup=result.cleanup,last=cleanup.lastRun;
        root.append(node("p",cleanup.enabled?`自动清理：每 ${number(cleanup.intervalHours)} 小时 · 近 ${number(cleanup.keepHours)} 小时全部 / 近 ${number(cleanup.keepDays)} 天每日 / 更早每月；唯一业务记录额外保留。`:"自动清理已关闭。","hint"));
        if(last&&!last.failed)root.append(node("p",`最近清理：${date(last.time)} · 移除 ${number(last.removedSnapshots)} 份冗余快照 / ${number(last.removedObjects)} 个无引用块 · 回收 ${number(last.reclaimedBytes)} 字节 · 额外保留 ${number(last.retainedUnique)} 份唯一历史。`,"hint"));
        if(cleanup.errorCode)root.append(node("p","清理已暂停，本次未完成："+cleanup.errorCode+"。请检查快照完整性及临时目录；现有备份保留。","hint"));
      }
      for(const item of result.recent || []){
        const details=node("details"),summary=node("summary",date(item.createdAt)+" · 原始 "+number(item.bytes)+" 字节"+(typeof item.addedBytes==="number"?" · 新增压缩块 "+number(item.addedBytes)+" 字节":" · 旧版完整副本"));
        details.append(summary,node("p",item.name,"hint"),node("p","SHA256："+item.sha256,"hint"));root.append(details);
      }
      if(!result.total)root.append(node("p","尚无成功快照，请检查目录权限和磁盘空间。","hint"));
    }catch(error){if(session===state.session){$("snapshots-status").textContent="快照状态异常："+error.message+"。可刷新状态确认任务结果。";$("snapshots-create").dataset.enabled="false";}}
    finally{if(snapshotBusySession===session)snapshotBusySession=null;if(session===state.session){$("snapshots-reload").disabled=false;$("snapshots-create").disabled=$("snapshots-create").dataset.enabled!=="true";}}
  }
  async function loadRuntimeConfig(force=false){
    if(!force && (loading.has("config") || state.runtimeConfigLoaded))return;
    const session=state.session;
    $("runtime-config-status").textContent="正在读取 Docker 运行配置…";
    return task("config",async request=>{
      const result=await request("runtime-config",{});
      if(session!==state.session)throw stale();
      runtimeDefaults=clone(result.defaults || {});runtimeConfigStale=Boolean(result.stale);
      state.runtimeConfigLoaded=true;renderExplicitConfig(result.config || {});
      $("runtime-config-json").value=JSON.stringify(result.config || {},null,2);
      $("runtime-config-health").textContent=result.stale?'业务配置加载失败：'+(result.diagnostic?.message || '请检查 runtime.json 路径、JSON 格式及文件权限')+'。下方显示上一有效覆盖和缺省值，尚未保存。':'';
      $("config-mode").textContent=result.stale?'配置异常':result.pathConfigured?"可热更新":"未配置文件路径";
      $("config-mode").dataset.kind=result.stale || !result.pathConfigured?"warning":"linked";
      $("runtime-config-status").textContent=result.stale?"当前配置文件存在错误，显示上一份有效配置。":"已读取当前业务热配置。";
    },message=>{$("runtime-config-status").textContent=message;$("config-mode").textContent="读取失败";});
  }
  async function saveMissingDefaults(){
    if(!state.runtimeConfigLoaded || runtimeConfigStale){$('runtime-config-status').textContent='请先修复配置文件加载错误，再补齐默认值；现有文件未改动。';return;}
    const config=clone(state.runtimeConfig);
    for(const [section,values] of Object.entries(runtimeDefaults))config[section]={...clone(values),...(config[section] || {})};
    $('runtime-config-json').value=JSON.stringify(config,null,2);
    await saveRuntimeConfigFile();
  }
  function renderInheritedModels(){
    const provider=document.querySelector('[data-config-field="ai.apiFormat"]')?.value || 'gemini';
    const prefix=provider==='gemini'?'GEMINI_':'OPENAI_';
    for(const [path,suffix] of [['ai.model','DEFAULT_TEXT_MODEL'],['ai.voiceModel','DEFAULT_VOICE_MODEL'],['ai.fallbackModel','FALLBACK_TEXT_MODEL'],['ai.fallbackVoiceModel','FALLBACK_VOICE_MODEL']]){
      const select=document.querySelector('[data-model-select="'+path+'"]'),option=select?.querySelector('option[value=""]'),value=state.modelConfig[prefix+suffix];
      if(option)option.textContent=value?'跟随 .env：'+value:(path.includes('fallback')?'跟随 .env 兜底模型':'跟随 .env 默认模型');
    }
  }
  function renderSecretStatus(result){
    for(const field of document.querySelectorAll('[data-secret-field][type="url"]')) {
      if(document.activeElement!==field)field.value=result.addresses?.[field.dataset.secretField] || reportedConnectionAddresses[field.dataset.secretField] || "";
    }

    for(const field of document.querySelectorAll("[data-secret-status]")){
      const key=field.dataset.secretStatus,configured=Boolean(result.configured?.[key]),overridden=Boolean(result.overridden?.[key]);
      field.dataset.configured=String(configured);
      field.textContent=key.endsWith("URL")?(result.addresses?.[key]?(overridden?"当前配置地址":"当前生效地址（默认 / 启动配置）"):reportedConnectionAddresses[key]?"当前插件地址；保存后设为热配置":"未配置；保留插件当前地址"):key==="SOCKS5_PROXY"?(configured?(overridden?"已开启（服务器覆盖值，不回显）":"已开启（来自启动环境，不回显）"):overridden?"已关闭（覆盖启动环境设置）":"已关闭"):overridden?"已设置服务器覆盖值（不回显）":configured?"已配置（来自启动环境，不回显）":"未配置";
      field.dataset.kind=configured?"configured":"empty";
      if(key==="SOCKS5_PROXY"){
        const toggle=$("proxy-enabled"),toggleStatus=$("proxy-toggle-status");
        if(toggle)toggle.checked=configured;
        if(toggleStatus)toggleStatus.textContent=configured?"当前已开启；取消勾选会立即关闭，局域网 Docker 地址仍直连":"当前已关闭；填写地址并勾选后立即启用";
      }
      let clear=field.parentElement.querySelector("[data-clear-secret]");
      if(!clear){clear=document.createElement("button");clear.type="button";clear.className="secret-clear-button";clear.dataset.clearSecret=key;clear.textContent="删除覆盖";field.after(clear);clear.addEventListener("click",()=>clearSecretOverride(key,clear));}
      clear.disabled=!overridden;clear.textContent=key==="SOCKS5_PROXY"?(overridden?"恢复启动环境设置":"无服务器覆盖"):overridden?"删除服务器覆盖":"无服务器覆盖";
    }
  }
  async function loadSecretStatus(){
    if(loading.has("secret"))return;
    return task("secret",async request=>{
      renderSecretStatus(await request("secrets",{}));
      secretStatusLoaded=true;
    },message=>{$("runtime-config-status").textContent="密钥状态读取失败："+message;});
  }
  async function saveSecrets(){
    const config={},clear=[];
    for(const field of document.querySelectorAll("[data-secret-field]")){
      if(field.dataset.secretField==="SOCKS5_PROXY")continue;
      const value=field.value;
      if(value)config[field.dataset.secretField]=value;
      if(field.dataset.clearSecret==="true")clear.push(field.dataset.secretField);
    }
    const proxyToggle=$("proxy-enabled"),proxyField=document.querySelector('[data-secret-field="SOCKS5_PROXY"]'),proxyConfigured=document.querySelector('[data-secret-status="SOCKS5_PROXY"]')?.dataset.configured==="true";
    if(proxyToggle?.checked){
      if(proxyField?.value)config.SOCKS5_PROXY=proxyField.value;
      else if(!proxyConfigured){$("proxy-toggle-status").textContent="请先填写 SOCKS5 地址，再启用并保存。";proxyField?.focus();return;}
    }else if(proxyConfigured)config.SOCKS5_PROXY="";
    if(!Object.keys(config).length&&!clear.length){$("runtime-config-status").textContent="未填写新的密钥或地址。";return;}
    const button=$("secret-config-save");button.disabled=true;$("runtime-config-status").textContent="正在保存服务端密钥与上游地址…";
    return task("secret",async request=>{await request("secrets",{config,clear});for(const field of document.querySelectorAll('[data-secret-field][type="password"]'))field.value="";renderSecretStatus(await request("secrets",{}));$("runtime-config-status").textContent="服务端密钥与上游地址已保存；SOCKS5 代理开关已更新，下一次相关请求生效。";},message=>{$("runtime-config-status").textContent="密钥保存失败："+message;}).finally(()=>{button.disabled=false;});
  }
  async function saveProxyEnabled(enabled){
    const toggle=$("proxy-enabled"),field=document.querySelector('[data-secret-field="SOCKS5_PROXY"]'),status=$("proxy-toggle-status");
    const wasConfigured=document.querySelector('[data-secret-status="SOCKS5_PROXY"]')?.dataset.configured==="true";
    if(!toggle || loading.has("secret")){if(toggle)toggle.checked=wasConfigured;if(status)status.textContent="密钥配置正在保存，请稍后再切换代理。";return;}
    const address=String(field?.value || "").trim();
    if(enabled && !address && !wasConfigured){toggle.checked=false;if(status)status.textContent="请先填写 SOCKS5 地址，再启用代理。";field?.focus();return;}
    if(enabled && !address && wasConfigured){if(status)status.textContent="SOCKS5 代理已开启。";return;}
    toggle.disabled=true;
    if(status)status.textContent=enabled?"正在启用 SOCKS5 代理…":"正在关闭 SOCKS5 代理并覆盖启动环境设置…";
    const button=$("secret-config-save");if(button)button.disabled=true;
    return task("secret",async request=>{
      const result=await request("secrets",{config:{SOCKS5_PROXY:enabled?address:""},clear:[]});
      if(field)field.value="";
      renderSecretStatus(result);
      $("runtime-config-status").textContent=enabled?"SOCKS5 代理已启用，后续相关请求生效。":"SOCKS5 代理已关闭，后续请求不会使用启动环境中的代理地址。";
    },message=>{toggle.checked=wasConfigured;if(status)status.textContent="代理开关保存失败："+message;}).finally(()=>{toggle.disabled=false;if(button)button.disabled=false;});
  }
  async function clearSecretOverride(key,button){
    if(button.disabled)return;
    button.disabled=true;
    return task("secret",async request=>{await request("secrets",{config:{},clear:[key]});renderSecretStatus(await request("secrets",{}));$("runtime-config-status").textContent="已删除该项服务器覆盖，后续请求将使用启动环境或默认值。";},message=>{$("runtime-config-status").textContent="删除覆盖失败："+message;}).finally(()=>{button.disabled=false;});
  }
  function renderModelConfig(config){
    state.modelConfig=clone(config);state.modelConfigDirty.clear();
    for(const field of document.querySelectorAll("[data-model-config-field]")){
      const value=valueOrEmpty(config[field.dataset.modelConfigField]);
      if(field.tagName==="SELECT")setModelOptions(field,[],value,"当前配置模型");else field.value=value;
      field.dataset.dirty="false";
    }
    const textOptions=[config.GEMINI_DEFAULT_TEXT_MODEL,config.GEMINI_FALLBACK_TEXT_MODEL,config.OPENAI_DEFAULT_TEXT_MODEL,config.OPENAI_FALLBACK_TEXT_MODEL,readConfigPath(state.runtimeConfig,"ai.model"),readConfigPath(state.runtimeConfig,"ai.fallbackModel")].filter(Boolean);
    const voiceOptions=[config.GEMINI_DEFAULT_VOICE_MODEL,config.GEMINI_FALLBACK_VOICE_MODEL,config.OPENAI_DEFAULT_VOICE_MODEL,config.OPENAI_FALLBACK_VOICE_MODEL,readConfigPath(state.runtimeConfig,"ai.voiceModel"),readConfigPath(state.runtimeConfig,"ai.fallbackVoiceModel")].filter(Boolean);
    for(const [id,values] of [["ai-text-model-options",textOptions],["ai-voice-model-options",voiceOptions]])$(id).replaceChildren(...[...new Set(values)].map(value=>{const option=document.createElement("option");option.value=value;return option;}));
    $("model-config-json").value=JSON.stringify(config,null,2);
    renderInheritedModels();
  }
  async function loadModelConfig(force=false){
    if(!force && (loading.has("modelConfig") || state.modelConfigLoaded))return;
    $("runtime-config-status").textContent="正在读取模型与缓存热配置…";
    return task("modelConfig",async request=>{
      const result=await request("model-config",{});state.modelConfigLoaded=true;renderModelConfig(result.config || {});
      $('model-config-health').textContent=result.stale?'模型配置加载失败：'+(result.diagnostic?.message || '请检查 .env 热字段格式、路径与文件权限')+'。当前使用上一有效值或启动默认值。':'';
      if(result.stale || !result.pathConfigured)$("runtime-config-status").textContent=result.stale?"模型配置文件存在错误，继续使用上一份有效配置。":"未配置 RUNTIME_MODEL_CONFIG_PATH，模型文件不可保存。";
    },message=>{$("runtime-config-status").textContent="模型配置读取失败："+message;});
  }
  function markModelConfigDirty(event){const field=event.target?.closest?.("[data-model-config-field]");if(!field)return;field.dataset.dirty="true";state.modelConfigDirty.add(field.dataset.modelConfigField);}
  function modelConfigForm(){
    const config={};
    for(const field of document.querySelectorAll("[data-model-config-field]"))if(field.dataset.dirty==="true")config[field.dataset.modelConfigField]=field.dataset.modelConfigType==="number"?Number(field.value):field.value;
    return config;
  }
  async function saveModelConfigForm(){
    const config=modelConfigForm(),button=$("model-config-save");if(!Object.keys(config).length){$("runtime-config-status").textContent="没有检测到模型或缓存参数修改。";return;}
    button.disabled=true;$("runtime-config-status").textContent="正在保存模型与缓存参数…";
    return task("modelConfig",async request=>{const result=await request("model-config",{config});state.modelConfigLoaded=true;renderModelConfig(result.config || config);$("runtime-config-status").textContent="模型与缓存参数已保存，下一次相关请求生效。";status("模型与缓存参数已保存。",false);},message=>{$("runtime-config-status").textContent="模型配置保存失败："+message;}).finally(()=>{button.disabled=false;});
  }
  async function saveModelConfigJson(){
    let config;try{config=JSON.parse($("model-config-json").value);}catch(error){$("runtime-config-status").textContent="模型 JSON 格式错误："+error.message;return;}
    const button=$("model-config-file-save");button.disabled=true;$("runtime-config-status").textContent="正在保存模型文件…";
    return task("modelConfig",async request=>{const result=await request("model-config",{config});state.modelConfigLoaded=true;renderModelConfig(result.config || config);$("runtime-config-status").textContent="模型文件已保存，下一次相关请求生效。";},message=>{$("runtime-config-status").textContent="模型文件保存失败："+message;}).finally(()=>{button.disabled=false;});
  }
  async function loadAvailableModels(kind,buttonId="load-text-models",options={}){
    const provider=options.provider || document.querySelector('[data-config-field="ai.apiFormat"]')?.value || "gemini",button=options.button || $(buttonId),list=$(options.listId || (kind==="voice"?"ai-voice-model-options":"ai-text-model-options"));button.disabled=true;button.textContent="读取中…";
    try{
      const result=await api(options.route || "models",{provider,kind});
      list.replaceChildren(...(result.models || []).map(model=>{const option=document.createElement("option");option.value=model.id;option.label=model.displayName && model.displayName!==model.id?`${model.displayName} · ${model.id}`:model.id;return option;}));
      const modelOptions=result.models || [],isGemini=provider==="gemini",envPrefix=isGemini?"GEMINI_":"OPENAI_";
      const targets=options.targetPath?[options.targetPath]:(kind==="voice"?["ai.voiceModel","ai.fallbackVoiceModel"]:["ai.model","ai.fallbackModel"]);
      for(const path of targets){const field=document.querySelector(`[data-model-select="${path}"]`);if(field)setModelOptions(field,modelOptions,field.value,field.options[0]?.textContent || "跟随服务端默认");}
      for(const field of document.querySelectorAll("[data-model-config-field]")){
        const key=field.dataset.modelConfigField;
        if(!key.startsWith(envPrefix) || !(kind==="voice"?key.includes("VOICE"):key.includes("TEXT")))continue;
        if(field.tagName==="SELECT")setModelOptions(field,modelOptions,field.value,"当前配置模型");
      }
      if(options.selectId && result.models?.length){const select=$(options.selectId),preferred=options.preferredField?readConfigPath(state.runtimeConfig,options.preferredField):"",found=result.models.find(model=>model.id===preferred) || result.models[0];select.replaceChildren(...result.models.map(model=>{const option=document.createElement("option");option.value=model.id;option.textContent=model.displayName && model.displayName!==model.id?`${model.displayName} · ${model.id}`:model.id;return option;}));select.value=found.id;select.disabled=false;select.dataset.loaded="true";select.dataset.error="false";}
      $("runtime-config-status").textContent=`已读取 ${result.models?.length || 0} 个${kind==="voice"?"语音":"文本"}模型，请在对应下拉框选择。`;
      return result.models || [];
    }catch(error){if(options.selectId){const select=$(options.selectId);select.replaceChildren(new Option("读取失败，请重试",""));select.disabled=true;select.dataset.loaded="false";select.dataset.error="true";}if(!error.stale)$("runtime-config-status").textContent="模型列表读取失败："+error.message;return [];}
    finally{button.disabled=false;button.textContent="读取模型";}
  }
  function valueOrEmpty(value){return value===undefined || value===null?"":String(value);}
  function setModelOptions(select,models,current,emptyLabel){
    const entries=[...models],fallback=Boolean(select.dataset.modelSelect?.includes("fallback")),hasCurrent=Boolean(current) && current!=="__disable_fallback__" && !entries.some(model=>model.id===current);
    select.replaceChildren();
    if(emptyLabel){const option=document.createElement("option");option.value="";option.textContent=emptyLabel;select.append(option);}
    if(fallback)select.append(new Option("禁用兜底","__disable_fallback__"));
    if(hasCurrent){const option=document.createElement("option");option.value=current;option.textContent=`${current} · 当前配置`;select.append(option);}
    for(const model of entries){const option=document.createElement("option");option.value=model.id;option.textContent=model.displayName && model.displayName!==model.id?`${model.displayName} · ${model.id}`:model.id;select.append(option);}
    select.value=current || "";
  }
  async function loadTranslationModels(buttonId,selectId,provider){
    const button=$(buttonId),select=$(selectId);button.disabled=true;button.textContent="读取中…";
    try{
      const result=await api("translation-models",{provider});
      const path=`translationService.${provider}Model`,current=readConfigPath(state.runtimeConfig,path) || select.value;
      setModelOptions(select,result.models || [],current,"请选择翻译模型");
      select.disabled=!result.models?.length;select.dataset.loaded=String(Boolean(result.models?.length));select.dataset.error="false";
      $("runtime-config-status").textContent=result.models?.length?`已读取 ${result.models.length} 个${provider==="zhipu"?"智谱":provider==="groq"?"Groq":"Gemini"}翻译模型，可选择后保存。`:"Google 免费翻译无需选择上游模型。";
    }catch(error){select.replaceChildren(new Option("读取失败，请重试",""));select.disabled=true;select.dataset.loaded="false";select.dataset.error="true";$("runtime-config-status").textContent="翻译模型读取失败："+error.message;}
    finally{button.disabled=false;button.textContent="读取模型";}
  }
  async function saveRuntimeConfigFile(){
    let config;
    try{config=JSON.parse($("runtime-config-json").value);}catch(error){$("runtime-config-status").textContent="JSON 格式错误："+error.message;return;}
    if(!config || typeof config!=="object" || Array.isArray(config)){$("runtime-config-status").textContent="运行配置必须是 JSON 对象。";return;}
    const saveButton=$("runtime-config-save");saveButton.disabled=true;$("runtime-config-status").textContent="正在校验并保存…";
    return task("config",async request=>{
      const result=await request("runtime-config",{config});
      state.runtimeConfigLoaded=true;renderExplicitConfig(result.config || config);$("runtime-config-json").value=JSON.stringify(result.config || config,null,2);
      runtimeConfigStale=Boolean(result.stale);$('runtime-config-health').textContent='';
      $("config-mode").textContent="已保存 · 下一请求生效";$("config-mode").dataset.kind="linked";
      $("runtime-config-status").textContent="已保存。模型、提示词、缓存和备份等热字段会在下一次相关请求使用；旧数据不会自动重算。";
      status("运行配置已保存，下一次相关请求生效。 ");
    },message=>{$("runtime-config-status").textContent="保存失败："+message;}).finally(()=>{saveButton.disabled=false;});
  }
  async function saveRuntimeConfigForm(){
    const config=explicitConfig(),saveButton=$("runtime-config-form-save");saveButton.disabled=true;$("runtime-config-status").textContent="正在校验并保存…";
    return task("config",async request=>{
      const result=await request("runtime-config",{config});
      state.runtimeConfigLoaded=true;renderExplicitConfig(result.config || config);$("runtime-config-json").value=JSON.stringify(result.config || config,null,2);
      runtimeConfigStale=Boolean(result.stale);$('runtime-config-health').textContent='';
      $("config-mode").textContent="已保存 · 下一请求生效";$("config-mode").dataset.kind="linked";
      $("runtime-config-status").textContent="已保存。显式配置会在下一次相关请求使用；未改动字段保持原样。";
      status("显式运行配置已保存，下一次相关请求生效。 ");
    },message=>{$("runtime-config-status").textContent="保存失败："+message;}).finally(()=>{saveButton.disabled=false;});
  }
  async function api(route,body={},signal) {
    const session=state.session, token=state.token;
    if(!token)throw stale();
    const headers={"Content-Type":"application/json",Authorization:"Bearer "+token};
    if(state.captchaId && state.captchaAnswer){headers["X-Admin-Captcha-Id"]=state.captchaId;headers["X-Admin-Captcha-Answer"]=state.captchaAnswer;}
    const response=await fetch("/admin/api/"+route,{method:"POST",headers,body:JSON.stringify(body),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(30000)]):AbortSignal.timeout(30000),credentials:"omit",cache:"no-store"});
    if(session!==state.session)throw stale();
    const data=await response.json();
    if(session!==state.session)throw stale();
    if(data.captchaRequired && data.captcha){state.captchaId=data.captcha.id;$("captcha-question").textContent=data.captcha.question;$("captcha-challenge").hidden=false;$("captcha-answer").value="";$("captcha-answer").focus();}
    if(response.status===401){if(data.captchaRequired)throw Object.assign(new Error(data.error || "请完成安全验证"),{auth:true,captcha:true});logout();throw Object.assign(new Error("管理令牌无效，请重新登录。"),{auth:true});}
    if(!response.ok || !data.ok)throw new Error(data.error || "读取备份失败，请重试。");
    return data;
  }
  async function task(kind,work,onError) {
    const reads=new Set(['accounts','chats','messages','profile']);
    let controller;
    if(reads.has(kind)){readControllers.get(kind)?.abort();controller=new AbortController();readControllers.set(kind,controller);}
    const version=++versions[kind],session=state.session;
    loading.add(kind);if(kind==="messages")updateMessageScrollControl();
    const valid=()=>version===versions[kind] && session===state.session;
    const request=async(route,body)=>{const result=await api(route,body,controller?.signal);if(!valid())throw stale();return result;};
    try {await work(request,valid);}catch(error){if(error.auth)$("login-error").textContent=error.message;else if(!error.stale && valid()){const message=error.message || "读取失败，请重试。";status(message,true);if(onError)onError(message);}}
    finally{if(readControllers.get(kind)===controller)readControllers.delete(kind);if(valid()){loading.delete(kind);updateExportScope();}}
  }
  function clearMessages() {
    messageJumpVersion++;messageJumpBusy=false;$("message-jumps").hidden=true;
    readControllers.get("messages")?.abort();readControllers.get("profile")?.abort();
    versions.messages++;versions.profile++;versions.export++;loading.delete("messages");loading.delete("profile");loading.delete("export");
    state.chat=null;state.messages=[];state.customer=null;state.messageCursor=0;state.messageLatest=false;state.hasMore=false;
    state.profileReady=false;state.messageReady=false;state.messageTotal=0;state.detail=false;state.query="";state.direction="all";messageLoadKey="";
    setMessageFullscreen(false);
    $("workbench").dataset.detail="false";$("selection-label").textContent="尚未选择客户";
    $("profile-error").textContent="";$("profile-retry").hidden=true;$("messages-retry").hidden=true;
    $("conversation-tools").hidden=true;$("more-messages").hidden=true;
    $("profile-placeholder").hidden=false;
    $("reader-title").textContent="选择客户";$("chat-label").textContent="资料与聊天按所属账号对应";$("read-count").textContent="";
    $("owner-id").textContent="—";$("customer-id").textContent="—";$("customer-profile").replaceChildren();
    $("chat-customer-summary").replaceChildren();$("chat-customer-summary").hidden=true;
    $("messages-scroll-toggle").hidden=true;
    $("association-status").textContent="";$("association-status").dataset.kind="";
    $("profile-summary").textContent="";
    $("message-query").value="";$("direction").value="all";renderQuickCustomerOptions();updateExportScope();
    empty("messages","选择客户后查看已备份的正文、译文与资料。");
  }
  function clearChats() {
    readControllers.get("chats")?.abort();
    versions.chats++;state.account=null;state.chats=[];state.chatCursor="";clearMessages();
    $("chat-count").textContent="";$("account-label").textContent="先选择左侧登录账号";$("more-chats").hidden=true;
    $("association-summary").textContent="";
    empty("chats","选择账号后，显示该账号的客户与备份数量。");
  }
  function logout() {
    closePrivateEditor();
    showAuthenticatedNavigation(false);
    for(const controller of readControllers.values())controller.abort();readControllers.clear();
    versions.refresh++;loading.clear();
    state.session++;state.token="";state.captchaId="";state.captchaAnswer="";writeSessionToken("");state.accounts=[];state.accountCursor="";clearChats();$("connections-list").replaceChildren();$("connections-status").textContent="等待连接状态。";$("snapshots-list").replaceChildren();$("snapshots-status").textContent="等待快照状态。";$("snapshots-create").disabled=true;
    state.runtimeConfigLoaded=false;state.runtimeConfig={};state.modelConfigLoaded=false;state.modelConfig={};state.configFormDirty.clear();state.modelConfigDirty.clear();secretStatusLoaded=false;
    runtimeDefaults={};runtimeConfigStale=false;$('runtime-config-health').textContent='';$('model-config-health').textContent='';
    for(const field of document.querySelectorAll("[data-secret-field]"))field.value="";
    $("accounts").replaceChildren();$("console").hidden=true;$("login").hidden=false;$("logout").hidden=true;$("heading-actions").hidden=true;$("token").value="";
    $("login-error").textContent="";$("captcha-challenge").hidden=true;$("captcha-question").textContent="";$("captcha-answer").value="";$("login-button").disabled=false;
    $("account-query").value="";$("chat-query").value="";$("message-query").value="";status("");
    sidebar(false);state.view="customers";setView("customers",false);$("token").focus();
  }
  function renderAccounts() {
    const fragment=document.createDocumentFragment();
    for(const item of state.accounts){
      const card=node("div",undefined,"account-card");
      const button=node("button",undefined,"list-button");button.type="button";button.dataset.account=item.accountId;button.setAttribute("aria-current",String(state.account===item.accountId));
      button.append(node("strong",jid(item.accountId)),node("small",item.accountId),node("span",`${number(item.customerCount)} 份客户资料 · ${number(item.conversationCount)} 个会话 · ${number(item.messageCount)} 条消息`,"list-meta"),node("span","最近备份 "+date(item.lastBackupAt),"list-meta"));
      if(item.privateNote)button.append(node("span","后台备注："+item.privateNote,"account-private-note"));
      const edit=node("button","✎","account-note-edit");edit.type="button";edit.title="编辑账号备注";edit.setAttribute("aria-label","编辑备注 "+jid(item.accountId));edit.addEventListener("click",()=>editPrivate("account",item));
      button.addEventListener("click",()=>selectAccount(item.accountId,{source:"sidebar"}));card.append(button,edit);fragment.append(card);
    }
    $("accounts").replaceChildren(fragment);
    if(!state.accounts.length)empty("accounts","没有匹配的登录账号。备份上传后会自动出现在这里。");
  }
  function renderQuickCustomerOptions(){
    const select=$("quick-customer");if(!select)return;
    select.replaceChildren();
    const placeholder=node("option",state.chat?"切换到其他客户":"先选择客户");placeholder.value="";select.append(placeholder);
    for(const chat of state.chats){
      const fullName=chat.name || "未命名客户",name=fullName.replace(/^演示账号\s*\d+\s*[·•-]\s*/,""),note=String(chat.note || "").trim().replace(/\s+/g," "),displayNote=note.length>42?note.slice(0,42)+"…":note,label=displayNote?displayNote+" · "+jid(chat.chatId):name+" · "+jid(chat.chatId),option=node("option",label);
      option.value=chat.chatId;option.title=displayNote?`联系人备注：${note} · ${chat.chatId}`:`${fullName} · ${chat.chatId}`;option.selected=chat.chatId===state.chat;select.append(option);
    }
    select.value=state.chat || "";
    select.disabled=state.chats.length<2;
  }
  function renderChats() {
    const fragment=document.createDocumentFragment();
    for(const chat of state.chats){
      const button=node("div",undefined,"customer-row");button.dataset.chat=chat.chatId;button.setAttribute("role","button");button.tabIndex=0;button.setAttribute("aria-current",String(state.chat===chat.chatId));
      const identity=node("span",undefined,"customer-cell");
      const note=node("span","联系人备注："+(chat.note || (chat.hasProfile===false?"尚未同步客户资料":"未填写")),"customer-note");
      if(chat.note)note.title=chat.note;
      identity.append(node("strong",(chat.important?"★ ":"")+(chat.name || jid(chat.chatId))),note,node("small",jid(chat.chatId)));
      if(chat.privateProfile?.name || chat.privateProfile?.note)identity.append(node("span","后台私有："+[chat.privateProfile.name,chat.privateProfile.note].filter(Boolean).join(" · "),"customer-note private-note"));
      if(chat.tags?.length){const tags=node("span",undefined,"directory-tags");for(const tag of chat.tags)tags.append(tagChip(tag));identity.append(tags);}
      const business=node("span",chat.stage || "未设置阶段","profile-cell");business.append(node("small",chat.intent || "未设置意向"));
      const relationship=node("span",undefined,"state-cell"),label=node("span",associationLabel(chat.associationStatus),"association-badge");label.dataset.kind=chat.associationStatus || "missing";relationship.append(label);
      if(chat.nameMismatch)relationship.append(node("span","名称有差异 · 按 JID 对应","name-warning"));
      const detailButton=node("button","查看详情","customer-detail-action");detailButton.type="button";detailButton.addEventListener("click",event=>{event.stopPropagation();selectChat(chat,{open:true});});
      button.append(identity,business,relationship,node("span",number(chat.messageCount),"message-cell"),node("span",date(chat.latestUpdatedAt || Math.max(chat.updatedAt || 0,chat.profileUpdatedAt || 0)),"time-cell"),detailButton,node("span",chat.preview || (chat.hasBackup===false?"尚无聊天备份":"暂无正文摘要"),"preview"));
      button.addEventListener("click",()=>selectChat(chat,{open:true}));button.addEventListener("keydown",event=>{if(event.key==="Enter" || event.key===" "){event.preventDefault();selectChat(chat,{open:true});}});fragment.append(button);
    }
    $("chats").replaceChildren(fragment);
    renderQuickCustomerOptions();
    if(!state.chats.length)empty("chats","该账号下没有匹配的客户资料或聊天备份。可清空搜索或调整对应状态。");
  }
  function profile(customer) {
    $("customer-profile").replaceChildren();
    const info=customer.profile || {},dl=node("dl"),technical=node("dl");
    const association=customer.association || {};
    const verified=association.status!==undefined;
    $("association-status").textContent=associationLabel(association.status)+(association.nameMismatch?" · 资料名与聊天名不同，已按相同账号和客户 JID 对应":"");
    $("association-status").dataset.kind=association.status || "missing";
    for(const [label,value] of [["工作空间",association.workspace],["所属账号",customer.accountId],["客户 JID",customer.chatId],["资料键",association.recordKey],
      ["资料名称",association.profileName],["聊天备份名",association.backupName],
      ["资料同步时间",association.profileUpdatedAt?savedDate(association.profileUpdatedAt):""],["资料同步版本",association.profileRevision],
      ["备份更新时间",association.backupUpdatedAt?date(association.backupUpdatedAt):""]])if(value)technical.append(node("dt",label),node("dd",value));
      if(verified && !association.hasProfile)dl.append(node("dt","客户资料"),node("dd",association.profileDeleted?"资料已删除，历史聊天仍保留。":"该账号下尚未同步此客户资料；不会引用其他账号或同名客户的资料。"));
    if(verified && !association.hasBackup)dl.append(node("dt","聊天备份"),node("dd","此客户已同步资料，尚无聊天备份。"));
    for(const [label,value] of [["客户名",info.name || customer.name],["联系人备注",info.note || "未填写联系人备注"],["阶段",info.stage || "未设置"],["意向",info.intent || "未设置"],["来源",info.source || "未设置"],["重点客户",info.important?"是":"否"]]){
      if(value){dl.append(node("dt",label),node("dd",value));}
    }
    const selectedTags=node("dd");
    for(const tag of customer.tags || [])selectedTags.append(tagChip(tag));
    if(!selectedTags.children.length)selectedTags.textContent="暂无已选标签";
    dl.append(node("dt","标签"),selectedTags);
    const available=customer.availableTags || customer.tags || [],catalog=node("dd"),selected=new Set((customer.tags || []).map(tag=>tag.id));
    for(const tag of available)catalog.append(tagChip(tag,selected.has(tag.id)?"已选":"未选"));
    if(!catalog.children.length)catalog.textContent="暂无已同步标签";
    dl.append(node("dt","客户独立标签库"),catalog);
    for(const [label,value] of [["最近联系（插件记录）",savedDate(info.lastContactAt)],["插件记录消息数",savedCount(info.messageCount)],["Docker已备份消息数",savedCount(customer.backupMessageCount)],["插件资料更新时间",savedDate(info.updatedAt)]])dl.append(node("dt",label),node("dd",value));
    const preferences=node("details",undefined,"profile-identity"),settings=node("dl");
    preferences.append(node("summary","客户显示设置（已保存）"));
    for(const [key,label] of Object.entries(displayFields))settings.append(node("dt",label),node("dd",typeof info.displayConfig?.[key]==="boolean"?(info.displayConfig[key]?"开启":"关闭"):"未单独保存"));
    preferences.append(node("p","这些开关控制插件显示；管理台始终展示已保存的资料。实际插件效果还受 Docker 受管配置影响。","hint"),settings);
    const details=node("details",undefined,"profile-identity");details.append(node("summary","关联与同步信息"),technical);
    $("customer-profile").append(dl,node("p","联系时间和插件消息数来自插件记录的已加载会话，不代表全部历史；Docker备份条数单独统计。","hint stats-hint"),preferences,details);$("profile-summary").textContent=verified?associationLabel(association.status):(info.note?"含备注":"资料状态未返回");
    const privateSection=node("section",undefined,"private-profile"),heading=node("div",undefined,"private-profile-heading"),edit=node("button","编辑私有资料","secondary");
    edit.type="button";edit.id="edit-customer-private";edit.addEventListener("click",()=>editPrivate("customer",customer));
    heading.append(node("h4","后台私有客户资料"),edit);privateSection.append(heading,node("p","仅管理后台可见，不同步到插件。","private-hint"));
    const data=customer.adminPrivate?.value || {},privateFields=node("dl");
    for(const [key,label] of [["name","客户姓名"],["phone","联系电话"],["note","后台客户备注"],["stage","阶段"],["intent","意向"],["source","来源"],["tags","标签"]])if(data[key])privateFields.append(node("dt",label),node("dd",data[key]));
    if(data.important)privateFields.append(node("dt","重点客户"),node("dd","是"));
    if(!privateFields.children.length)privateSection.append(node("p","尚未填写后台私有资料。","hint"));else privateSection.append(privateFields);
    $("customer-profile").prepend(privateSection);
    $("profile-error").textContent="";$("profile-retry").hidden=true;state.profileReady=true;updateExportScope();
  }
  function appendMessages(messages,target=$("messages"),historical=false) {
    const fragment=document.createDocumentFragment();
    for(const message of messages) {
      const article=node("article",undefined,"message "+(["incoming","outgoing"].includes(message.direction)?message.direction:"unknown"));
      article.dataset.messageId=message.id;
      const header=node("header");header.append(node("strong",({incoming:"对方",outgoing:"我方",unknown:"方向未识别"}[message.direction] || "方向未识别")+(message.sender?" · "+message.sender:"")),node("time",message.time || "未备份时间"));article.append(header);
      if(message.isRevoked)article.append(node("span","已撤回消息 · 已备份正文仍保留","revoked"));
      article.append(node("div",message.text || "（未备份正文或正文为空）","body"));
      const detail=node("details"),dl=node("dl");detail.append(node("summary","补充信息 · 引用 / AI / 附件"));
      const translations=[...(message.translations || []).map(t=>`${t.label || "译文"}：${t.text || ""}`)];
      if(message.translationText && !(message.translations || []).some(t=>t.text===message.translationText))translations.push(message.translationText);
      for(const [label,value] of [["输入原文",message.originalText],["译文",translations.join("\n")]])if(value){const block=node("div",undefined,"message-translation");block.append(node("span",label),node("div",value));article.append(block);}
      const values=[["引用",message.quote],["语境 / AI 分析",message.contextNote],["回复建议",message.replySuggestion],["操作人 / 状态",[message.operator,message.status].filter(Boolean).join(" · ")]];
      for(const [label,value] of values)if(value)dl.append(node("dt",label),node("dd",value));
      for(const attachment of message.attachments || []){
        const dd=node("dd");const label=attachment.name || attachment.type || "附件";
        try {const url=new URL(attachment.url);if(!["http:","https:"].includes(url.protocol))throw Error();const link=node("a",label+" · "+url.href);link.href=url.href;link.target="_blank";link.rel="noreferrer noopener";dd.append(link);}catch{dd.textContent=label+" · 链接未保存或为临时链接";}
        dl.append(node("dt","附件链接"),dd);
      }
      if(dl.children.length){detail.append(dl);article.append(detail);}
      if(!historical && message.historyCount){
        const history=node("details",undefined,"message-history"),summary=node("summary",`修改前版本（${message.historyCount}）`),list=node("div"),more=node("button","读取历史版本","secondary");
        more.type="button";history.append(summary,node("p","网页修改、撤回不会删除此前已备份的版本；以下为服务器收到的历史快照。","hint"),list,more);
        const accountId=state.account,chatId=state.chat;let cursor=0,busy=false,loaded=false;
        const load=async()=>{
          if(busy)return;busy=true;more.disabled=true;more.textContent="正在读取…";
          try{
            const result=await api("message-history",{accountId,chatId,messageId:message.id,after:cursor});
            if(state.account!==accountId || state.chat!==chatId || !article.isConnected)return;
            for(const version of result.versions){
              list.append(node("p","历史采集时间 · "+date(version.capturedAt),"hint"));
              appendMessages([version.message],list,true);
            }
            cursor=result.cursor;loaded=true;more.hidden=!result.hasMore;more.textContent="加载更多历史版本";
          }catch(error){if(!error.stale){more.textContent="重试读取历史版本";status(error.message,true);}}
          finally{busy=false;more.disabled=false;}
        };
        more.addEventListener("click",load);history.addEventListener("toggle",()=>{if(history.open && !loaded)load();});article.append(history);
      }
      article.append(node("footer","消息 ID · "+message.id));fragment.append(article);
    }
    target.append(fragment);
  }
  async function loadAccounts(more=false,preserve=false,options={}) {
    const previousAccount=preserve?state.account:null;
    const previousChat=preserve?state.chat:null;
    const previousDetail=state.detail;
    const selectionVersion=versions.chats;
    const messageVersion=versions.messages;
    const previousFilters={query:state.chatQuery,kind:state.customerKind,messageQuery:state.query,direction:state.direction,chatLength:state.chats.length,messageLength:options.messageLength || state.messages.length};
    const targetLength=preserve?Math.max(100,state.accounts.length):100;
    if(!more && !preserve){clearChats();state.accounts=[];state.accountCursor="";$("more-accounts").hidden=true;state.accountQuery=$("account-query").value.trim();empty("accounts","正在读取登录账号…");}
    $("accounts-retry").hidden=true;
    return task("accounts",async(request,valid)=>{
      status("正在读取账号目录…");
      let result,cursor=more?state.accountCursor:"";
      const collected=more?[...state.accounts]:[];
      do {
        result=await request("accounts",{query:state.accountQuery,after:cursor});
        if(result.hasMore && (!result.cursor || result.cursor<=cursor))throw new Error("账号分页未推进，请重试。");
        const seen=new Set(collected.map(a=>a.accountId));
        collected.push(...result.accounts.filter(a=>!seen.has(a.accountId)));cursor=result.cursor;
      }while(!more && result.hasMore && (collected.length<targetLength || (previousAccount && !collected.some(a=>a.accountId===previousAccount) && result.cursor<previousAccount)));
      state.accounts=collected;state.accountCursor=cursor;
      $("account-count").textContent=result.total;$("more-accounts").hidden=!result.hasMore;renderAccounts();
      if(!more && state.accounts.length && valid()){
        if(preserve && (versions.chats!==selectionVersion || versions.messages!==messageVersion)){status("账号列表已刷新，保留刷新期间选择的客户范围。");return;}
        const selected=state.accounts.find(a=>a.accountId===previousAccount) || state.accounts[0];
        await selectAccount(selected.accountId,{preserve:selected.accountId===previousAccount,chatId:previousChat,detail:previousDetail,filters:previousFilters});
      }else {if(!more && !state.accounts.length && preserve)clearChats();status(`已列出 ${state.accounts.length} / ${result.total} 个登录账号。`);}
    },message=>{if(!state.accounts.length)empty("accounts","账号读取失败："+message);$("accounts-retry").hidden=false;});
  }
  async function selectAccount(accountId,options={}) {
    const query=options.filters?.query ?? $("chat-query").value,kind=options.filters?.kind ?? $("customer-kind").value;
    const messageQuery=options.filters?.messageQuery ?? $("message-query").value,direction=options.filters?.direction ?? $("direction").value;
    if(options.source==="sidebar" && state.view==="messages"){state.detail=false;setView("customers");}
    if(!options.preserve || state.account!==accountId)clearChats();state.account=accountId;
    $("chat-query").value=options.preserve?query:"";$("customer-kind").value=options.preserve?kind:"all";
    state.chatQuery=$("chat-query").value;state.customerKind=$("customer-kind").value;
    $("account-label").textContent=jid(accountId);$("account-toggle").textContent="账号 "+jid(accountId)+" · 切换 / 功能菜单";
    renderAccounts();sidebar(false);
    return loadChats(false,{chatId:options.chatId,detail:options.detail,chatLength:options.filters?.chatLength,messageLength:options.filters?.messageLength,messageQuery:options.preserve?messageQuery:"",direction:options.preserve?direction:"all"});
  }
  async function loadChats(more=false,options={}) {
    if(!state.account){status("请先选择登录账号。");return;}
    const accountId=state.account;
    const selected=options.chatId || state.chat;
    const previousDetail=options.detail ?? state.detail;
    const selectionVersion=versions.messages;
    const targetLength=options.chatId?Math.max(100,options.chatLength || state.chats.length):100;
    if(!more){if(!options.chatId){clearMessages();state.chats=[];state.chatCursor="";$("more-chats").hidden=true;empty("chats","正在读取客户目录…");}state.chatQuery=$("chat-query").value.trim();state.customerKind=$("customer-kind").value;}
    $("chats-retry").hidden=true;
    return task("chats",async(request,valid)=>{
      status("正在读取 "+jid(accountId)+" 的客户目录…");
      let result,cursor=more?state.chatCursor:"";
      const collected=more?[...state.chats]:[];
      do {
        result=await request("customers",{accountId,query:state.chatQuery,kind:state.customerKind,after:cursor});
        if(state.account!==accountId)throw stale();
        if(result.hasMore && (!result.cursor || result.cursor<=cursor))throw new Error("客户分页未推进，请重试。");
        const seen=new Set(collected.map(c=>c.chatId));
        collected.push(...result.customers.filter(c=>!seen.has(c.chatId)));cursor=result.cursor;
      }while(!more && result.hasMore && (collected.length<targetLength || (options.chatId && !collected.some(c=>c.chatId===options.chatId) && result.cursor<options.chatId)));
      state.chats=collected;state.chatCursor=cursor;
      const summary=result.summary || {};
      $("association-summary").textContent=`本账号：已对应 ${number(summary.linked)} · 仅资料 ${number(summary.profileOnly)} · 仅聊天 ${number(summary.backupOnly)} · 已删除资料且保留聊天 ${number(summary.profileDeleted)} · 名称差异 ${number(summary.nameMismatch)}`;
      $("chat-count").textContent=result.total;$("more-chats").hidden=!result.hasMore;
      $("list-progress").textContent=`已显示 ${state.chats.length} / ${result.total} 位客户`;renderChats();
      status(`当前账号 ${jid(accountId)} · 共 ${result.total} 位匹配客户。`);
      if(!more && state.chats.length && valid()){
        if(options.chatId && versions.messages!==selectionVersion){status("客户目录已刷新，保留刷新期间选择的客户。");return;}
        const chat=state.chats.find(c=>c.chatId===selected) || state.chats[0];
        await selectChat(chat,{open:chat.chatId===selected?(options.chatId?state.detail:previousDetail):false,messageLength:chat.chatId===selected?options.messageLength:0,messageQuery:options.messageQuery,direction:options.direction});
      }else if(!more && !state.chats.length)clearMessages();
    },message=>{if(!state.chats.length)empty("chats","客户读取失败："+message);$("chats-retry").hidden=false;});
  }
  async function loadProfile() {
    if(!state.account || !state.chat)return;
    const accountId=state.account,chatId=state.chat;
    $("profile-error").textContent="";$("profile-retry").hidden=true;
    if(!state.profileReady)empty("customer-profile","正在读取客户资料…");
    return task("profile",async request=>{
      const result=await request("customer",{accountId,chatId});
      if(!result.customer)throw new Error("客户资料接口未返回数据，请更新服务后重试。");
      if(state.account!==accountId || state.chat!==chatId)throw stale();
      state.customer=result.customer;profile(result.customer);renderChatCustomerSummary(result.customer);
    },message=>{$("profile-error").textContent=message;$("profile-retry").hidden=false;if(!state.profileReady)empty("customer-profile","客户资料暂未读取成功。");});
  }
  async function selectChat(chat,options={}) {
    clearMessages();state.chat=chat.chatId;
    state.messageLatest=state.view==="messages" || options.latest===true;
    $("message-query").value=options.messageQuery || "";$("direction").value=options.direction || "all";
    $("reader-title").textContent=chat.name || jid(chat.chatId);$("chat-label").textContent=jid(chat.chatId);
    $("selection-label").textContent="当前客户 · "+(chat.name || jid(chat.chatId));
    $("owner-id").textContent=state.account;$("customer-id").textContent=chat.chatId;
    $("conversation-tools").hidden=false;$("profile-placeholder").hidden=true;
    state.detail=!!options.open;setView(state.view,false);renderChats();
    await Promise.allSettled([loadProfile(),loadMessages(false,{targetCount:options.messageLength})]);
  }
  async function loadMessages(more=false,options={}) {
    if(!state.account || !state.chat){status("请先选择客户。");return;}
    if(more && loading.has("messages"))return;
    const accountId=state.account,chatId=state.chat;
    const nextQuery=more?state.query:$("message-query").value.trim(),nextDirection=more?state.direction:$("direction").value;
    const nextKey=`${state.session}|${accountId}|${chatId}|${nextQuery}|${nextDirection}|${state.messageLatest}`;
    if(!more && messageLoadKey===nextKey && loading.has("messages"))return;
    if(!more){messageJumpVersion++;messageJumpBusy=false;}
    if(!more){state.query=$("message-query").value.trim();state.direction=$("direction").value;versions.export++;loading.delete("export");state.messages=[];state.messageCursor=0;state.hasMore=false;state.messageReady=false;state.messageTotal=0;$("more-messages").hidden=true;$("read-count").textContent="";empty("messages","正在读取当前筛选范围…");}
    $("messages-retry").hidden=true;updateExportScope();
    const query=state.query,direction=state.direction;messageLoadKey=nextKey;
    return task("messages",async request=>{
      let cursor=more?state.messageCursor:0,result;
      const latest=state.messageLatest;
      const collected=[];
      do{
        result=await request("messages",{accountId,chatId,query,direction,after:cursor,latest});
        if(result.hasMore && result.cursor===cursor)throw new Error("消息分页未推进，请重试。");
        const seen=new Set(collected.map(m=>m.id)),page=result.messages.filter(m=>!seen.has(m.id));if(latest)collected.unshift(...page);else collected.push(...page);cursor=result.cursor;
      }while(!more && result.hasMore && collected.length<Math.max(100,options.targetCount || 0));
      if(state.account!==accountId || state.chat!==chatId)throw stale();
      if(result.hasMore && result.cursor===state.messageCursor)throw new Error("消息分页未推进，请重试。");
      if(!more)$("messages").replaceChildren();
      const seen=new Set(state.messages.map(m=>m.id)),added=collected.filter(m=>!seen.has(m.id));
      const previousMessageHeight=latest && more ? $("messages").scrollHeight : 0,previousMessageTop=latest && more ? $("messages").scrollTop : 0;
      if(latest && more){state.messages=[...added,...state.messages];$("messages").replaceChildren();appendMessages(state.messages);}else{state.messages.push(...added);appendMessages(added);}
      state.messageCursor=result.cursor;state.hasMore=result.hasMore;state.messageTotal=result.total;state.messageReady=true;
      // 兼容已有消息响应，但独立资料请求成功后不再用聊天响应覆盖资料。
      if(!state.profileReady && result.customer){state.customer=result.customer;profile(result.customer);}
      if(!state.messages.length)empty("messages",result.customer?.association?.hasBackup===false?"此客户尚无聊天备份，客户资料可独立查看和导出。":"没有匹配的已备份消息。可清空关键词或调整收发方向。");
      $("more-messages").hidden=!result.hasMore;$("more-messages").textContent=latest?"加载更早消息":"加载后续消息";$("read-count").textContent=`${number(state.messages.length)} / ${number(result.total)} 条`;
      status(`账号 ${jid(accountId)} · 客户 ${jid(chatId)} · 已读取 ${state.messages.length} / ${result.total} 条消息。`);
      updateExportScope();updateMessageScrollControl();
      if(latest && more)await afterMessageLayout(()=>{$("messages").scrollTop=previousMessageTop+($("messages").scrollHeight-previousMessageHeight);updateMessageScrollControl();});
      else if(!more && latest)await afterMessageLayout(()=>{$("messages").scrollTop=$("messages").scrollHeight;updateMessageScrollControl();});
    },message=>{if(!more)empty("messages","消息读取失败："+message);$("messages-retry").hidden=false;}).finally(updateMessageScrollControl);
  }
  function exportData(messages,selected,identity) {
    const output={schemaVersion:1,messageCount:messages.length,messages:messages.map(message=>{
      const result={};
      const map={text:["text"],sender:["sender","direction"],time:["time"],quote:["quote"],status:["operator","status","isRevoked"],original:["originalText"],translations:["translations","translationText"],context:["contextNote"],reply:["replySuggestion"],attachments:["attachments"],session:["id"]};
      for(const [field,keys] of Object.entries(map))if(selected.has(field))for(const key of keys)if(message[key]!==undefined)result[key]=message[key];
      return result;
    })};
    if(selected.has("session"))Object.assign(output,{workspace:identity.workspace,ownerAccountId:identity.accountId,contact:{name:identity.name,account:identity.chatId},exportedAt:new Date().toISOString(),filters:{query:identity.query,direction:identity.direction},scope:"server-backup"});
    return output;
  }
  function textExport(data) {
    const lines=[];
    if(data.ownerAccountId)lines.push("所属登录账号："+data.ownerAccountId,"客户："+data.contact.name,"客户 JID："+data.contact.account,"范围：服务器已备份消息 / "+data.messageCount+" 条","");
    for(const message of data.messages){
      for(const [key,label] of [["time","时间"],["sender","发送人"],["direction","方向"],["text","正文"],["originalText","原文"],["translationText","译文"],["quote","引用"],["operator","操作人"],["status","状态"],["isRevoked","已撤回"],["contextNote","AI 分析"],["replySuggestion","回复建议"],["id","消息 ID"]])if(message[key]!==undefined)lines.push(label+"："+message[key]);
      for(const item of message.translations || [])lines.push((item.label || "译文")+"："+item.text);
      for(const item of message.attachments || [])lines.push("附件："+(item.name || item.type || "")+" "+(item.url || ""));
      lines.push("");
    }
    return lines.join("\n");
  }
  function saveFile(content,format,label,includeIdentity=true){
    const blob=new Blob([format==="txt"?"\uFEFF"+content:content],{type:format==="json"?"application/json;charset=utf-8":"text/plain;charset=utf-8"}),url=URL.createObjectURL(blob),link=node("a");
    const identity=includeIdentity?`${state.account.split("@")[0]}-${state.chat.split("@")[0]}-`:"";
    link.href=url;link.download=`niuniu-${label}-${identity}${Date.now()}.${format}`;
    document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
  function downloadProfile(format){
    if(!state.profileReady || !state.customer){status("请先读取客户资料。",true);return;}
    const selected=new Set([...document.querySelectorAll("[data-profile-field]:checked")].map(input=>input.value));
    if(!selected.size){status("请至少选择一个客户资料字段。",true);return;}
    const customer=state.customer,output={schemaVersion:1,scope:"server-customer-profile",profile:{}};
    for(const key of ["name","stage","intent","source","note","important"])if(selected.has(key) && customer.profile?.[key]!==undefined)output.profile[key]=customer.profile[key];
    if(selected.has("stats")){
      for(const key of ["lastContactAt","messageCount","updatedAt"])if(customer.profile?.[key]!==undefined)output.profile[key]=customer.profile[key];
      if(customer.backupMessageCount!==undefined)output.backupMessageCount=customer.backupMessageCount;
    }
    if(selected.has("displayConfig"))output.profile.displayConfig=Object.fromEntries(Object.keys(displayFields).filter(key=>typeof customer.profile?.displayConfig?.[key]==="boolean").map(key=>[key,customer.profile.displayConfig[key]]));
    if(selected.has("tags")){
      const sanitize=tag=>{
        const result={};
        for(const key of ["name","color","order","custom",...(selected.has("identity")?["id","customerKey","customerJid"]:[])])if(tag[key]!==undefined)result[key]=tag[key];
        return result;
      };
      output.tags=(customer.tags || []).map(sanitize);output.tagCatalog=(customer.availableTags || customer.tags || []).map(sanitize);
      if(selected.has("identity"))output.profile.tagIds=(customer.tags || []).map(tag=>tag.id);
    }
    if(selected.has("identity")){
      const association={};
      for(const key of ["status","hasProfile","hasBackup","profileDeleted","nameMismatch","recordKey","profileRevision","profileUpdatedAt","backupUpdatedAt"])if(customer.association?.[key]!==undefined)association[key]=customer.association[key];
      if(selected.has("name") && customer.profile?.nameKey!==undefined)output.profile.nameKey=customer.profile.nameKey;
      Object.assign(output,{workspace:$("workspace").textContent,ownerAccountId:state.account,customerJid:state.chat,association,exportedAt:new Date().toISOString()});
    }
    const lines=[];
    if(selected.has("identity"))lines.push("所属登录账号："+state.account,"客户 JID："+state.chat,"关联状态："+associationLabel(customer.association?.status));
    for(const [key,value] of Object.entries(output.profile)){
      if(key==="nameKey" || key==="tagIds")continue;
      if(key==="displayConfig"){
        lines.push("客户显示设置：");
        if(!Object.keys(value).length)lines.push("  未单独保存");
        for(const [field,enabled] of Object.entries(value))lines.push("  "+displayFields[field]+"："+(enabled?"开启":"关闭"));
      }else if(["lastContactAt","updatedAt"].includes(key))lines.push((key==="lastContactAt"?"最近联系（插件记录）":"插件资料更新时间")+"："+savedDate(value));
      else if(key==="messageCount")lines.push("插件记录消息数："+savedCount(value));
      else lines.push(profileFields[key]+"："+(key==="important"?(value?"是":"否"):value));
    }
    if(output.backupMessageCount!==undefined)lines.push("Docker已备份消息数："+savedCount(output.backupMessageCount));
    if(output.tags)lines.push("标签："+output.tags.map(tag=>tag.name || tag.id).join("、"));
    if(output.tagCatalog){
      lines.push("客户独立标签库（按保存顺序）：");
      for(const [index,tag] of (customer.availableTags || customer.tags || []).entries())lines.push("  "+(index+1)+". "+(tag.name || (selected.has("identity")?tag.id:"未命名标签"))+" · "+(customer.tags?.some(item=>item.id===tag.id)?"已选":"未选")+" · 颜色 "+(tag.color || "未保存")+" · 排序 "+(tag.order ?? "未保存")+(selected.has("identity")?" · 标签ID "+tag.id:""));
    }
    saveFile(format==="json"?JSON.stringify(output,null,2):lines.join("\n"),format,"profile",selected.has("identity"));status("已导出当前客户资料，格式 "+format.toUpperCase()+"。");
  }
  async function download(format) {
    if(!state.chat || !state.customer){status("请先读取客户会话。",true);return;}
    if(loading.has("messages") || loading.has("export") || !state.messageReady){status("请等待当前消息读取完成后导出。",true);return;}
    const selected=new Set([...document.querySelectorAll("[data-export-field]:checked")].map(input=>input.value));
    if(!selected.size){status("请至少选择一个导出字段。",true);return;}
    const identity={accountId:state.account,chatId:state.chat,name:state.customer.name,query:state.query,direction:state.direction,workspace:$("workspace").textContent};
    const all=$("export-all").checked;
    $("export-txt").disabled=true;$("export-json").disabled=true;
    return task("export",async(request,valid)=>{
      try {
        let messages=state.messages;
        if(all){
          const collected=new Map();let cursor=0,hasMore=true;
          while(hasMore){
            status(`正在准备导出：已读取 ${collected.size} 条消息…`);
            const result=await request("messages",{accountId:identity.accountId,chatId:identity.chatId,query:identity.query,direction:identity.direction,after:cursor});
            if(result.hasMore && result.cursor<=cursor)throw new Error("远程分页未推进，请重新读取会话。");
            for(const message of result.messages)collected.set(message.id,message);
            cursor=result.cursor;hasMore=result.hasMore;
            if(hasMore && collected.size>=50000)throw new Error("匹配消息超过 50,000 条，请用关键词或收发方向缩小导出范围。本次未生成不完整文件。");
          }
          messages=[...collected.values()];
        }
        if(!valid())throw stale();
        if(!messages.length)throw new Error("当前范围没有可导出的消息。");
        const data=exportData(messages,selected,identity),content=format==="json"?JSON.stringify(data,null,2):"\uFEFF"+textExport(data);
        const blob=new Blob([content],{type:format==="json"?"application/json;charset=utf-8":"text/plain;charset=utf-8"}),url=URL.createObjectURL(blob),link=node("a");
        const identityPart=selected.has("session")?`${identity.accountId.split("@")[0]}-${identity.chatId.split("@")[0]}-`:"";
        link.href=url;link.download=`niuniu-${identityPart}${Date.now()}.${format}`;
        document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
        status(`已导出 ${messages.length} 条消息，格式 ${format.toUpperCase()}。`);
      } finally {if(valid()){$("export-txt").disabled=false;$("export-json").disabled=false;}}
    });
  }
  async function refresh(preserve=true,options={}) {
    if(loading.has("refresh"))return;
    const session=state.session,version=++versions.refresh;loading.add("refresh");$("refresh").disabled=true;
    try {
      const overview=await api("overview");if(session!==state.session)throw stale();
      $("workspace").textContent=overview.workspace;$("stat-accounts").textContent=number(overview.accountCount);$("stat-customers").textContent=number(overview.customerCount);$("stat-chats").textContent=number(overview.conversationCount);$("stat-messages").textContent=number(overview.messageCount);$("last-backup").textContent=date(overview.lastBackupAt);
      await loadAccounts(false,preserve,options);
      if(["accounts-retry","chats-retry","profile-retry","messages-retry"].every(id=>$(id).hidden))overviewStamp=stamp(overview);
    }catch(error){if(!error.stale){if(error.auth)$("login-error").textContent=error.message;else status(error.message,true);}}
    finally{if(version===versions.refresh || !state.token){loading.delete("refresh");$("refresh").disabled=false;}}
  }
  function canApplyAutomaticUpdate(){
    return !privateEdit && !["INPUT","TEXTAREA","SELECT"].includes(document.activeElement?.tagName)
      && $("account-query").value.trim()===state.accountQuery && $("chat-query").value.trim()===state.chatQuery
      && $("customer-kind").value===state.customerKind && $("message-query").value.trim()===state.query && $("direction").value===state.direction;
  }
  async function pollUpdates(){
    if(state.view==="config" && !document.hidden){loadConnectionReports();loadSnapshotStatus();}
    if(!state.token || !$("auto-refresh").checked || document.hidden || polling || loading.size)return;
    if(state.view==="messages" || (state.view==="customers" && state.messageReady)){
      $("auto-refresh-status").textContent="聊天记录保持当前阅读位置；点击“刷新数据”加载新消息。";
      return;
    }
    polling=true;
    const session=state.session,account=state.account,chat=state.chat,scopeVersion=versions.messages;
    try{
      const overview=await api("overview");
      if(!$("auto-refresh").checked || document.hidden || session!==state.session || account!==state.account || chat!==state.chat || scopeVersion!==versions.messages)return;
      $("auto-refresh-status").dataset.error="false";
      if(stamp(overview)===overviewStamp){$("auto-refresh-status").textContent="每5秒自动检查 · 最近检查 "+new Date().toLocaleTimeString("zh-CN",{hour12:false});return;}
      if(state.view==="export"){$("auto-refresh-status").textContent="服务器有新数据；导出页保留当前快照，点击“刷新数据”后应用。";return;}
      if(!canApplyAutomaticUpdate() || loading.size){$("auto-refresh-status").textContent="服务器有更新；筛选编辑期间暂停应用，提交或重置后自动更新。";return;}
      const positions=Object.fromEntries(["accounts","chats","messages","customer-profile","reader"].map(id=>[id,$(id).scrollTop]));
      const previousDetails=[...$("customer-profile").querySelectorAll("details")];
      const follow=state.view==="messages" && !state.hasMore && $("messages").scrollHeight-$("messages").clientHeight-$("messages").scrollTop<32;
      await refresh(true,{messageLength:state.messages.length+(follow?100:0)});
      if(session!==state.session || account!==state.account || chat!==state.chat)return;
      for(const [id,top] of Object.entries(positions))$(id).scrollTop=top;
      const openDetails=previousDetails.filter(el=>el.open).map(el=>el.querySelector("summary")?.textContent);
      for(const el of $("customer-profile").querySelectorAll("details"))el.open=openDetails.includes(el.querySelector("summary")?.textContent);
      if(follow)$("messages").scrollTop=$("messages").scrollHeight;
      $("auto-refresh-status").textContent=stamp(overview)===overviewStamp?"数据已自动更新 · "+new Date().toLocaleTimeString("zh-CN",{hour12:false}):"自动读取未完成，5秒后重试；当前已读取内容保留。";
    }catch(error){if(!error.stale && session===state.session){$("auto-refresh-status").textContent=error.auth?"管理令牌已失效，请重新登录。":"自动更新暂不可用，5秒后重试。";$("auto-refresh-status").dataset.error="true";}}
    finally{polling=false;}
  }
  async function resumeSession(){
    if(!state.token)return;
    $("login-button").disabled=true;
    state.session++;
    try{
      await api("overview");
      $("login").hidden=true;$("console").hidden=false;$("logout").hidden=false;$("heading-actions").hidden=false;
      showAuthenticatedNavigation(true);
      setView(location.hash.slice(1),false);await refresh(false);
    }catch(error){
      state.token="";writeSessionToken("");$("login-error").textContent="当前会话已失效，请重新输入访问令牌。";
    }finally{$("login-button").disabled=false;}
  }
  $("login-form").addEventListener("submit",async event=>{
    event.preventDefault();$("login-button").disabled=true;$("login-error").textContent="";
    state.session++;state.token=$("token").value.trim();
    state.captchaAnswer=$("captcha-answer").value.trim();
    try {
      await api("overview");writeSessionToken(state.token);$("token").value="";$("login").hidden=true;$("console").hidden=false;$("logout").hidden=false;$("heading-actions").hidden=false;
      showAuthenticatedNavigation(true);
      setView(location.hash.slice(1),false);await refresh(false);
    }catch(error){state.token="";writeSessionToken("");$("login-error").textContent=error.message || "连接失败，请重试。";}
    finally{$("login-button").disabled=false;}
  });
  for(const [form,handler] of [["account-form",()=>loadAccounts()],["chat-form",()=>loadChats()],["message-form",()=>loadMessages()]])$(form).addEventListener("submit",event=>{event.preventDefault();handler();});
  $("logout").addEventListener("click",logout);$("refresh").addEventListener("click",()=>refresh(true));
  $("private-editor-form").addEventListener("submit",savePrivate);
  $("private-editor-cancel").addEventListener("click",closePrivateEditor);
  $("private-editor").addEventListener("cancel",event=>{event.preventDefault();closePrivateEditor();});
  $("config-form-mode").addEventListener("click",()=>switchConfigMode("form"));$("config-file-mode").addEventListener("click",()=>switchConfigMode("file"));
  $("runtime-config-form").addEventListener("input",markConfigFieldDirty);$("runtime-config-form").addEventListener("change",markConfigFieldDirty);
  $("runtime-config-form").addEventListener("input",markModelConfigDirty);$("runtime-config-form").addEventListener("change",markModelConfigDirty);
  $("connections-reload").addEventListener("click",loadConnectionReports);
  $("snapshots-reload").addEventListener("click",()=>loadSnapshotStatus());
  $("snapshots-create").addEventListener("click",()=>loadSnapshotStatus(true));
  $("runtime-config-form-reload").addEventListener("click",()=>loadRuntimeConfig(true));$("runtime-config-form-save").addEventListener("click",saveRuntimeConfigForm);
  $("model-config-reload").addEventListener("click",()=>loadModelConfig(true));$("model-config-save").addEventListener("click",saveModelConfigForm);
  $("load-text-models").addEventListener("click",()=>loadAvailableModels("text"));$("load-voice-models").addEventListener("click",()=>loadAvailableModels("voice"));
  document.querySelectorAll("[data-load-model-kind]").forEach(button=>button.addEventListener("click",()=>{const field=button.closest(".config-input-row")?.querySelector("[data-model-select]");loadAvailableModels(button.dataset.loadModelKind,"",{button,targetPath:field?.dataset.modelSelect});}));
  $("load-text-models-file").addEventListener("click",()=>loadAvailableModels("text","load-text-models-file"));$("load-voice-models-file").addEventListener("click",()=>loadAvailableModels("voice","load-voice-models-file"));
  $("load-translation-models").addEventListener("click",()=>loadTranslationModels("load-translation-models","translation-gemini-model","gemini"));
  $("load-groq-translation-models").addEventListener("click",()=>loadTranslationModels("load-groq-translation-models","translation-groq-model","groq"));
  $("load-zhipu-translation-models").addEventListener("click",()=>loadTranslationModels("load-zhipu-translation-models","translation-zhipu-model","zhipu"));
  $("runtime-config-reload").addEventListener("click",()=>loadRuntimeConfig(true));
  $("secret-config-reload").addEventListener("click",()=>loadSecretStatus());
  $("secret-config-save").addEventListener("click",saveSecrets);
  $("proxy-enabled").addEventListener("change",event=>{void saveProxyEnabled(event.target.checked);});
  $("runtime-config-format").addEventListener("click",()=>{try{$("runtime-config-json").value=JSON.stringify(JSON.parse($("runtime-config-json").value),null,2);$("runtime-config-status").textContent="已格式化，尚未保存。";}catch(error){$("runtime-config-status").textContent="JSON 格式错误："+error.message;}});
  $("runtime-config-save").addEventListener("click",saveRuntimeConfigFile);
  for(const direction of ['outgoing','incoming'])$('translation-test-'+direction).addEventListener('click',async()=>{
    const button=$('translation-test-'+direction),output=$('translation-test-result');button.disabled=true;output.textContent='正在测试已保存的翻译配置…';
    try{const result=await api('translation-test',{direction});output.textContent='成功（'+result.durationMs+' ms）：'+result.text;}
    catch(error){if(!error.stale)output.textContent='测试失败：'+error.message;}
    finally{button.disabled=false;}
  });
  $('runtime-config-defaults').addEventListener('click',saveMissingDefaults);
  $("model-config-file-reload").addEventListener("click",()=>loadModelConfig(true));
  $("model-config-file-format").addEventListener("click",()=>{try{$("model-config-json").value=JSON.stringify(JSON.parse($("model-config-json").value),null,2);$("runtime-config-status").textContent="模型 JSON 已格式化，尚未保存。";}catch(error){$("runtime-config-status").textContent="模型 JSON 格式错误："+error.message;}});
  $("model-config-file-save").addEventListener("click",saveModelConfigJson);
  setupConfigLanguages();switchConfigMode("form");
  $("auto-refresh").addEventListener("change",()=>{$("auto-refresh-status").textContent=$("auto-refresh").checked?"已开启每5秒自动检查。":"自动更新已关闭，可手动刷新。";});
  setInterval(pollUpdates,5000);
  document.addEventListener("visibilitychange",()=>{if(!document.hidden)pollUpdates();});
  $("more-accounts").addEventListener("click",()=>loadAccounts(true));$("more-chats").addEventListener("click",()=>loadChats(true));$("more-messages").addEventListener("click",()=>loadMessages(true));
  $("export-txt").addEventListener("click",()=>download("txt"));$("export-json").addEventListener("click",()=>download("json"));
  $("customer-kind").addEventListener("change",()=>loadChats());
  $("account-toggle").addEventListener("click",()=>sidebar($("accounts-panel").dataset.open!=="true"));
  function navigateView(view,write=true){state.detail=false;if(view==="messages")openView(view,write);else setView(view,write);}
  document.addEventListener("click",event=>{const link=event.target?.closest?.(".top-nav [data-view]");if(!link)return;event.preventDefault();navigateView(link.dataset.view);});
  window.addEventListener("popstate",()=>navigateView(location.hash.slice(1),false));
  window.addEventListener("hashchange",()=>{if(location.hash!=="#"+state.view)navigateView(location.hash.slice(1),false);});
  $("close-detail").addEventListener("click",()=>{state.detail=false;setView("customers");const button=[...$("chats").querySelectorAll("[data-chat]")].find(b=>b.dataset.chat===state.chat);button?.focus();});
  document.addEventListener("keydown",event=>{if(event.key==="Escape"){if(privateEdit){closePrivateEditor();event.preventDefault();return;}sidebar(false);if(document.body.classList.contains("message-fullscreen")){setMessageFullscreen(false);event.preventDefault();return;}if(state.detail)$("close-detail").click();}});
  $("open-messages").addEventListener("click",()=>openView("messages"));$("open-export").addEventListener("click",()=>openView("export"));
  $("chat-profile").addEventListener("click",()=>openView("customers"));$("chat-export").addEventListener("click",()=>openView("export"));
  $("clear-customer-filters").addEventListener("click",()=>{$("chat-query").value="";$("customer-kind").value="all";loadChats();});
  $("clear-message-filters").addEventListener("click",()=>{$("message-query").value="";$("direction").value="all";loadMessages();});
  $("quick-customer").addEventListener("change",event=>{const chat=state.chats.find(item=>item.chatId===event.target.value);if(chat)selectChat(chat,{open:true});});
  $("messages").addEventListener("scroll",updateMessageScrollControl,{passive:true});
  $("messages-scroll-toggle").addEventListener("click",()=>{const messages=$("messages"),target=$("messages-scroll-toggle").dataset.direction==="top"?0:messages.scrollHeight;messages.scrollTo({top:target,behavior:"smooth"});});
  $("messages-fullscreen-toggle").addEventListener("click",()=>setMessageFullscreen(!document.body.classList.contains("message-fullscreen")));
  $("message-jumps").addEventListener("click",event=>{const button=event.target.closest("[data-message-jump]");if(button)jumpMessages(Number(button.dataset.messageJump));});
  $("accounts-retry").addEventListener("click",()=>loadAccounts());$("chats-retry").addEventListener("click",()=>loadChats());
  $("profile-retry").addEventListener("click",loadProfile);$("messages-retry").addEventListener("click",()=>loadMessages());
  $("direction").addEventListener("change",()=>loadMessages());
  $("export-profile-json").addEventListener("click",()=>downloadProfile("json"));$("export-profile-txt").addEventListener("click",()=>downloadProfile("txt"));
  for(const [value,label] of Object.entries(profileFields)){
    const wrapper=node("label"),input=node("input");input.type="checkbox";input.value=value;input.dataset.profileField=value;input.checked=true;wrapper.append(input,document.createTextNode(label));$("profile-export-fields").append(wrapper);
  }
  for(const [value,label] of Object.entries(fields)){
    const wrapper=node("label"),input=node("input");input.type="checkbox";input.value=value;input.dataset.exportField=value;input.checked=["text","sender","time","session"].includes(value);wrapper.append(input,document.createTextNode(label));$("export-fields").append(wrapper);
  }
  setupConfigCards();
  resumeSession();
})();
