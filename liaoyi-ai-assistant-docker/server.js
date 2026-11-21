import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import Database from "better-sqlite3";
import { createStore, canonicalJid } from "./store.js";
import { createAdminWriter } from "./admin-store.js";
import { createConnectionReports } from "./connections.js";
import { createRuntimeConfig, validateConfig, backupPolicy, resolveAiPrompt } from "./runtime-config.js";
import { translateText } from "./translation.js";
import { ReadWorker } from "./read-worker.js";
import { SnapshotService, snapshotSettings } from "./snapshots.js";
import { fetchWithSocks5, socks5ProxyStatus } from "./proxy.js";
import { validBearer, createAuthGuard, createCaptchaGuard, allowAdminOrigin } from "./security.js";

const GEMINI_PROVIDER = "gemini";
const GOOGLE_CLOUD_TTS_PROVIDER = "google-cloud";
const OPENAI_RESPONSES_PROVIDER = "openai-responses";
const OPENAI_CHAT_PROVIDER = "openai-chat";
const PROVIDERS = new Set([GEMINI_PROVIDER, OPENAI_RESPONSES_PROVIDER, OPENAI_CHAT_PROVIDER]);
const SERVICE_VERSION = "1.6.50";
const runtime = createRuntimeConfig(process.env.RUNTIME_CONFIG_PATH || "");

const PORT = normalizeInteger(process.env.PORT, 8787, 1, 65535);
const DB_PATH = process.env.DB_PATH?.trim() || "/data/cache.db";
const API_TOKEN = process.env.CACHE_API_TOKEN?.trim() || "";
const ADMIN_TOKEN = process.env.BACKUP_ADMIN_TOKEN?.trim() || API_TOKEN;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY?.trim() || "";
const OPENAI_API_KEY = process.env.OPENAI_API_KEY?.trim() || "";
const GOOGLE_TRANSLATE_API_KEY = process.env.GOOGLE_TRANSLATE_API_KEY?.trim() || "";
const GEMINI_API_BASE_URL = normalizeUrl(process.env.GEMINI_API_BASE_URL, "https://generativelanguage.googleapis.com/v1beta");
const GOOGLE_CLOUD_TTS_API_KEY = process.env.GOOGLE_CLOUD_TTS_API_KEY?.trim() || "";
const GOOGLE_CLOUD_TTS_BASE_URL = normalizeUrl(process.env.GOOGLE_CLOUD_TTS_BASE_URL, "https://texttospeech.googleapis.com/v1");
const OPENAI_RESPONSES_URL = normalizeUrl(process.env.OPENAI_RESPONSES_URL, "https://api.openai.com/v1/responses");
const OPENAI_CHAT_URL = normalizeUrl(process.env.OPENAI_CHAT_URL, "https://api.openai.com/v1/chat/completions");
const OPENAI_TRANSCRIPTIONS_URL = normalizeUrl(process.env.OPENAI_TRANSCRIPTIONS_URL, "https://api.openai.com/v1/audio/transcriptions");
const OPENAI_MODELS_URL = normalizeUrl(process.env.OPENAI_MODELS_URL, "https://api.openai.com/v1/models");
const SOCKS5_PROXY = process.env.SOCKS5_PROXY?.trim() || "";
const RUNTIME_MODEL_CONFIG_PATH = process.env.RUNTIME_MODEL_CONFIG_PATH?.trim() || "";
const MODEL_CONFIG_KEYS = Object.freeze([
  "GEMINI_DEFAULT_TEXT_MODEL",
  "GEMINI_DEFAULT_VOICE_MODEL",
  "OPENAI_DEFAULT_TEXT_MODEL",
  "OPENAI_DEFAULT_VOICE_MODEL",
  "GEMINI_FALLBACK_TEXT_MODEL",
  "GEMINI_FALLBACK_VOICE_MODEL",
  "OPENAI_FALLBACK_TEXT_MODEL",
  "OPENAI_FALLBACK_VOICE_MODEL"
]);
const OPERATIONAL_CONFIG_KEYS = Object.freeze(["CACHE_DEFAULT_TTL_DAYS", "CACHE_MAX_ENTRIES_PER_NAMESPACE"]);
const STATIC_MODEL_CONFIG = Object.freeze({
  GEMINI_DEFAULT_TEXT_MODEL: normalizeDefaultModel(process.env.GEMINI_DEFAULT_TEXT_MODEL, "gemini-3.1-flash-lite"),
  GEMINI_DEFAULT_VOICE_MODEL: normalizeDefaultModel(process.env.GEMINI_DEFAULT_VOICE_MODEL, "gemini-3.1-flash-lite"),
  OPENAI_DEFAULT_TEXT_MODEL: normalizeDefaultModel(process.env.OPENAI_DEFAULT_TEXT_MODEL, "gpt-5.6-luna"),
  OPENAI_DEFAULT_VOICE_MODEL: normalizeDefaultModel(process.env.OPENAI_DEFAULT_VOICE_MODEL, "gpt-transcribe"),
  GEMINI_FALLBACK_TEXT_MODEL: normalizeDefaultModel(process.env.GEMINI_FALLBACK_TEXT_MODEL, "gemini-2.5-flash-lite"),
  GEMINI_FALLBACK_VOICE_MODEL: normalizeDefaultModel(process.env.GEMINI_FALLBACK_VOICE_MODEL, "gemini-2.5-flash-lite"),
  OPENAI_FALLBACK_TEXT_MODEL: normalizeDefaultModel(process.env.OPENAI_FALLBACK_TEXT_MODEL, "gpt-4.1-mini"),
  OPENAI_FALLBACK_VOICE_MODEL: normalizeDefaultModel(process.env.OPENAI_FALLBACK_VOICE_MODEL, "whisper-1")
});
const STATIC_OPERATIONAL_CONFIG = Object.freeze({
  CACHE_DEFAULT_TTL_DAYS: normalizeInteger(process.env.CACHE_DEFAULT_TTL_DAYS, 15, 1, 365),
  CACHE_MAX_ENTRIES_PER_NAMESPACE: normalizeInteger(process.env.CACHE_MAX_ENTRIES_PER_NAMESPACE, 100_000, 1_000, 1_000_000),
});
let runtimeModelConfig = STATIC_MODEL_CONFIG;
let runtimeOperationalConfig = STATIC_OPERATIONAL_CONFIG;
let runtimeModelConfigSource = null;
let runtimeModelConfigError = "";
const MAX_BODY_BYTES = 24 * 1024 * 1024;
const ADMIN_MAX_BODY_BYTES = 1024 * 1024;
const adminAuthGuard=createAuthGuard();
const apiAuthGuard=createAuthGuard();
const adminCaptchaGuard=createCaptchaGuard();
const MAX_VALUE_LENGTH = 128 * 1024;
const MAX_BATCH_SIZE = 100;
const AI_TIMEOUT_MS = 90_000;

if (!API_TOKEN || API_TOKEN.length < 24) {
  console.error("CACHE_API_TOKEN 必须设置且至少包含 24 个字符");
  process.exit(1);
}
if (ADMIN_TOKEN.length < 24) {
  console.error("BACKUP_ADMIN_TOKEN 必须至少包含 24 个字符");
  process.exit(1);
}

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");
db.pragma("synchronous = NORMAL");
db.pragma("busy_timeout = 5000");
db.exec(`
  CREATE TABLE IF NOT EXISTS cache_entries (
    namespace TEXT NOT NULL,
    cache_key TEXT NOT NULL,
    cache_value TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (namespace, cache_key)
  );
  CREATE INDEX IF NOT EXISTS idx_cache_expiration ON cache_entries (expires_at);
  CREATE INDEX IF NOT EXISTS idx_cache_namespace_created ON cache_entries (namespace, created_at);
`);

const deleteExpired = db.prepare("DELETE FROM cache_entries WHERE expires_at <= ?");
const permanentStore = createStore(db, process.env.WORKSPACE_ID || "default");
const adminWriter = createAdminWriter(db, process.env.WORKSPACE_ID || "default");
const connectionReports = createConnectionReports(db, process.env.WORKSPACE_ID || "default");
const adminReader = new ReadWorker(DB_PATH,process.env.WORKSPACE_ID || "default");
const snapshots = new SnapshotService(DB_PATH,snapshotSettings(process.env,DB_PATH),logEvent);
const adminAssets = new Map([
  ["/admin/",["index.html","text/html; charset=utf-8"]],
  ["/admin/admin.css",["admin.css","text/css; charset=utf-8"]],
  ["/admin/admin.js",["admin.js","text/javascript; charset=utf-8"]],
  ["/admin/favicon.svg",["favicon.svg","image/svg+xml"]],
]);
const upsertEntry = db.prepare(`
  INSERT INTO cache_entries (namespace, cache_key, cache_value, created_at, expires_at)
  VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(namespace, cache_key) DO UPDATE SET
    cache_value = excluded.cache_value,
    created_at = excluded.created_at,
    expires_at = excluded.expires_at
`);
const deleteEntry = db.prepare("DELETE FROM cache_entries WHERE namespace = ? AND cache_key = ?");
const clearNamespace = db.prepare("DELETE FROM cache_entries WHERE namespace = ?");
const countNamespace = db.prepare("SELECT COUNT(*) AS count FROM cache_entries WHERE namespace = ?");
const trimNamespace = db.prepare(`
  DELETE FROM cache_entries
  WHERE rowid IN (
    SELECT rowid FROM cache_entries
    WHERE namespace = ?
    ORDER BY created_at ASC
    LIMIT ?
  )
`);

const writeEntries = db.transaction((namespace, entries, ttlSeconds) => {
  const now = Date.now();
  const expiresAt = now + ttlSeconds * 1000;
  for (const entry of entries) upsertEntry.run(namespace, entry.key, entry.value, now, expiresAt);
  const count = Number(countNamespace.get(namespace)?.count || 0);
  const maxEntries = getRuntimeOperationalConfig().CACHE_MAX_ENTRIES_PER_NAMESPACE;
  if (count > maxEntries) trimNamespace.run(namespace, count - maxEntries);
});

const deleteEntries = db.transaction((namespace, keys) => {
  for (const key of keys) deleteEntry.run(namespace, key);
});

const server = http.createServer({maxHeaderSize:16*1024},async (request, response) => {
  applyHeaders(response);
  let url;
  // 路由不依赖用户提供的Host，畸形URL也不能造成未捕获异常。
  try{url=new URL(request.url || "/", "http://localhost");}
  catch{sendJson(response,400,{ok:false,error:"请求地址无效"});return;}
  const adminPath=url.pathname.startsWith("/admin/");
  if(adminPath){
    response.removeHeader("Access-Control-Allow-Origin");
    response.setHeader("Cross-Origin-Resource-Policy","same-origin");
    if(!allowAdminOrigin(request)){sendJson(response,403,{ok:false,error:"管理接口不接受跨站请求"});return;}
  }
  if (request.method === "OPTIONS") {
    response.writeHead(204);
    response.end();
    return;
  }

  if (request.method === "GET" && url.pathname === "/health") {
    sendJson(response, 200, { ok: true, service: "niuniu-gateway", version: SERVICE_VERSION, aiGateway: true });
    return;
  }
  if (request.method === "GET" && ["/", "/admin"].includes(url.pathname)) {
    response.writeHead(302,{Location:"/admin/"});response.end();return;
  }
  if (request.method === "GET" && adminAssets.has(url.pathname)) {
    const [file,type]=adminAssets.get(url.pathname);
    response.removeHeader("Access-Control-Allow-Origin");
    response.setHeader("Content-Security-Policy","default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    response.setHeader("Referrer-Policy","no-referrer");
    response.setHeader("X-Frame-Options","DENY");
    try {const asset=fs.readFileSync(new URL("./admin/"+file,import.meta.url));response.writeHead(200,{"Content-Type":type,"Cache-Control":"no-store, no-cache, must-revalidate"});response.end(asset);}
    catch {sendJson(response,500,{ok:false,error:"管理页面文件缺失，请重新构建镜像"});}
    return;
  }
  if (url.pathname.startsWith("/admin/api/")) {
    response.removeHeader("Access-Control-Allow-Origin");
    const auth=adminAuthGuard(request,ADMIN_TOKEN);
    if(!auth.authorized){
      const captchaId=String(request.headers["x-admin-captcha-id"] || "");
      const captchaAnswer=String(request.headers["x-admin-captcha-answer"] || "");
      if(adminCaptchaGuard.required(request) && !adminCaptchaGuard.verify(request,captchaId,captchaAnswer)){
        response.setHeader("Retry-After","1");
        sendJson(response,401,{ok:false,error:"请先完成安全验证",captchaRequired:true,captcha:adminCaptchaGuard.issue(request)});return;
      }
      adminCaptchaGuard.recordFailure(request);
      if(auth.status===429)response.setHeader("Retry-After",String(auth.retryAfter));
      const captcha=adminCaptchaGuard.required(request)?adminCaptchaGuard.issue(request):undefined;
      sendJson(response,auth.status,{ok:false,error:auth.status===429?"尝试过于频繁，请稍后重试":"管理令牌无效",...(captcha?{captchaRequired:true,captcha}: {})});return;
    }
    if(request.method!=="POST"){sendJson(response,405,{ok:false,error:"请使用 POST"});return;}
    try {
      const type=String(request.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
      if(type!=="application/json")throw createHttpError(415,"请使用 application/json");
      const body=await readJson(request,ADMIN_MAX_BODY_BYTES);
      if(!body || typeof body!=="object" || Array.isArray(body))throw createHttpError(400,"查询参数必须为对象");
      let data;
      if(url.pathname==="/admin/api/overview")data=await adminReader.query("overview",[]);
      else if(url.pathname==="/admin/api/snapshots")data=body.create===true?await snapshots.run():await snapshots.status();
      else if(url.pathname==="/admin/api/connections")data={...connectionReports.list(body.accountId),configuredRoutes:Object.fromEntries(Object.entries(runtime.connectionSettings().routes).map(([key,route])=>[key,{url:route.url,configured:Boolean(route.token)}]))};
      else if(url.pathname==="/admin/api/runtime-config"){
        if(request.method==="POST" && body.config)data=runtime.saveEditable(body.config);
        else data=runtime.editable();
      }
      else if(url.pathname==="/admin/api/secrets"){
        if(body.config)data=runtime.saveSecrets(body.config,body.clear || []);
        else data=runtime.secretStatus();
      }
      else if(url.pathname==="/admin/api/model-config"){
        if(body.config)data=saveRuntimeModelConfig(body.config);
        else data=editableRuntimeModelConfig();
      }
      else if(url.pathname==="/admin/api/models"){
        const provider=normalizeProvider(body.provider),kind=body.kind==="voice"?"voice":"text";
        data={provider,kind,models:await listModels(provider,kind)};
      }
      else if(url.pathname==="/admin/api/translation-models"){
        const provider=String(body.provider || "google").trim();
        data={provider,models:await listTranslationModels(provider)};
      }
      else if(url.pathname==="/admin/api/translation-test"){
        const reverse=body.direction==='incoming';
        const input={text:reverse?'Hola, ¿cómo estás?':'你好，很高兴认识你。',source:reverse?'es':'zh-CN',target:reverse?'zh-CN':'es'};
        const config=runtime.effective().config,started=Date.now();
        const text=await translateText(input,config,runtime,settings=>generateText({...normalizeAiRequest(settings),model:settings.model || defaultModelFor(settings.provider,'text')}),upstreamFetch,details=>logEvent(details.outcome==='success'?'translation_provider_succeeded':'translation_provider_failed',details));
        data={text,source:input.source,target:input.target,durationMs:Date.now()-started};
      }
      else if(url.pathname==="/admin/api/account-note")data=adminWriter.account(body);
      else if(url.pathname==="/admin/api/customer-private")data=adminWriter.customer(body);
      else if(url.pathname==="/admin/api/accounts")data=await adminReader.query("accounts",[body]);
      else if(url.pathname==="/admin/api/chats")data=await adminReader.query("chats",[body.accountId,body]);
      else if(url.pathname==="/admin/api/customers")data=await adminReader.query("customers",[body.accountId,body]);
      else if(url.pathname==="/admin/api/customer")data={customer:await adminReader.query("customer",[body.accountId,body.chatId])};
      else if(url.pathname==="/admin/api/messages")data=await adminReader.query("messages",[body.accountId,body.chatId,body]);
      else if(url.pathname==="/admin/api/message-history")data=await adminReader.query("messageHistory",[body.accountId,body.chatId,body]);
      else {sendJson(response,404,{ok:false,error:"管理接口不存在"});return;}
      sendJson(response,200,{ok:true,...data});
    } catch(error) {sendJson(response,Number(error.statusCode) || 500,{ok:false,error:error.statusCode?error.message:"读取备份失败"});}
    return;
  }
  const apiAuth=apiAuthGuard(request,API_TOKEN);
  if (!apiAuth.authorized) {
    if(apiAuth.status===429)response.setHeader("Retry-After",String(apiAuth.retryAfter));
    sendJson(response, apiAuth.status, { ok: false, error: apiAuth.status===429?"尝试过于频繁，请稍后重试":"未授权" });
    return;
  }

  try {
    if (request.method === "POST" && url.pathname === "/v1/connections/settings") {
      response.setHeader("Cache-Control","no-store");
      sendJson(response,200,{ok:true,...runtime.connectionSettings()});return;
    }
    if (request.method === "POST" && url.pathname === "/v1/connections/report") {
      sendJson(response,200,{ok:true,...connectionReports.save(await readJson(request))});return;
    }
    if (request.method === "POST" && ["/v1/chats/backup","/v1/chats/list","/v1/chats/messages","/v1/chats/lookup"].includes(url.pathname)) {
      const body = await readJson(request);
      if (url.pathname === "/v1/chats/lookup") {
        const query=String(body.query || body.phone || body.jid || "").trim();
        const matches=body.includeMessages===true
          ? await adminReader.query("lookupHistory",[query,body.limit,canonicalJid(body.accountId),body.preferredChatId?canonicalJid(body.preferredChatId):""])
          : await adminReader.query("lookupChats",[query,body.limit]);
        sendJson(response,200,{ok:true,...matches});return;
      }
      const policy = backupPolicy(runtime.effective(permanentStore.settings(body.accountId)).config);
      if (url.pathname === "/v1/chats/backup") {
        if (!policy.enabled) {sendJson(response,409,{ok:false,error:"Docker 已关闭聊天备份，队列保留待恢复。"});return;}
        if (!Array.isArray(body.messages)) throw Object.assign(new Error("消息列表无效"),{statusCode:400});
        const messages=body.messages.map(item=>{
          const value={...item};
          if (!policy.includeText) delete value.text;
          if (!policy.includeSender) delete value.sender;
          if (!policy.includeTime) delete value.time;
          if (!policy.includeQuote) delete value.quote;
          if (!policy.includeStatus) {delete value.operator;delete value.status;}
          if (!policy.includeOriginal) delete value.originalText;
          if (!policy.includeTranslations) {delete value.translations;delete value.translationText;}
          if (!policy.includeAiResults) {delete value.contextNote;delete value.replySuggestion;}
          if (!policy.includeAttachments) delete value.attachments;
          return value;
        });
        const result=permanentStore.backup(body.accountId,body.chatId,body.name,messages,body.capturedAt);
        snapshots.recordBackup({accountId:body.accountId,written:result.written,count:messages.length});
        sendJson(response,200,{ok:true,...result});
      } else if (url.pathname === "/v1/chats/list") sendJson(response,200,{ok:true,...await adminReader.query("publicChats",[body.accountId,body.after,body])});
      else sendJson(response,200,{ok:true,...await adminReader.query("publicMessages",[body.accountId,body.chatId,body.after,body])});
      return;
    }
    if (request.method === "POST" && ["/v1/sync/pull", "/v1/sync/push", "/v1/config", "/v1/translate"].includes(url.pathname)) {
      const requestStartedAt=performance.now();
      const body = await readJson(request);
      if (url.pathname === "/v1/sync/pull") {
        sendJson(response, 200, { ok: true, ...permanentStore.pull(body.accountId, body.since || 0) });
      } else if (url.pathname === "/v1/sync/push") {
        for (const change of body.changes || []) {
          if (String(change.key).startsWith("settings:")) validateConfig({ [change.key.slice(9)]: change.value });
        }
        sendJson(response, 200, { ok: true, ...permanentStore.push(body.accountId, body.changes) });
      } else {
        const effective = runtime.effective(permanentStore.settings(body.accountId));
        if (url.pathname === "/v1/config") {
          sendJson(response, 200, { ok: true, ...effective, modelConfig: createClientModelConfig(effective.config), configured: { gemini: Boolean(runtime.secret("GEMINI_API_KEY", GEMINI_API_KEY)), openai: Boolean(runtime.secret("OPENAI_API_KEY", OPENAI_API_KEY)), groq: Boolean(runtime.secret("GROQ_API_KEY")), zhipu: Boolean(runtime.secret("ZHIPU_API_KEY")), googleTranslate: Boolean(runtime.secret("GOOGLE_TRANSLATE_API_KEY", GOOGLE_TRANSLATE_API_KEY)), googleCloudTts: Boolean(runtime.secret("GOOGLE_CLOUD_TTS_API_KEY", GOOGLE_CLOUD_TTS_API_KEY)) } });
        } else {
          const startedAt=performance.now();
          const requestId=/^tr-[a-z0-9-]{1,64}$/.test(String(body.requestId || ""))?body.requestId:`tr-${crypto.randomUUID()}`;
          const prepareDurationMs=Math.round(startedAt-requestStartedAt);
          const details={requestId,source:String(body.source || "auto").slice(0,10),target:String(body.target || "zh-CN").slice(0,10),textLength:String(body.text || "").length};
          try {
            const text = await translateText(body, effective.config, runtime, (settings) => generateText({ ...normalizeAiRequest(settings), model: settings.model || defaultModelFor(settings.provider, "text") }), upstreamFetch, info=>logEvent(info.outcome==="success"?"translation_provider_succeeded":"translation_provider_failed",{...info,requestId}));
            const timing={prepareDurationMs,translationDurationMs:Math.round(performance.now()-startedAt),durationMs:Math.round(performance.now()-requestStartedAt)};
            logEvent("translation_request_complete",{...details,...timing});
            sendJson(response, 200, { ok: true, text, requestId, timing });
          } catch(error) {
            logEvent("translation_request_failed",{...details,durationMs:Math.round(performance.now()-startedAt),status:Number(error.statusCode)||502});
            throw error;
          }
        }
      }
      return;
    }
    if (request.method === "POST" && url.pathname === "/v1/service/status") {
      sendJson(response, 200, {
        ok: true,
        serviceVersion: SERVICE_VERSION,
        providers: {
          [GEMINI_PROVIDER]: Boolean(runtime.secret("GEMINI_API_KEY", GEMINI_API_KEY)),
          [OPENAI_RESPONSES_PROVIDER]: Boolean(runtime.secret("OPENAI_API_KEY", OPENAI_API_KEY)),
          [OPENAI_CHAT_PROVIDER]: Boolean(runtime.secret("OPENAI_API_KEY", OPENAI_API_KEY))
        },
        defaultModels: createDefaultModelSummary(),
        fallbackModels: createFallbackModelSummary(),
        cachePolicy: getRuntimeOperationalConfig(),
        runtimeEnv: { enabled: Boolean(RUNTIME_MODEL_CONFIG_PATH), stale: Boolean(runtimeModelConfigError) },
        socks5Proxy: socks5ProxyStatus(runtime.secret("SOCKS5_PROXY", SOCKS5_PROXY))
      });
      return;
    }

    if (request.method === "POST" && url.pathname === "/v1/ai/models") {
      const body = await readJson(request);
      const provider = normalizeProvider(body.provider);
      const kind = body.kind === "voice" ? "voice" : "text";
      const models = await listModels(provider, kind);
      logEvent("ai_models", { provider, kind, count: models.length });
      sendJson(response, 200, { ok: true, models });
      return;
    }

    if (request.method === "POST" && url.pathname === "/v1/ai/generate") {
      const body = await readJson(request);
      const policy = runtime.effective(permanentStore.settings(body.accountId)).config.ai;
      const settings = normalizeAiRequest({ ...body, ...policy, provider: policy.apiFormat || policy.provider || body.provider, text: body.text, prompt: resolveAiPrompt(body,policy) });
      if (policy.model) settings.model = policy.model;
      settings.fallbackTextModel = policy.fallbackModel;
      const startedAt = Date.now();
      logEvent("ai_generate_start", { provider: settings.provider, model: settings.model, textLength: settings.text.length, promptLength: settings.prompt.length });
      const generatedText = await generateText(settings);
      logEvent("ai_generate_complete", { provider: settings.provider, model: settings.model, outputLength: generatedText.length, durationMs: Date.now() - startedAt });
      sendJson(response, 200, { ok: true, text: generatedText });
      return;
    }

    if (request.method === "POST" && url.pathname === "/v1/ai/audio") {
      const body = await readJson(request);
      const policy = runtime.effective(permanentStore.settings(body.accountId)).config.ai;
      const settings = normalizeAudioRequest({ ...body, ...policy, provider: policy.apiFormat || policy.provider || body.provider, text: body.text, prompt: resolveAiPrompt(body,policy), audio: body.audio });
      if (policy.voiceModel) settings.voiceModel = policy.voiceModel;
      if (policy.model) settings.model = policy.model;
      settings.fallbackTextModel = policy.fallbackModel;
      settings.fallbackVoiceModel = policy.fallbackVoiceModel;
      const startedAt = Date.now();
      logEvent("ai_audio_start", { provider: settings.provider, model: settings.model, voiceModel: settings.voiceModel, audioBytes: Buffer.from(settings.audio.base64, "base64").length });
      const generatedText = await generateAudio(settings);
      logEvent("ai_audio_complete", { provider: settings.provider, voiceModel: settings.voiceModel, outputLength: generatedText.length, durationMs: Date.now() - startedAt });
      sendJson(response, 200, { ok: true, text: generatedText });
      return;
    }

    if (request.method === "POST" && url.pathname === "/v1/tts/generate") {
      const body = await readJson(request);
      const policy = runtime.effective(permanentStore.settings(body.accountId)).config.ai;
      const settings = normalizeTtsRequest({ ...body, ...policy });
      const startedAt = Date.now();
      const audio = await generateTts(settings);
      logEvent("tts_generate_complete", { provider: settings.provider, model: settings.model, voice: settings.voice, textLength: settings.text.length, audioBytes: Buffer.from(audio.base64, "base64").length, durationMs: Date.now() - startedAt });
      sendJson(response, 200, { ok: true, ...audio });
      return;
    }

    if (request.method === "POST" && url.pathname === "/v1/cache/get") {
      const body = await readJson(request);
      const namespace = normalizeNamespace(body.namespace);
      const keys = normalizeKeys(body.keys);
      deleteExpired.run(Date.now());
      if (keys.length === 0) {
        sendJson(response, 200, { ok: true, entries: {} });
        return;
      }
      const placeholders = keys.map(() => "?").join(",");
      const rows = db.prepare(`
        SELECT cache_key, cache_value
        FROM cache_entries
        WHERE namespace = ? AND cache_key IN (${placeholders}) AND expires_at > ?
      `).all(namespace, ...keys, Date.now());
      logEvent("cache_get", { namespace, requested: keys.length, hits: rows.length, misses: keys.length - rows.length });
      sendJson(response, 200, {
        ok: true,
        entries: Object.fromEntries(rows.map((row) => [row.cache_key, row.cache_value]))
      });
      return;
    }

    if (request.method === "POST" && url.pathname === "/v1/cache/set") {
      const body = await readJson(request);
      const namespace = normalizeNamespace(body.namespace);
      const entries = normalizeEntries(body.entries);
      const ttlSeconds = normalizeInteger(body.ttlSeconds, getRuntimeOperationalConfig().CACHE_DEFAULT_TTL_DAYS * 86_400, 60, 365 * 86_400);
      writeEntries(namespace, entries, ttlSeconds);
      logEvent("cache_set", { namespace, stored: entries.length, ttlSeconds });
      sendJson(response, 200, { ok: true, stored: entries.length });
      return;
    }

    if (request.method === "POST" && url.pathname === "/v1/cache/delete") {
      const body = await readJson(request);
      const namespace = normalizeNamespace(body.namespace);
      const keys = normalizeKeys(body.keys);
      deleteEntries(namespace, keys);
      sendJson(response, 200, { ok: true, deleted: keys.length });
      return;
    }

    if (request.method === "POST" && url.pathname === "/v1/cache/clear") {
      const body = await readJson(request);
      const namespace = normalizeNamespace(body.namespace);
      const result = clearNamespace.run(namespace);
      logEvent("cache_clear", { namespace, deleted: result.changes });
      sendJson(response, 200, { ok: true, deleted: result.changes });
      return;
    }

    if (request.method === "GET" && url.pathname === "/v1/cache/stats") {
      const namespace = normalizeNamespace(url.searchParams.get("namespace"));
      deleteExpired.run(Date.now());
      const count = Number(countNamespace.get(namespace)?.count || 0);
      sendJson(response, 200, { ok: true, namespace, count });
      return;
    }

    sendJson(response, 404, { ok: false, error: "接口不存在" });
  } catch (error) {
    const status = Number(error?.statusCode) || 500;
    logEvent("request_error", { method: request.method, path: url.pathname, status, error: String(error?.message || error) });
    sendJson(response, status, { ok: false, error: status >= 500 && !error?.expose ? "服务器内部错误" : String(error.message || error) });
  }
});

server.headersTimeout=15000;
server.requestTimeout=30000;
server.keepAliveTimeout=5000;
server.maxHeadersCount=100;
server.maxRequestsPerSocket=1000;
// Capture the existing database before accepting new uploads; failures stay visible in admin/logs.
await snapshots.start().catch(()=>logEvent("snapshot_start_failed",{code:"WORKER_UNAVAILABLE"}));
server.listen(PORT, "0.0.0.0", () => {
  logEvent("service_started", {
    port: PORT,
    serviceVersion: SERVICE_VERSION,
    geminiConfigured: Boolean(runtime.secret("GEMINI_API_KEY", GEMINI_API_KEY)),
    openaiConfigured: Boolean(runtime.secret("OPENAI_API_KEY", OPENAI_API_KEY)),
    socks5Proxy: socks5ProxyStatus(runtime.secret("SOCKS5_PROXY", SOCKS5_PROXY)),
    defaultModels: createDefaultModelSummary(),
    fallbackModels: createFallbackModelSummary()
  });
});

const cleanupTimer = setInterval(() => deleteExpired.run(Date.now()), 10 * 60 * 1000);
cleanupTimer.unref();

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close(async () => {
      await snapshots.close();
      void adminReader.close();
      db.close();
      process.exit(0);
    });
  });
}

async function generateText(settings) {
  return runWithModelFallback(settings, "text", generateTextOnce);
}

async function generateTextOnce(settings) {
  const key = getProviderKey(settings.provider);
  const model = settings.model.replace(/^models\//, "");
  if (settings.provider === GEMINI_PROVIDER) {
    const generationConfig = createGenerationConfig(settings, model);
    const payload = await fetchJson(
      `${runtime.secret("GEMINI_API_BASE_URL", GEMINI_API_BASE_URL)}/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: settings.prompt }] },
          contents: [{ role: "user", parts: [{ text: settings.text }] }],
          generationConfig
        })
      }
    );
    return requireAiText(extractGeminiText(payload));
  }

  if (settings.provider === OPENAI_CHAT_PROVIDER) {
    const body = {
      model,
      messages: [{ role: "system", content: settings.prompt }, { role: "user", content: settings.text }],
      temperature: settings.temperature
    };
    if (settings.maxOutputTokens > 0) body.max_tokens = settings.maxOutputTokens;
    const reasoningEffort = createOpenAiReasoningEffort(model, settings.thinkingMode);
    if (reasoningEffort) body.reasoning_effort = reasoningEffort;
    const payload = await fetchJson(runtime.secret("OPENAI_CHAT_URL", OPENAI_CHAT_URL), {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify(body)
    });
    return requireAiText(extractChatCompletionText(payload));
  }

  const body = {
    model,
    instructions: settings.prompt,
    input: settings.text,
    temperature: settings.temperature
  };
  if (settings.maxOutputTokens > 0) body.max_output_tokens = settings.maxOutputTokens;
  const reasoningEffort = createOpenAiReasoningEffort(model, settings.thinkingMode);
  if (reasoningEffort) body.reasoning = { effort: reasoningEffort };
  const payload = await fetchJson(runtime.secret("OPENAI_RESPONSES_URL", OPENAI_RESPONSES_URL), {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify(body)
  });
  return requireAiText(extractResponseText(payload));
}

async function generateAudio(settings) {
  if (settings.provider === GEMINI_PROVIDER) {
    return runWithModelFallback(settings, "voice", generateGeminiAudioOnce);
  }

  const transcript = await runWithModelFallback(settings, "voice", transcribeOpenAiAudioOnce);
  return generateText({ ...settings, text: transcript });
}

async function generateGeminiAudioOnce(settings) {
  const key = getProviderKey(settings.provider);
  const model = settings.voiceModel.replace(/^models\//, "");
  const generationConfig = createGenerationConfig(settings, model);
  const payload = await fetchJson(
    `${runtime.secret("GEMINI_API_BASE_URL", GEMINI_API_BASE_URL)}/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: settings.prompt }] },
        contents: [{
          role: "user",
          parts: [
            { inlineData: { mimeType: settings.audio.mimeType, data: settings.audio.base64 } },
            { text: "请准确识别这段语音并按角色定义输出规范原文、精准翻译，以及必要的语境解析。" }
          ]
        }],
        generationConfig
      })
    }
  );
  return requireAiText(extractGeminiText(payload));
}

async function generateTts(settings) {
  if (settings.provider === GEMINI_PROVIDER) return generateGeminiTts(settings);
  if (settings.provider === GOOGLE_CLOUD_TTS_PROVIDER) return generateGoogleCloudTts(settings);
  throw createHttpError(400, "Docker 语音服务支持 Gemini TTS 和 Google Cloud TTS；Edge TTS 请使用本地模式");
}

async function generateGeminiTts(settings) {
  const key = getProviderKey(GEMINI_PROVIDER);
  const baseUrl = runtime.secret("GEMINI_API_BASE_URL", GEMINI_API_BASE_URL).replace(/\/+$/, "");
  const payload = await fetchJson(`${baseUrl}/interactions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      model: settings.model,
      input: [{ type: "user_input", content: [{ type: "text", text: settings.text, annotations: settings.style ? [{ type: "speech_metadata", style: settings.style }] : undefined }] }],
      response_format: { type: "audio", mime_type: "audio/wav", sample_rate: settings.sampleRate },
      generation_config: { speech_config: [{ voice: settings.voice }] },
    }),
  });
  const base64 = String(payload?.output_audio?.data || "").trim();
  validateWavBase64(base64, "Gemini TTS");
  return { base64, mime: "audio/wav", model: settings.model, voice: settings.voice };
}

async function generateGoogleCloudTts(settings) {
  const key = getProviderKey(GOOGLE_CLOUD_TTS_PROVIDER);
  const baseUrl = runtime.secret("GOOGLE_CLOUD_TTS_BASE_URL", GOOGLE_CLOUD_TTS_BASE_URL).replace(/\/+$/, "");
  const audioEncoding = settings.format === "mp3" ? "MP3" : "LINEAR16";
  const payload = await fetchJson(`${baseUrl}/text:synthesize?key=${encodeURIComponent(key)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      input: { text: settings.text },
      voice: { languageCode: settings.languageCode, name: settings.voice },
      audioConfig: {
        audioEncoding,
        sampleRateHertz: settings.sampleRate,
        speakingRate: settings.speakingRate,
        pitch: settings.pitch,
        volumeGainDb: settings.volumeGainDb,
      },
    }),
  });
  const base64 = String(payload?.audioContent || "").trim();
  if (!base64) throw exposedHttpError(502, "Google Cloud TTS 未返回音频内容");
  if (audioEncoding === "LINEAR16") validateWavBase64(base64, "Google Cloud TTS");
  return { base64, mime: audioEncoding === "MP3" ? "audio/mpeg" : "audio/wav", model: settings.model, voice: settings.voice };
}

function validateWavBase64(base64, label) {
  if (!base64) throw exposedHttpError(502, `${label} 未返回音频内容`);
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length < 12 || bytes.subarray(0, 4).toString("ascii") !== "RIFF" || bytes.subarray(8, 12).toString("ascii") !== "WAVE") {
    throw exposedHttpError(502, `${label} 返回的不是有效 WAV 音频`);
  }
}

async function transcribeOpenAiAudioOnce(settings) {
  const key = getProviderKey(settings.provider);
  const bytes = Buffer.from(settings.audio.base64, "base64");
  const formData = new FormData();
  formData.append("file", new Blob([bytes], { type: settings.audio.mimeType }), settings.audio.fileName);
  formData.append("model", settings.voiceModel);
  formData.append("response_format", "json");
  const transcriptPayload = await fetchJson(runtime.secret("OPENAI_TRANSCRIPTIONS_URL", OPENAI_TRANSCRIPTIONS_URL), {
    method: "POST",
    headers: { Authorization: `Bearer ${key}` },
    body: formData
  });
  const transcript = String(transcriptPayload?.text || "").trim();
  if (!transcript) throw exposedHttpError(502, "语音接口没有返回转录文字");
  return transcript;
}

async function runWithModelFallback(settings, kind, operation) {
  const modelField = kind === "voice" ? "voiceModel" : "model";
  const primaryModel = String(settings[modelField] || "").replace(/^models\//, "");
  try {
    return await operation(settings);
  } catch (error) {
    const configuredFallback = settings[kind === "voice" ? "fallbackVoiceModel" : "fallbackTextModel"];
    const fallbackModel = String(configuredFallback ?? fallbackModelFor(settings.provider, kind)).replace(/^models\//, "");
    if (!shouldTryModelFallback(error) || !fallbackModel || fallbackModel === primaryModel) throw error;
    logEvent("ai_model_fallback", {
      provider: settings.provider,
      kind,
      primaryModel,
      fallbackModel,
      reason: readableModelError(error)
    });
    try {
      return await operation({ ...settings, [modelField]: fallbackModel });
    } catch (fallbackError) {
      logEvent("ai_model_fallback_failed", {
        provider: settings.provider,
        kind,
        primaryModel,
        fallbackModel,
        reason: readableModelError(fallbackError)
      });
      throw fallbackError;
    }
  }
}

function shouldTryModelFallback(error) {
  if ([401, 403].includes(Number(error?.upstreamStatus))) return false;
  return [502, 504].includes(Number(error?.statusCode));
}

function readableModelError(error) {
  return String(error?.message || error || "未知错误").slice(0, 500);
}

async function listModels(provider, kind) {
  const key = getProviderKey(provider);
  if (provider === GEMINI_PROVIDER) {
    const models = [];
    let pageToken = "";
    do {
      const url = new URL(`${runtime.secret("GEMINI_API_BASE_URL", GEMINI_API_BASE_URL)}/models`);
      url.searchParams.set("pageSize", "1000");
      if (pageToken) url.searchParams.set("pageToken", pageToken);
      const payload = await fetchJson(url, { headers: { "x-goog-api-key": key } });
      for (const model of payload.models || []) {
        const id = String(model.name || "").replace(/^models\//, "");
        if (!isGeminiGenerationModel(model, id)) continue;
        if (!Array.isArray(model.supportedGenerationMethods) || !model.supportedGenerationMethods.includes("generateContent")) continue;
        models.push({ id, displayName: model.displayName || id, outputTokenLimit: Number(model.outputTokenLimit) || 0 });
      }
      pageToken = payload.nextPageToken || "";
    } while (pageToken);
    return models.sort(compareModels);
  }

  const payload = await fetchJson(runtime.secret("OPENAI_MODELS_URL", OPENAI_MODELS_URL), { headers: { Authorization: `Bearer ${key}` } });
  return (payload.data || [])
    .map((model) => String(model?.id || ""))
    .filter((id) => kind === "voice" ? /(?:transcrib|whisper|audio)/i.test(id) : isOpenAiTextModel(id))
    .map((id) => ({ id, displayName: id, outputTokenLimit: 0 }))
    .sort(compareModels);
}

async function listTranslationModels(provider) {
  if(provider==="google")return [];
  if(provider==="gemini")return listModels(GEMINI_PROVIDER,"text");
  if(!["groq","zhipu"].includes(provider))throw exposedHttpError(400,"不支持的普通翻译服务");
  const keyName=provider==="groq"?"GROQ_API_KEY":"ZHIPU_API_KEY";
  const baseName=provider==="groq"?"GROQ_API_BASE_URL":"ZHIPU_API_BASE_URL";
  const fallback=provider==="groq"?"https://api.groq.com/openai/v1":"https://open.bigmodel.cn/api/paas/v4";
  const key=runtime.secret(keyName,"");if(!key)throw exposedHttpError(503,`${keyName} 尚未在 Docker 配置中设置`);
  const url=new URL(`${runtime.secret(baseName,fallback).replace(/\/+$/g,"")}/models`);
  const payload=await fetchJson(url,{headers:{Authorization:`Bearer ${key}`} },provider);
  return (payload.data || payload.models || []).map(model=>String(model?.id || model?.name || "").replace(/^models\//,""))
    .filter(Boolean).map(id=>({id,displayName:id,outputTokenLimit:0})).sort(compareModels);
}

async function fetchJson(url, options = {}, provider = "") {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);
  try {
    const response = await upstreamFetch(url, { ...options, signal: controller.signal }, provider);
    const raw = await response.text();
    let payload = {};
    if (raw) {
      try {
        payload = JSON.parse(raw);
      } catch {
        const error = exposedHttpError(502, `上游接口返回的不是 JSON (${response.status})`);
        error.upstreamStatus = response.status;
        throw error;
      }
    }
    if (!response.ok) {
      const detail = payload?.error?.message || payload?.message || response.statusText;
      const error = exposedHttpError(502, `上游接口请求失败 (${response.status})：${detail}`);
      error.upstreamStatus = response.status;
      throw error;
    }
    return payload;
  } catch (error) {
    if (error?.name === "AbortError") throw exposedHttpError(504, "上游 AI 请求超时");
    if (error?.statusCode) throw error;
    throw exposedHttpError(502, `上游 AI 网络请求失败：${String(error?.message || error)}`);
  } finally {
    clearTimeout(timeout);
  }
}

function upstreamFetch(url, options = {}, provider = "") {
  // 智谱按供应商直连，包括自定义基础地址；其他上游继续使用热配置代理。
  const proxy = provider === "zhipu" ? "" : runtime.secret("SOCKS5_PROXY", SOCKS5_PROXY);
  return fetchWithSocks5(url, options, proxy);
}

function normalizeAiRequest(body) {
  const provider = normalizeProvider(body.provider);
  return {
    provider,
    model: normalizeText(defaultModelFor(provider, "text"), "模型", 200),
    prompt: normalizeText(body.prompt, "提示词", 100_000),
    text: normalizeText(body.text, "输入内容", 100_000),
    thinkingMode: body.thinkingMode === "high" ? "deep" : body.thinkingMode === "low" ? "disabled" : ["disabled", "deep", "auto"].includes(body.thinkingMode) ? body.thinkingMode : "disabled",
    maxOutputTokens: normalizeInteger(body.maxOutputTokens, 0, 0, 65_536),
    temperature: normalizeNumber(body.temperature, 0, 0, 2)
  };
}

function normalizeAudioRequest(body) {
  const settings = normalizeAiRequest({ ...body, text: body.text || "audio" });
  const voiceModel = normalizeText(defaultModelFor(settings.provider, "voice"), "语音模型", 200);
  const audio = body.audio && typeof body.audio === "object" ? body.audio : {};
  const base64 = normalizeText(audio.base64, "音频内容", 22 * 1024 * 1024);
  const mimeType = String(audio.mimeType || "audio/webm").trim().slice(0, 100);
  const fileName = path.basename(String(audio.fileName || "voice.webm")).slice(0, 200) || "voice.webm";
  const size = Buffer.from(base64, "base64").length;
  if (size === 0 || size > 15 * 1024 * 1024) throw createHttpError(413, "音频大小必须在 15MB 以内");
  return { ...settings, voiceModel, audio: { base64, mimeType, fileName } };
}

function normalizeTtsRequest(body) {
  const provider = String(body.ttsProvider || body.provider || "edge").trim();
  if (!["edge", GEMINI_PROVIDER, GOOGLE_CLOUD_TTS_PROVIDER].includes(provider)) throw createHttpError(400, "不支持的 TTS 服务");
  return {
    provider,
    model: normalizeText(body.ttsModel || body.model || "gemini-3.8-flash-tts", "TTS模型", 200),
    voice: normalizeText(body.ttsVoice || "Kore", "TTS音色", 100),
    style: String(body.ttsStyle || "").trim().slice(0, 500),
    languageCode: String(body.ttsLanguageCode || "es-MX").trim().slice(0, 40),
    format: body.ttsFormat === "mp3" ? "mp3" : "wav",
    sampleRate: normalizeInteger(body.ttsSampleRate, 24000, 8000, 48000),
    speakingRate: normalizeNumber(body.ttsSpeakingRate, 1, 0.25, 4),
    pitch: normalizeNumber(body.ttsPitch, 0, -20, 20),
    volumeGainDb: normalizeNumber(body.ttsVolumeGainDb, 0, -96, 16),
    text: normalizeText(body.text, "朗读文字", 5000),
  };
}

function getProviderKey(provider) {
  const names = {
    [GEMINI_PROVIDER]: ["GEMINI_API_KEY", GEMINI_API_KEY],
    [GOOGLE_CLOUD_TTS_PROVIDER]: ["GOOGLE_CLOUD_TTS_API_KEY", GOOGLE_CLOUD_TTS_API_KEY],
  };
  const [name, fallback] = names[provider] || ["OPENAI_API_KEY", OPENAI_API_KEY];
  const key = runtime.secret(name, fallback);
  if (!key) throw exposedHttpError(503, `${name} 尚未在 Docker 配置中设置`);
  return key;
}

function createGenerationConfig(settings, model) {
  const config = { temperature: settings.temperature };
  if (settings.maxOutputTokens > 0) config.maxOutputTokens = settings.maxOutputTokens;
  const thinkingConfig = createGeminiThinkingConfig(model, settings.thinkingMode);
  if (thinkingConfig) config.thinkingConfig = thinkingConfig;
  return config;
}

function createGeminiThinkingConfig(model, mode) {
  if (mode === "auto" || !isSupportedGeminiModelId(model)) return null;
  if (mode === "deep") return { thinkingLevel: "HIGH" };
  return { thinkingLevel: supportsMinimalThinkingLevel(model) ? "MINIMAL" : "LOW" };
}

function createOpenAiReasoningEffort(model, mode) {
  if (mode === "auto" || !/^(?:o\d|gpt-5)/i.test(model)) return null;
  return mode === "deep" ? "high" : "low";
}

function supportsMinimalThinkingLevel(model) {
  return /^gemini-(?:3-flash-preview|3\.(?:1-flash-lite|5-flash(?:-lite)?|6-flash))/i.test(model);
}

function isSupportedGeminiModelId(modelId) {
  const match = String(modelId || "").replace(/^models\//, "").match(/^gemini-(\d+)(?:\.(\d+))?/i);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2] || 0);
  return major > 3 || (major === 3 && minor >= 5);
}

function isGeminiGenerationModel(model, modelId) {
  const id = String(modelId || "").toLowerCase();
  if (!/^gemini-[a-z0-9][a-z0-9._-]*$/i.test(id)) return false;
  return Array.isArray(model?.supportedGenerationMethods) && model.supportedGenerationMethods.includes("generateContent");
}

function defaultModelFor(provider, kind) {
  const policy = runtime.effective().config.ai;
  if (policy[kind === "voice" ? "voiceModel" : "model"]) return policy[kind === "voice" ? "voiceModel" : "model"];
  const config = getRuntimeModelConfig();
  if (provider === GEMINI_PROVIDER) {
    return kind === "voice" ? config.GEMINI_DEFAULT_VOICE_MODEL : config.GEMINI_DEFAULT_TEXT_MODEL;
  }
  return kind === "voice" ? config.OPENAI_DEFAULT_VOICE_MODEL : config.OPENAI_DEFAULT_TEXT_MODEL;
}

function createDefaultModelSummary(config = getRuntimeModelConfig()) {
  return {
    [GEMINI_PROVIDER]: { text: config.GEMINI_DEFAULT_TEXT_MODEL, voice: config.GEMINI_DEFAULT_VOICE_MODEL },
    [OPENAI_RESPONSES_PROVIDER]: { text: config.OPENAI_DEFAULT_TEXT_MODEL, voice: config.OPENAI_DEFAULT_VOICE_MODEL },
    [OPENAI_CHAT_PROVIDER]: { text: config.OPENAI_DEFAULT_TEXT_MODEL, voice: config.OPENAI_DEFAULT_VOICE_MODEL }
  };
}

function fallbackModelFor(provider, kind) {
  const policy = runtime.effective().config.ai;
  if (Object.hasOwn(policy, kind === "voice" ? "fallbackVoiceModel" : "fallbackModel")) return policy[kind === "voice" ? "fallbackVoiceModel" : "fallbackModel"];
  const config = getRuntimeModelConfig();
  if (provider === GEMINI_PROVIDER) {
    return kind === "voice" ? config.GEMINI_FALLBACK_VOICE_MODEL : config.GEMINI_FALLBACK_TEXT_MODEL;
  }
  return kind === "voice" ? config.OPENAI_FALLBACK_VOICE_MODEL : config.OPENAI_FALLBACK_TEXT_MODEL;
}

function createFallbackModelSummary(config = getRuntimeModelConfig()) {
  return {
    [GEMINI_PROVIDER]: { text: config.GEMINI_FALLBACK_TEXT_MODEL, voice: config.GEMINI_FALLBACK_VOICE_MODEL },
    [OPENAI_RESPONSES_PROVIDER]: { text: config.OPENAI_FALLBACK_TEXT_MODEL, voice: config.OPENAI_FALLBACK_VOICE_MODEL },
    [OPENAI_CHAT_PROVIDER]: { text: config.OPENAI_FALLBACK_TEXT_MODEL, voice: config.OPENAI_FALLBACK_VOICE_MODEL }
  };
}

function createClientModelConfig(config = runtime.effective().config) {
  const defaults = createDefaultModelSummary();
  const fallbacks = createFallbackModelSummary();
  const cachePolicy = getRuntimeOperationalConfig();
  const ai = config?.ai && typeof config.ai === "object" ? config.ai : {};
  const provider = normalizeProvider(ai.apiFormat || ai.provider || GEMINI_PROVIDER);
  const family = provider === GEMINI_PROVIDER ? GEMINI_PROVIDER : OPENAI_CHAT_PROVIDER;
  const effectiveAi = {
    model: ai.model || defaults[family].text,
    voiceModel: ai.voiceModel || defaults[family].voice,
    fallbackModel: Object.hasOwn(ai, "fallbackModel") ? ai.fallbackModel : fallbacks[family].text,
    fallbackVoiceModel: Object.hasOwn(ai, "fallbackVoiceModel") ? ai.fallbackVoiceModel : fallbacks[family].voice,
    cacheTtlDays: ai.cacheTtlDays || cachePolicy.CACHE_DEFAULT_TTL_DAYS,
  };
  const snapshot = { defaultModels: defaults, fallbackModels: fallbacks, cachePolicy, effectiveAi };
  return { ...snapshot, version: crypto.createHash("sha256").update(JSON.stringify(snapshot)).digest("hex").slice(0, 24) };
}

function getRuntimeModelConfig() {
  if (!RUNTIME_MODEL_CONFIG_PATH) return runtimeModelConfig;
  try {
    const source = fs.readFileSync(RUNTIME_MODEL_CONFIG_PATH, "utf8");
    if (source === runtimeModelConfigSource) {runtimeModelConfigError="";return runtimeModelConfig;}
    const values = parseRuntimeEnv(source);
    const next = {};
    for (const key of MODEL_CONFIG_KEYS) {
      next[key] = normalizeRuntimeModel(values[key], STATIC_MODEL_CONFIG[key], key);
    }
    const operational = {};
    for (const key of OPERATIONAL_CONFIG_KEYS) {
      const fallback = STATIC_OPERATIONAL_CONFIG[key];
      const minimum = key === "CACHE_DEFAULT_TTL_DAYS" ? 1 : 1_000;
      const maximum = key === "CACHE_DEFAULT_TTL_DAYS" ? 365 : 1_000_000;
      const raw = values[key];
      if(raw===undefined || raw==="") operational[key]=fallback;
      else {
        const number=Number(raw);
        if(!/^\d+$/.test(raw) || !Number.isSafeInteger(number) || number<minimum || number>maximum)
          throw new Error(`${key} 必须为 ${minimum}–${maximum} 的整数`);
        operational[key]=number;
      }
    }
    runtimeModelConfig = Object.freeze(next);
    runtimeOperationalConfig = Object.freeze(operational);
    runtimeModelConfigSource = source;
    runtimeModelConfigError = "";
    logEvent("model_config_reloaded", {
      defaultModels: createDefaultModelSummary(runtimeModelConfig),
      fallbackModels: createFallbackModelSummary(runtimeModelConfig),
      cachePolicy: runtimeOperationalConfig
    });
  } catch (error) {
    const message = String(error?.message || error);
    if (message !== runtimeModelConfigError) {
      runtimeModelConfigError = message;
      logEvent("model_config_reload_failed", { error: message.slice(0, 500) });
    }
  }
  return runtimeModelConfig;
}

function getRuntimeOperationalConfig() {
  getRuntimeModelConfig();
  return runtimeOperationalConfig;
}

function editableRuntimeModelConfig() {
  const models=getRuntimeModelConfig();
  return {
    pathConfigured:Boolean(RUNTIME_MODEL_CONFIG_PATH),
    stale:Boolean(runtimeModelConfigError),
    config:Object.fromEntries([...MODEL_CONFIG_KEYS,...OPERATIONAL_CONFIG_KEYS].map(key=>[key,models[key] ?? runtimeOperationalConfig[key]])),
    diagnostic:runtimeModelConfigError?{message:runtimeModelConfigError}:null,
  };
}

function saveRuntimeModelConfig(value) {
  if(!RUNTIME_MODEL_CONFIG_PATH)throw Object.assign(new Error("未配置 RUNTIME_MODEL_CONFIG_PATH，无法保存模型热配置"),{statusCode:409});
  if(!value || typeof value!=="object" || Array.isArray(value))throw Object.assign(new Error("模型热配置必须是对象"),{statusCode:400});
  const next={};
  for(const [key,item] of Object.entries(value)){
    if(!MODEL_CONFIG_KEYS.includes(key) && !OPERATIONAL_CONFIG_KEYS.includes(key))throw Object.assign(new Error("不允许修改的模型配置字段："+key),{statusCode:400});
    if(MODEL_CONFIG_KEYS.includes(key))next[key]=normalizeRuntimeModel(item,STATIC_MODEL_CONFIG[key],key);
    else {
      const min=key==="CACHE_DEFAULT_TTL_DAYS"?1:1000,max=key==="CACHE_DEFAULT_TTL_DAYS"?365:1000000,number=Number(item);
      if(!Number.isSafeInteger(number) || number<min || number>max)throw Object.assign(new Error(`${key} 必须为 ${min}–${max} 的整数`),{statusCode:400});
      next[key]=number;
    }
  }
  let source;
  try{source=fs.readFileSync(RUNTIME_MODEL_CONFIG_PATH,"utf8");}catch(error){throw Object.assign(new Error("模型配置文件无法读取："+error.message),{statusCode:409});}
  const lines=source.split(/\r?\n/),written=new Set();
  for(let i=0;i<lines.length;i++){
    const match=lines[i].match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if(!match || !Object.hasOwn(next,match[1]))continue;
    lines[i]=`${match[1]}=${next[match[1]]}`;written.add(match[1]);
  }
  const missing=Object.keys(next).filter(key=>!written.has(key));
  if(missing.length){if(lines.length && lines.at(-1)!=="")lines.push("");for(const key of missing)lines.push(`${key}=${next[key]}`);}
  const temp=`${RUNTIME_MODEL_CONFIG_PATH}.admin-${process.pid}-${Date.now()}.tmp`;
  try{fs.writeFileSync(temp,lines.join("\n"),{encoding:"utf8",mode:0o600});fs.renameSync(temp,RUNTIME_MODEL_CONFIG_PATH);}catch(error){try{fs.rmSync(temp,{force:true});}catch{}throw Object.assign(new Error("模型配置保存失败："+error.message),{statusCode:409});}
  runtimeModelConfigSource=null;runtimeModelConfigError="";getRuntimeModelConfig();
  return editableRuntimeModelConfig();
}

function parseRuntimeEnv(source) {
  const values = {};
  for (const rawLine of String(source || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    // 只解析热字段；无关密钥中的引号不会阻断模型和缓存参数的热加载。
    if(!MODEL_CONFIG_KEYS.includes(match[1]) && !OPERATIONAL_CONFIG_KEYS.includes(match[1]))continue;
    let value = match[2].trim();
    if (value.startsWith('"') || value.startsWith("'")) {
      const quoted=value.match(/^(['"])(.*?)\1\s*(?:#.*)?$/);
      if(!quoted)throw new Error(".env 中 "+match[1]+" 的引号未闭合或格式无效");
      value = quoted[2];
    } else {
      value = value.replace(/\s+#.*$/, "").trim();
    }
    values[match[1]] = value;
  }
  return values;
}

function normalizeRuntimeModel(value, fallback, key) {
  const model = String(value || fallback).trim();
  if (!model || model.length > 200 || /[\r\n]/.test(model) || /\$\{/.test(model)) {
    throw new Error(`${key} 的模型名称无效`);
  }
  return model;
}

function normalizeDefaultModel(value, fallback) {
  const model = String(value || fallback).trim();
  if (!model || model.length > 200) {
    console.error(`默认模型名称无效：${model || "(空)"}`);
    process.exit(1);
  }
  return model;
}

function isOpenAiTextModel(id) {
  return /^(?:gpt-|o\d|chatgpt)/i.test(id) && !/(?:transcrib|whisper|audio|tts|realtime|image|embedding|moderation)/i.test(id);
}

function compareModels(left, right) {
  return right.id.localeCompare(left.id, undefined, { numeric: true, sensitivity: "base" });
}

function extractResponseText(payload) {
  if (typeof payload?.output_text === "string") return payload.output_text.trim();
  const pieces = [];
  for (const item of payload?.output || []) {
    for (const content of item?.content || []) if (typeof content?.text === "string") pieces.push(content.text);
  }
  return pieces.join("\n").trim();
}

function extractGeminiText(payload) {
  const parts = payload?.candidates?.[0]?.content?.parts || [];
  return parts.filter((part) => !part?.thought && typeof part?.text === "string").map((part) => part.text).join("\n").trim();
}

function extractChatCompletionText(payload) {
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) return content.map((part) => part?.text || "").join("").trim();
  return "";
}

function requireAiText(text) {
  if (!text) throw exposedHttpError(502, "AI 接口没有返回文字内容");
  return text;
}

function applyHeaders(response) {
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options","DENY");
  response.setHeader("X-Permitted-Cross-Domain-Policies","none");
  response.setHeader("Cross-Origin-Opener-Policy","same-origin");
  response.setHeader("Referrer-Policy","no-referrer");
  response.setHeader("Permissions-Policy","camera=(), microphone=(), geolocation=()");
}

function logEvent(event, details = {}) {
  console.log(JSON.stringify({
    time: new Date().toISOString(),
    event,
    ...details
  }));
}

function isAuthorized(request, expectedToken = API_TOKEN) {
  return validBearer(request,expectedToken);
}

function sendJson(response, status, payload) {
  response.writeHead(status);
  response.end(JSON.stringify(payload));
}

async function readJson(request,maximumBytes=MAX_BODY_BYTES) {
  const length=Number(request.headers["content-length"]);
  if(Number.isFinite(length) && length>maximumBytes){request.resume();throw createHttpError(413,"请求内容过大");}
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maximumBytes) throw createHttpError(413, "请求内容过大");
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw createHttpError(400, "请求 JSON 格式无效");
  }
}

function normalizeProvider(value) {
  const provider = String(value || "").trim();
  if (!PROVIDERS.has(provider)) throw createHttpError(400, "不支持的 AI 接口方式");
  return provider;
}

function normalizeText(value, label, maximumLength) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw createHttpError(400, `${label}不能为空`);
  if (text.length > maximumLength) throw createHttpError(413, `${label}过长`);
  return text;
}

function normalizeNamespace(value) {
  const namespace = String(value || "default").trim();
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(namespace)) throw createHttpError(400, "缓存命名空间格式无效");
  return namespace;
}

function normalizeKeys(value) {
  if (!Array.isArray(value)) throw createHttpError(400, "keys 必须是数组");
  const keys = Array.from(new Set(value.map((key) => String(key || "").trim()).filter(Boolean)));
  if (keys.length > MAX_BATCH_SIZE) throw createHttpError(400, `单次最多处理 ${MAX_BATCH_SIZE} 个缓存键`);
  for (const key of keys) {
    if (!/^[a-z0-9-]{3,80}:[a-f0-9]{64}$/i.test(key)) throw createHttpError(400, "缓存键格式无效");
  }
  return keys;
}

function normalizeEntries(value) {
  if (!Array.isArray(value) || value.length === 0) throw createHttpError(400, "entries 必须是非空数组");
  if (value.length > MAX_BATCH_SIZE) throw createHttpError(400, `单次最多写入 ${MAX_BATCH_SIZE} 条缓存`);
  return value.map((entry) => {
    const [key] = normalizeKeys([entry?.key]);
    const cacheValue = typeof entry?.value === "string" ? entry.value : "";
    if (!cacheValue) throw createHttpError(400, "缓存内容不能为空");
    if (cacheValue.length > MAX_VALUE_LENGTH) throw createHttpError(413, "单条缓存内容过大");
    return { key, value: cacheValue };
  });
}

function normalizeUrl(value, fallback) {
  const raw = String(value || fallback || "").trim().replace(/\/+$/, "");
  try {
    const url = new URL(raw);
    if (!/^https?:$/.test(url.protocol)) throw new Error();
    return url.toString().replace(/\/+$/, "");
  } catch {
    console.error(`AI 接口地址无效：${raw}`);
    process.exit(1);
  }
}

function normalizeInteger(value, fallback, minimum, maximum) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < minimum || number > maximum) return fallback;
  return number;
}

function normalizeNumber(value, fallback, minimum, maximum) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < minimum || number > maximum) return fallback;
  return number;
}

function createHttpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function exposedHttpError(statusCode, message) {
  const error = createHttpError(statusCode, message);
  error.expose = true;
  return error;
}
