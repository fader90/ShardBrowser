/* Loaded only by background.js; no API keys or connection tokens leave the worker. */
const SYNC_CONNECTION_KEY = "shardx.sync.connection.v1";
const DEFAULT_SYNC_CONNECTION = { enabled: true, url: globalThis.NIUNIU_DEPLOYMENT?.syncUrl || "https://browser.88honpay.com", token: globalThis.NIUNIU_DEPLOYMENT?.token ?? "944dac6d-e9b5-40c0-bb21-2b3bb9975b28" };
let syncWork = Promise.resolve();
const syncStorageGet = async (key) => {
  await globalThis.ShardXDeploymentDefaults?.ensure();
  return new Promise((resolve, reject) => chrome.storage.local.get(key, r => chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve(r[key])));
};
const syncStorageSet = (key, value) => new Promise((resolve, reject) => chrome.storage.local.set({[key]:value}, () => chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve()));
function syncAccount(value) {
  const jid = String(value || "").replace(/:\d+(?=@)/, "").replace(/@s\.whatsapp\.net$/, "@c.us");
  if (!/^\d+@(c\.us|lid)$/.test(jid)) throw new Error("尚未识别稳定的 WhatsApp 登录账号，暂停远程同步。");
  return jid;
}
async function syncConnection() {
  const saved=await syncStorageGet(SYNC_CONNECTION_KEY);
  const value = saved && typeof saved === "object" ? saved : DEFAULT_SYNC_CONNECTION;
  const url = String(value.url || DEFAULT_SYNC_CONNECTION.url).trim().replace(/\/+$/, "");
  const token = String(value.token || "").trim() || (url === DEFAULT_SYNC_CONNECTION.url ? DEFAULT_SYNC_CONNECTION.token : "");
  return {...value,enabled:value.enabled!==false,url,token};
}
function syncLocalDockerHost(hostname) {
  if(typeof isLocalDockerHost === "function")return isLocalDockerHost(hostname);
  if(["localhost","127.0.0.1","[::1]"].includes(hostname) || hostname.endsWith(".local"))return true;
  const parts=hostname.split(".").map(Number);
  return parts.length===4 && parts.every(value=>Number.isInteger(value) && value>=0 && value<=255) && (parts[0]===10 || parts[0]===192 && parts[1]===168 || parts[0]===172 && parts[1]>=16 && parts[1]<=31);
}
function syncConfigured(connection) {return Boolean(connection.url && connection.token?.length>=24);}
const sharedCacheResets=new Map();
async function syncResetSharedAiCacheOnce(connection,accountId,stateKey) {
  const marker=stateKey+":ai-cache-reset.v1";
  if(sharedCacheResets.has(marker))return sharedCacheResets.get(marker);
  const request=(async()=>{
    try {
      if((await syncStorageGet(marker))?.completed)return {pending:false};
      const namespace="account-"+syncAccount(accountId).replace(/[^a-z0-9]/gi,"-");
      const result=await syncFetch(connection,"/v1/cache/clear",{namespace});
      await syncStorageSet(marker,{completed:true});
      return {pending:false,cleared:Number(result.deleted || 0)};
    }catch(error){return {pending:true,error:error.message};}
  })();
  sharedCacheResets.set(marker,request);
  try{return await request;}finally{sharedCacheResets.delete(marker);}
}
async function syncDigest(value) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value)))).map(v=>v.toString(16).padStart(2,"0")).join("");
}
function syncPermission(message) {
  if (message.type !== "shardx-sync-connect" || !message.enabled) return Promise.resolve(message);
  try {
    const url = new URL(message.url);
    if (!["http:","https:"].includes(url.protocol)) throw new Error("服务地址无效");
    const declaredHosts = chrome.runtime.getManifest?.().host_permissions || [];
    if (declaredHosts.includes(`${url.protocol}//${url.hostname}/*`) || declaredHosts.includes(url.origin+"/*")) return Promise.resolve({...message,permissionGranted:true});
    // Must run before awaiting storage/network, while the user's click gesture is live.
    return chrome.permissions.request({origins:[url.origin+"/*"]}).then(granted=>{
      if (!granted) throw new Error("未授予服务地址访问权限。");
      return {...message,permissionGranted:true};
    });
  } catch(error) {return Promise.reject(error);}
}
async function syncFetch(connection, route, body) {
  if (!connection.enabled) throw new Error("远程同步未启用。");
  if (!syncConfigured(connection)) throw new Error("远程存储默认已开启，请先填写 Docker 服务地址和访问令牌并保存连接。");
  const response = await fetch(connection.url + route, {
    method:"POST", headers:{"Content-Type":"application/json",Authorization:"Bearer "+connection.token},
    body: JSON.stringify(body), signal: AbortSignal.timeout(30000),
  });
  const data = await response.json().catch(()=>({}));
  if (!response.ok || data.ok === false) throw new Error(response.status === 401 ? "访问令牌无效。" : data.error || "远程服务连接失败。");
  return data;
}
function effectiveBackupPolicy(effective, state) {
  // Only confirmed server backup policy controls capture/upload fields.
  return {...effective?.config?.backup};
}

// Local customer writes use a separate durable outbox. A slow network sync
// must never hold this queue; only short storage transactions run here.
let customerLocalWork = Promise.resolve();
function customerLocalTask(task) {
  const work=customerLocalWork.then(task);
  customerLocalWork=work.catch(()=>{});
  return work;
}
function customerOutboxSnapshot(engine, outbox) {
  const snapshot=engine.snapshot();
  const pending=new Set(Object.keys(engine.state.pending || {}));
  for(const [key,change] of Object.entries(outbox || {})) {
    pending.add(key);
    if(change.deleted)delete snapshot.records[key];
    else snapshot.records[key]=change.value;
  }
  return {...snapshot,pending:pending.size};
}

async function syncHandle(message) {
  let connection = await syncConnection();
  if (message.type === "shardx-sync-connect") {
    if (!message.enabled && connection.enabled && syncConfigured(connection)) throw new Error("资料同步承载聊天采集，个人不能关闭；请在服务端管理备份策略。");
    if (!message.enabled) { await syncStorageSet(SYNC_CONNECTION_KEY,{...connection,enabled:false}); return {enabled:false}; }
    const url = new URL(String(message.url || ""));
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) throw new Error("服务地址必须是 http(s) 源地址，不含路径或账号。");
    if (url.protocol === "http:" && !syncLocalDockerHost(url.hostname)) throw new Error("远程服务器请使用 HTTPS，本地测试可用 HTTP。");
    const token = String(message.token || "").trim() || (url.origin === connection.url ? connection.token : "");
    if (token.length < 24) throw new Error("访问令牌至少24个字符。");
    if (!message.permissionGranted) throw new Error("请从保存连接按钮授予服务地址访问权限。");
    connection = {enabled:true,url:url.origin,token};
    await syncFetch(connection,"/v1/config",{});
    await syncStorageSet(SYNC_CONNECTION_KEY,connection);
  }
  if (message.type === "shardx-sync-status" || message.type === "shardx-sync-connect") return {enabled:connection.enabled,url:connection.url,configured:syncConfigured(connection)};
  if (!connection.enabled) return {enabled:false};
  if (!syncConfigured(connection)) throw new Error("请先填写 Docker 服务地址和访问令牌并保存连接。");
  if(message.serviceUrl && message.serviceUrl!==connection.url)throw new Error("服务地址已切换，请重新保存。");
  const accountId = syncAccount(message.accountId);
  const digest = await syncDigest(connection.url+"|"+connection.token);
  const key = "shardx.sync.state.v1:"+digest+":"+accountId;
  const backup = new ShardXSync.BackupQueue({state:await syncStorageGet(key+":backup"),save:state=>syncStorageSet(key+":backup",state),request:(route,body)=>syncFetch(connection,route,{...body,accountId}),fingerprint:syncDigest});
  if (message.type.startsWith("shardx-backup-")) {
    if (message.type === "shardx-backup-match") {
      const query=String(message.query || "").trim();
      const limit=Number.isSafeInteger(message.limit)?Math.max(1,Math.min(50,message.limit)):10;
      const result=await syncFetch(connection,"/v1/chats/lookup",{query,limit,...(message.includeMessages===true?{includeMessages:true,accountId,preferredChatId:message.preferredChatId || ""}:{})});
      return {matches:Array.isArray(result.matches)?result.matches:[],...(result.history?{history:result.history}:{})};
    }
    if (message.type === "shardx-backup-list") return syncFetch(connection,"/v1/chats/list",{accountId,after:message.after || "",query:message.query || ""});
    if (message.type === "shardx-backup-read") return syncFetch(connection,"/v1/chats/messages",{accountId,chatId:message.chatId,after:message.after || 0,query:message.query || "",direction:message.direction || "all",latest:message.latest===true});
    if (message.type === "shardx-backup-image") return syncFetch(connection,"/v1/chats/image",{accountId,chatId:message.chatId,messageId:message.messageId,mediaId:message.mediaId});
    let effective=await syncStorageGet(key+":config");
    // 入队先写本地持久化存储，不等待网络。上传时再应用最新服务器策略。
    if(message.type!=="shardx-backup-stage"){
      try {effective=await syncFetch(connection,"/v1/config",{accountId});await syncStorageSet(key+":config",effective);} catch(error) {if(!effective) throw error;}
    }
    const policy=effectiveBackupPolicy(effective,await syncStorageGet(key));
    if (message.type === "shardx-backup-stage") {
      const chatId=String(message.chatId || "").replace(/@s\.whatsapp\.net$/,"@c.us");
      if (!/^\d+(?:-\d+)?@(c\.us|lid|g\.us)$/.test(chatId)) throw new Error("未识别稳定会话 ID，暂停备份。");
      if (!Array.isArray(message.messages) || message.messages.length>2000) throw new Error("单次采集最多2000条消息，请分批备份。");
      return backup.stage(chatId,String(message.name || chatId),message.messages,message.capturedAt,policy);
    }
    if (message.type === "shardx-backup-flush") {
      try {return await backup.flush(policy);} catch(error) {return {...backup.snapshot(),error:error.message};}
    }
    return backup.snapshot();
  }
  const engine = new ShardXSync.SyncClient({
    state:await syncStorageGet(key), save:state=>syncStorageSet(key,state),
    request:(route,body)=>syncFetch(connection,route,{...body,accountId}),
  });
  const outboxKey=key+":customer-outbox";
  if (message.type === "shardx-sync-bootstrap" || message.type === "shardx-sync-stage") return customerLocalTask(async()=>{
    const local=new ShardXSync.SyncClient({state:await syncStorageGet(key),save:state=>syncStorageSet(key,state),request:()=>{throw new Error("本地资料保存不访问网络");}});
    const outbox=await syncStorageGet(outboxKey) || {};
    if(message.type === "shardx-sync-stage") {
      for(const change of message.changes || []) {
        const queued=outbox[change.key], pending=local.state.pending[change.key];
        const prior=queued || pending;
        const predecessor=queued?.predecessor || (!queued && pending ? {value:pending.value,deleted:Boolean(pending.deleted)} : undefined);
        const record=local.state.records[change.key];
        outbox[change.key]={baseRevision:prior?.baseRevision ?? record?.revision ?? 0,base:prior?.base ?? record?.value ?? {},value:change.value,deleted:Boolean(change.deleted),...(predecessor ? {predecessor} : {})};
      }
      await syncStorageSet(outboxKey,outbox);
    }
    return {enabled:true,accountId,...customerOutboxSnapshot(local,outbox),effective:await syncStorageGet(key+":config") || null};
  });
  if (message.choice) await engine.resolve(message.choice);
  // Stage only explicit user changes, never the empty initial browser snapshot.
  for (const change of message.changes || []) await engine.stage(change.key,change.value,Boolean(change.deleted));
  await customerLocalTask(async()=>{
    const outbox=await syncStorageGet(outboxKey) || {};
    const entries=Object.entries(outbox);
    if(!entries.length)return;
    for(const [recordKey,change] of entries) {
      const {predecessor,...pending}=change;
      const record=engine.state.records[recordKey];
      if(predecessor && record && Boolean(record.deleted)===predecessor.deleted
        && JSON.stringify(record.value)===JSON.stringify(predecessor.value)) {
        pending.baseRevision=record.revision;
        pending.base=record.value;
      }
      engine.state.pending[recordKey]=pending;
    }
    // Save the engine first. If persistence fails, the acknowledged local
    // outbox remains intact and a later run can retry it.
    await engine.save(engine.state);
    await syncStorageSet(outboxKey,{});
  });
  let snapshot, error = "";
  try { snapshot = await engine.sync(); }
  catch (failure) { snapshot = engine.snapshot(); error = failure.message; }
  let effective = await syncStorageGet(key+":config") || null;
  let cacheReset={pending:true};
  try { effective = await syncFetch(connection,"/v1/config",{accountId}); await syncStorageSet(key+":config",effective);cacheReset=await syncResetSharedAiCacheOnce(connection,accountId,key); } catch (failure) { error ||= failure.message; }
  let backupStatus=backup.snapshot();
  try {backupStatus=await backup.flush(effectiveBackupPolicy(effective,engine.state));} catch(failure) {backupStatus={...backup.snapshot(),error:failure.message};}
  const visible=await customerLocalTask(async()=>customerOutboxSnapshot(engine,await syncStorageGet(outboxKey) || {}));
  return {enabled:true,accountId,...visible,effective,error,backup:backupStatus,cacheReset};
}
function handleSyncMessage(message) {
  if (["shardx-sync-bootstrap","shardx-sync-stage"].includes(message.type)) return syncHandle(message);
  // History is read-only; do not wait behind upload retries, config or backup.flush().
  if (["shardx-backup-match","shardx-backup-list","shardx-backup-read","shardx-backup-image"].includes(message.type)) return syncHandle(message);
  const task = syncWork.then(()=>syncHandle(message));
  syncWork = task.catch(()=>{});
  return task;
}
async function syncTranslate(message, currentConnection) {
  const connection = currentConnection || await syncConnection();
  if (!connection.enabled || !syncConfigured(connection)) return null;
  const data=await syncFetch(connection,"/v1/translate",{accountId:syncAccount(message.accountId),requestId:message.requestId,text:message.text,source:message.source,target:message.target});
  message.translationTiming={requestId:data.requestId,timing:data.timing};
  return data.text;
}

async function syncAiConfig(value) {
  // Each AI route owns its connection and preferences. Customer synchronization
  // must never redirect or override direct/local AI requests.
  return value;
}
