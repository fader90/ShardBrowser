/* Worker-only probes: return origins and fixed status codes, never credentials. */
let connectionProbeCache = new Map();
let connectionSnapshotWork = null;
const connectionReportDelivery = new Map();
const CONNECTION_CONFIG_TTL_MS = 5_000;

async function connectionSnapshot(message = {}) {
  if (connectionSnapshotWork) return connectionSnapshotWork;
  connectionSnapshotWork = readConnectionSnapshot(message).finally(() => {connectionSnapshotWork = null;});
  return connectionSnapshotWork;
}

let connectionSettingsCheckedAt = 0;
let connectionRoutingErrors=[];
async function noteManualConnectionChange(role, previous) {
  const authorityKey="niuniu.connection.authority.v2",authority=await readStorage(authorityKey);
  connectionProbeCache.clear();connectionSettingsCheckedAt=0;
  if(!authority || (authority.role || "translation")!==role)return;
  let connection;
  if(role==="translation"){const value=await getTranslationServiceConfig();connection={url:value.dockerUrl,token:value.dockerToken,enabled:value.requestMode==="docker"};}
  else if(role==="ai"){const value=normalizeAiConfig(await readStorage("aiConfig") || {});connection={url:value.aiDockerUrl,token:value.aiDockerToken,enabled:value.requestMode==="docker"};}
  else connection=await syncConnection();
  if(previous && previous.url===connection.url && previous.token===connection.token && previous.enabled===connection.enabled)return;
  if(connection.url && connection.token && connection.enabled!==false)await writeStorage(authorityKey,{role,url:connection.url,token:connection.token});
  else await writeStorage(authorityKey,null);
}

async function applyServerConnectionSettings() {
  if(Date.now()-connectionSettingsCheckedAt<25000)return false;
  connectionSettingsCheckedAt=Date.now();
  const translation=await getTranslationServiceConfig(), sync=await syncConnection();
  const ai=normalizeAiConfig(await readStorage("aiConfig") || {});
  const authorityKey="niuniu.connection.authority.v2";
  const pinned=await readStorage(authorityKey);
  const sources=[];
  if(pinned?.url && pinned?.token)sources.push(pinned);
  else {
    if(translation.requestMode==="docker" && translation.dockerUrl && translation.dockerToken)sources.push({role:"translation",url:translation.dockerUrl,token:translation.dockerToken});
    if(ai.requestMode==="docker" && ai.aiDockerUrl && ai.aiDockerToken)sources.push({role:"ai",url:ai.aiDockerUrl,token:ai.aiDockerToken});
    if(sync.enabled && syncConfigured(sync))sources.push({role:"sync",url:sync.url,token:sync.token});
  }
  connectionRoutingErrors=[];
  try {
    let config,source;
    for(const candidate of sources.filter((value,index,list)=>list.findIndex(item=>item.url===value.url && item.token===value.token)===index)){
      try{
        const response=await fetch(new URL(candidate.url).origin+"/v1/connections/settings",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+candidate.token},body:"{}",signal:AbortSignal.timeout(4000)});
        if(!response.ok)continue;
        const value=await response.json();
        if(value.ok && value.version && value.routes && Object.keys(value.routes).length){config=value;source=candidate;break;}
      }catch{}
    }
    if(!config)return false;
    if(!pinned)await writeStorage(authorityKey,source);
    let changed=false;
    const pending=[];
    for(const [key,value] of Object.entries(config.routes)) {
      if(!["translation","ai","sync"].includes(key))continue;
      try {
      const url=new URL(value.url);
      if(globalThis.NIUNIU_DEPLOYMENT?.serviceOrigin && url.origin!==globalThis.NIUNIU_DEPLOYMENT.serviceOrigin)throw Error("本地版连接必须使用本套服务地址");
      if(!["http:","https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || !["","/"].includes(url.pathname))throw Error("后台Docker地址无效");
      if(url.protocol==="http:" && !isLocalDockerHost(url.hostname))throw Error("后台远程Docker地址需要HTTPS");
      const declared=chrome.runtime.getManifest().host_permissions || [];
      const allowed=declared.includes(`${url.protocol}//${url.hostname}/*`) || (typeof chrome.permissions?.contains==="function" && await chrome.permissions.contains({origins:[url.origin+"/*"]}));
      if(!allowed)throw Error("请先在插件保存新地址并授予访问权限");
      let current;
      if(key==="translation")current={url:translation.dockerUrl,token:translation.dockerToken};
      else if(key==="ai"){const ai=normalizeAiConfig(await readStorage("aiConfig") || {});current={url:ai.aiDockerUrl,token:ai.aiDockerToken};}
      else current=sync;
      if(key==="translation" && translation.requestMode!=="docker" || key==="ai" && ai.requestMode!=="docker")continue;
      const marker="niuniu.connection.route.v2:"+new URL(source.url).origin+":"+key;
      const fingerprint=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(value))).then(bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join(""));
      if(await readStorage(marker)===fingerprint)continue;
      const token=String(value.token || (current.url===url.origin?current.token:""));
      if(token.length<24)throw Error("后台新Docker地址需要访问令牌");
      pending.push({key,url:url.origin,token,marker,fingerprint});
      }catch {connectionRoutingErrors.push({key,error:"后台连接配置暂未应用，请检查地址访问权限与令牌"});}
    }
    for(const value of pending) {
      if(value.key==="translation")await setTranslationServiceConfig({requestMode:"docker",dockerUrl:value.url,dockerToken:value.token});
      else if(value.key==="ai")await setAiConfig({requestMode:"docker",aiDockerUrl:value.url,aiDockerToken:value.token});
      else await syncStorageSet(SYNC_CONNECTION_KEY,{...sync,url:value.url,token:value.token});
      await writeStorage(value.marker,value.fingerprint);
      changed=true;
    }

    if(changed)connectionProbeCache.clear();
    return changed;
  } catch {return false;}
}

async function readConnectionSnapshot(message) {
  const routingChanged=await applyServerConnectionSettings();
  const [translation, storedAi, sync] = await Promise.all([getTranslationServiceConfig(), readStorage("aiConfig"), syncConnection()]);
  const ai = normalizeAiConfig(storedAi || {});
  const routes = [
    {key:"translation", mode:translation.requestMode === "docker" ? "docker" : "direct", url:translation.dockerUrl, credential:translation.dockerToken, enabled:true},
    {key:"ai", mode:ai.requestMode, url:ai.aiDockerUrl, credential:ai.aiDockerToken, enabled:true},
    {key:"sync", mode:"docker", url:sync.url, credential:sync.token, enabled:sync.enabled},
  ];
  const checkedConnections = await Promise.all(routes.map(async route => {
    let url = "";
    try {url = new URL(route.url).origin;} catch {}
    const base = {key:route.key, mode:route.mode === "docker" ? "docker" : "direct", url:route.mode === "docker" ? url : "", location:route.mode !== "docker" ? "direct" : url && isLocalDockerHost(new URL(url).hostname) ? "local" : "remote", checkedAt:Date.now()};
    if (!route.enabled) return {...base,status:"disabled"};
    if (base.mode === "direct") return {...base,status:"direct"};
    if (!url || !route.credential) return {...base,status:"unconfigured"};
    const identity = url + "|" + route.credential;
    let probe = connectionProbeCache.get(identity);
    if (!probe || probe.expiresAt < Date.now()) {
      const task = (async () => {
        const start = performance.now();
        try {
          const response = await fetch(url + "/v1/config", {method:"POST", headers:{"Content-Type":"application/json",Authorization:"Bearer " + route.credential},body:"{}",signal:AbortSignal.timeout(6000)});
          const data = await response.json();
          const inputDefaults = Object.fromEntries(["inputTranslationMode","inputPrimaryLanguage","inputSecondaryLanguage","inputTertiaryLanguage","inputQuaternaryLanguage"].flatMap(key => {
            const value=data.config?.translation?.[key] ?? data.config?.ai?.[key];return typeof value === "string" ? [[key,value]] : [];
          }));
          return {inputDefaults,translationDefaults:data.config?.translation || {},translationServiceDefaults:data.config?.translationService || {},translationServiceConfigured:data.configured || {},aiDefaults:data.config?.ai || {},modelConfig:data.modelConfig || {},configVersion:String(data.version || ""),status:response.ok && data.ok === true ? "ok" : "error", error:response.status === 401 || response.status === 403 ? "auth" : response.ok ? "" : "http",latencyMs:Math.round(performance.now()-start)};
        } catch {return {status:"error",error:"network"};}
      })();
      probe = {task,expiresAt:Date.now()+CONNECTION_CONFIG_TTL_MS};
      connectionProbeCache.set(identity,probe);
      while (connectionProbeCache.size > 12) connectionProbeCache.delete(connectionProbeCache.keys().next().value);
    }
    return {...base,...await probe.task};
  }));
  const inputDefaults = checkedConnections.find(value=>value.key === "translation" && value.mode === "docker")?.inputDefaults || {};
  const translationDefaults = checkedConnections.find(value=>value.key === "translation" && value.mode === "docker")?.translationDefaults || {};
  const translationServiceDefaults = checkedConnections.find(value=>value.key === "translation" && value.mode === "docker")?.translationServiceDefaults || {};
  const translationServiceConfigured = checkedConnections.find(value=>value.key === "translation" && value.mode === "docker")?.translationServiceConfigured || {};
  const connections = checkedConnections.map(({inputDefaults,translationDefaults,translationServiceDefaults,translationServiceConfigured,aiDefaults,modelConfig,configVersion,...connection})=>connection);
  const aiRoute=checkedConnections.find(value=>value.key==="ai" && value.mode==="docker");
  const aiDefaults=Object.fromEntries(Object.entries(aiRoute?.aiDefaults || {}).filter(([key,value])=>!/key|token|secret|url/i.test(key) && typeof value!=="undefined"));
  const aiModelDefaults=aiRoute?.modelConfig?.effectiveAi || {};
  const aiModelConfigVersion=String(aiRoute?.modelConfig?.version || "");
  const backup = {enabled:message.backup?.enabled !== false,autoBackup:message.backup?.autoBackup !== false};
  const accountId = String(message.accountId || "");
  const fingerprint = JSON.stringify([accountId,connections.map(({checkedAt,latencyMs,...value})=>value),backup]);
  const reporting = [];
  if (/^\d+@(c\.us|lid)$/.test(accountId)) {
    let clientId = await readStorage("niuniu.connection.clientId.v1");
    if (typeof clientId !== "string" || !/^[a-zA-Z0-9-]{1,80}$/.test(clientId)) {
      clientId = crypto.randomUUID();await writeStorage("niuniu.connection.clientId.v1",clientId);
    }
    const report = {accountId,clientId,extensionVersion:chrome.runtime.getManifest().version,connections,backup};
    const destinations = new Map();
    for (const route of routes) if (route.enabled && route.mode === "docker" && route.url && route.credential) destinations.set(route.url+"|"+route.credential,route);
    await Promise.all([...destinations.entries()].map(async ([destination,route]) => {
      const identity=accountId+"|"+destination;
      const previous=connectionReportDelivery.get(identity);
      const now=Date.now();
      const url=new URL(route.url).origin;
      if(previous && now<previous.nextAttempt && (previous.status!=="ok" || previous.fingerprint===fingerprint)) {
        reporting.push({url,status:previous.status,error:previous.error || "",checkedAt:previous.checkedAt});return;
      }
      let status="error",error="network";
      try {
        const response=await fetch(url + "/v1/connections/report", {method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer " + route.credential},body:JSON.stringify(report),signal:AbortSignal.timeout(4000)});
        const data=await response.json();
        if(response.ok && data.ok===true && data.received===true){status="ok";error="";}
        else error=response.status===400?"format":response.status===401 || response.status===403?"auth":"http";
      } catch {}
      const delivery={status,error,checkedAt:Date.now(),fingerprint,nextAttempt:Date.now()+(status==="ok"?55000:30000)};
      connectionReportDelivery.set(identity,delivery);
      while(connectionReportDelivery.size>24)connectionReportDelivery.delete(connectionReportDelivery.keys().next().value);
      reporting.push({url,status,error,checkedAt:delivery.checkedAt});
    }));
  }
  return {connections,backup,inputDefaults,translationDefaults,translationServiceDefaults,translationServiceConfigured,aiDefaults,aiModelDefaults,aiModelConfigVersion,reporting,reportingState:reporting.length?(reporting.every(item=>item.status==="ok")?"ok":"failed"):/^\d+@(c\.us|lid)$/.test(accountId)?"not-required":"waiting-account",aiConfigVersion:aiRoute?.configVersion || "",routingChanged,routingErrors:connectionRoutingErrors,checkedAt:Date.now()};
}
