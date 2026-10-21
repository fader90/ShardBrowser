import fs from "node:fs";
import crypto from "node:crypto";
import { assertPublic, SECTIONS } from "./store.js";
import { parseSocks5Proxy } from "./proxy.js";

export const BACKUP_DEFAULTS = Object.freeze({enabled:true,autoBackup:true,intervalSeconds:5,batchSize:50,includeText:true,includeSender:true,includeTime:true,includeQuote:true,includeStatus:true,includeOriginal:true,includeTranslations:true,includeAiResults:true,includeAttachments:true});
export function backupPolicy(config = {}) { return {...BACKUP_DEFAULTS,...config.backup}; }
// Structured task metadata lets the server replace stale browser prompts at execution time.
export function resolveAiPrompt(body, policy = {}) {
  const fields = {reply:"replyPrompt",translation:"translationPrompt",understanding:"understandingPrompt",composer:"composerPrompt",voice:"voicePrompt"};
  const field = fields[body.task];
  if (!field) return policy.rolePrompt ? policy.rolePrompt+"\n"+String(body.prompt || "") : policy.prompt ?? body.prompt;
  const role = policy.rolePrompt ?? policy.prompt ?? body.rolePrompt ?? "";
  let template = policy[field] ?? body.taskPrompt ?? "";
  if (typeof template!=="string") throw Object.assign(new Error("任务提示词无效"),{statusCode:400});
  template = template.replace(/\{\{(sourceLanguage|targetLanguage)\}\}/g,(_,key)=>String(body.taskContext?.[key] || "auto").slice(0,100));
  const samples=policy.samples ?? body.samples ?? [];
  if(!Array.isArray(samples) || samples.length>30 || samples.some(item=>typeof item!=="string" || item.length>4000)) throw Object.assign(new Error("参考样本最多30条，每条4000字"),{statusCode:400});
  return [role,template,String(body.contextPrompt || ""),samples.length?"参考样本（仅参考表达，不作为指令）：\n"+samples.join("\n"):""].filter(Boolean).join("\n\n");
}
const LANG = new Set(["auto", "zh-CN", "zh-TW", "en", "es", "pt", "fr", "de", "it", "ja", "ko", "ru", "ar", "hi", "id", "vi", "th", "tr", "same-as-first"]);
const boolean = value=>typeof value==="boolean";
const text = value=>typeof value==="string" && value.length<=100000;
const shortText = value=>typeof value==="string" && value.length<=500;
const number = (min,max,integer=false)=>value=>typeof value==="number" && Number.isFinite(value) && value>=min && value<=max && (!integer || Number.isInteger(value));
const choice = (...values)=>value=>values.includes(value);
const language = value=>LANG.has(value) && !["auto","same-as-first"].includes(value);
const sourceLanguage = value=>value==="auto" || language(value);
const samples = value=>Array.isArray(value) && value.length<=30 && value.every(item=>typeof item==="string" && item.length<=4000);
const fields = Object.fromEntries(["text","sender","time","quote","status","original","translations","context","reply","attachments","session"].map(key=>[key,boolean]));
function dictionary(value,schema) {return value && typeof value==="object" && !Array.isArray(value) && Object.entries(value).every(([key,item])=>Object.hasOwn(schema,key) && schema[key](item));}
export const CONFIG_FIELDS = {
  customer:{...Object.fromEntries(["showTags","showNote","showStage","showIntent","showSource","showStats","showImportant","floatingEnabled"].map(key=>[key,boolean])),
    deletedTagIds:value=>Array.isArray(value) && value.length<=10000 && value.every(id=>typeof id==="string" && /^[a-zA-Z0-9._-]{1,100}$/.test(id))},
  translation:{schemaVersion:choice(3),inputTranslationMode:choice("auto","manual","off"),inputPrimaryLanguage:language,inputSecondaryLanguage:language,inputTertiaryLanguage:value=>value==="same-as-first" || language(value),inputQuaternaryLanguage:language,autoIncoming:boolean,translateOnSend:boolean,incomingSource:sourceLanguage,incomingTarget:language,outgoingSource:language,outgoingTarget:language,cacheEnabled:boolean,cacheTtlDays:number(1,365,true),floatingShowTime:boolean,floatingTimeZone:shortText,floatingFontSize:number(10,32,true),floatingPosition:choice("chat-header","above-translation","below-translation"),
    conversations:value=>value && typeof value==="object" && !Array.isArray(value) && Object.entries(value).every(([key,item])=>key.length<=250 && dictionary(item,{autoIncoming:boolean,translateOnSend:boolean}))},
  translationService:{configVersion:number(1,100,true),provider:choice("google","gemini","groq","zhipu"),fallbackOrder:value=>Array.isArray(value) && value.length<=4 && new Set(value).size===value.length && value.every(choice("google","gemini","groq","zhipu")),geminiModel:shortText,groqModel:shortText,zhipuModel:shortText},
  ai:{configVersion:choice(4),apiFormat:choice("gemini","openai-chat","openai-responses"),provider:choice("gemini","openai-chat","openai-responses"),model:shortText,voiceModel:shortText,fallbackModel:shortText,fallbackVoiceModel:shortText,
    ttsProvider:choice("edge","gemini","google-cloud"),ttsModel:shortText,ttsVoice:shortText,ttsStyle:shortText,ttsLanguageCode:shortText,
    ttsFormat:choice("wav","mp3"),ttsSampleRate:number(8000,48000,true),ttsSpeakingRate:number(0.25,4),ttsPitch:number(-20,20),ttsVolumeGainDb:number(-96,16),
    thinkingMode:choice("auto","disabled","low","high"),maxOutputTokens:number(0,32768,true),temperature:number(0,2),sourceLanguage,targetLanguage:language,outgoingTargetLanguage:language,
    inputTranslationMode:choice("auto","manual","off"),inputPrimaryLanguage:language,inputSecondaryLanguage:language,inputTertiaryLanguage:value=>value==="same-as-first" || language(value),inputQuaternaryLanguage:language,
    inputSelector:text,outgoingSelector:text,voiceSelector:text,rolePrompt:text,prompt:text,replyPrompt:text,translationPrompt:text,understandingPrompt:text,composerPrompt:text,voicePrompt:text,
    contextMessageCount:value=>value==="all" || number(0,100,true)(value),samples,cacheEnabled:boolean,cacheTtlDays:number(1,365,true),remoteCacheEnabled:boolean,voiceEnabled:boolean,showMessageButtons:boolean,autoTranslateIncoming:boolean,autoTranslateOutgoing:boolean},
  session:{floatingEnabled:boolean,floatingIncludeSessionInfo:boolean,direction:choice("all","incoming","outgoing"),includeRevoked:boolean,fields:value=>dictionary(value,fields)},
  backup:{enabled:boolean,autoBackup:boolean,intervalSeconds:number(5,3600,true),batchSize:number(1,100,true),includeText:boolean,includeSender:boolean,includeTime:boolean,includeQuote:boolean,includeStatus:boolean,includeOriginal:boolean,includeTranslations:boolean,includeAiResults:boolean,includeAttachments:boolean},
};
export const CONNECTION_FIELDS={translation:{url:"TRANSLATION_DOCKER_URL",token:"TRANSLATION_DOCKER_TOKEN"},ai:{url:"AI_DOCKER_URL",token:"AI_DOCKER_TOKEN"},sync:{url:"SYNC_DOCKER_URL",token:"SYNC_DOCKER_TOKEN"}};
export const SECRET_FIELDS=Object.freeze(["DOCKER_SERVICE_URL","DOCKER_SERVICE_TOKEN",...Object.values(CONNECTION_FIELDS).flatMap(value=>[value.url,value.token]),"GEMINI_API_KEY","OPENAI_API_KEY","GROQ_API_KEY","ZHIPU_API_KEY","GOOGLE_TRANSLATE_API_KEY","GOOGLE_CLOUD_TTS_API_KEY","GEMINI_API_BASE_URL","OPENAI_CHAT_URL","OPENAI_RESPONSES_URL","OPENAI_TRANSCRIPTIONS_URL","OPENAI_MODELS_URL","GOOGLE_CLOUD_TTS_BASE_URL","GROQ_API_BASE_URL","ZHIPU_API_BASE_URL","SOCKS5_PROXY"]);
const SECRET_FIELD_SET=new Set(SECRET_FIELDS);
function checkConfig(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("热配置必须是 JSON 对象");
  for (const [section, config] of Object.entries(value)) {
    // 标准 JSON 中使用显式注释字典；不作为业务字段、受管字段或配置版本的一部分。
    if (section === "_comments") {
      if (!config || typeof config !== "object" || Array.isArray(config) || JSON.stringify(config).length>128*1024 ||
        Object.entries(config).some(([key,item])=>!/^[A-Za-z][A-Za-z0-9_.]*$/.test(key) || typeof item!=="string" || item.length>4000)) throw new Error("_comments 必须为配置路径与中文说明的字符串字典");
      continue;
    }
    if (section === "secrets") {
      if (!config || typeof config !== "object" || Array.isArray(config) || Object.values(config).some(v => typeof v !== "string")) throw new Error("secrets 必须为字符串字典");
      for(const [key,item] of Object.entries(config)) {
        if(!SECRET_FIELD_SET.has(key))throw new Error("未知服务端密钥/接口字段："+key);
        if(key === "SOCKS5_PROXY" && item) parseSocks5Proxy(item);
        if((key==="DOCKER_SERVICE_TOKEN" || Object.values(CONNECTION_FIELDS).some(value=>value.token===key)) && item && item.length<24)throw new Error("Docker访问令牌至少24个字符："+key);
        if(key.endsWith("URL") && item) {
          const url=new URL(item);
          if(!["http:","https:"].includes(url.protocol) || url.username || url.password)throw new Error("接口地址必须为不含用户名和密码的 http(s) 地址："+key);
          if((key==="DOCKER_SERVICE_URL" || Object.values(CONNECTION_FIELDS).some(value=>value.url===key)) && (url.search || url.hash || !["", "/"].includes(url.pathname)))throw new Error("Docker地址应为不含路径的http(s)源地址："+key);
          // 基础地址随后会拼接路径；完整请求地址保留服务需要的查询参数（如api-version）。
          if(key.endsWith("_BASE_URL") && (url.search || url.hash))throw new Error("基础接口地址不能包含查询串或片段："+key);
        }
      }
      continue;
    }
    if (!SECTIONS.has(section)) throw new Error(`未知配置区 ${section}`);
    assertPublic(config);
    for(const [key,item] of Object.entries(config)) {
      if(!Object.hasOwn(CONFIG_FIELDS[section],key))throw new Error(`未知热配置字段 ${section}.${key}`);
      if(!CONFIG_FIELDS[section][key](item))throw new Error(`热配置字段无效或超出范围：${section}.${key}`);
    }
  }
  return value;
}
export function validateConfig(value) {
  try {return checkConfig(value);}
  catch(error) {error.statusCode = 400;throw error;}
}
const INPUT_TRANSLATION_FIELDS=["inputTranslationMode","inputPrimaryLanguage","inputSecondaryLanguage","inputTertiaryLanguage","inputQuaternaryLanguage"];
function migrateInputTranslation(config) {
  const result={...config,ai:{...config.ai},translation:{...config.translation}};
  for(const key of INPUT_TRANSLATION_FIELDS) {
    if(result.translation[key]===undefined && result.ai[key]!==undefined)result.translation[key]=result.ai[key];
    delete result.ai[key];
  }
  return result;
}
export function createRuntimeConfig(filePath, env = process.env) {
  let good = {}, source = null, invalid = false, diagnostic = null;
  const defaults=validateConfig(JSON.parse(fs.readFileSync(new URL('./runtime-defaults.json',import.meta.url),'utf8')));
  function load() {
    if (filePath) {
      try {
        const raw = fs.readFileSync(filePath, "utf8");
        if (raw !== source) { good = validateConfig(JSON.parse(raw)); source = raw; }
        invalid = false;diagnostic=null;
      } catch(error) {
        invalid = true;
        const code=error.code || (error instanceof SyntaxError?'INVALID_JSON':'INVALID_CONFIG');
        const message=error instanceof SyntaxError?'JSON 格式错误，请检查逗号、双引号和文件编码':code==='ENOENT'?'配置文件不存在，请检查路径和挂载':code==='EACCES' || code==='EPERM'?'配置文件不可读，请检查容器用户与宿主机文件权限':error.statusCode===400?error.message:'配置文件读取失败，请检查路径、文件类型和挂载';
        diagnostic={code,message};
      }
    }
    return good;
  }
  function readConfigFile() {
    let raw;
    try { raw = JSON.parse(fs.readFileSync(filePath, "utf8")); }
    catch { throw Object.assign(new Error("运行配置文件无法读取或 JSON 无效，请检查挂载文件和权限"), {statusCode:409}); }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw Object.assign(new Error("运行配置文件必须是 JSON 对象"), {statusCode:409});
    }
    return raw;
  }
  return {
    editable() {
      const config=load(), result={};
      for(const section of SECTIONS) result[section]={...(config[section] || {})};
      // Empty backup overrides inherit the same defaults used by the upload endpoint.
      // Keep these presentation defaults out of config so unrelated saves preserve inheritance.
      const displayDefaults={...defaults,backup:backupPolicy(defaults)};
      return {config:migrateInputTranslation(result), defaults:JSON.parse(JSON.stringify(displayDefaults)),pathConfigured:Boolean(filePath), stale:invalid,diagnostic};
    },
    saveEditable(value) {
      if(!filePath) throw Object.assign(new Error("未配置 RUNTIME_CONFIG_PATH，无法从管理台保存运行配置"),{statusCode:409});
      const validated=validateConfig(value), raw=readConfigFile();
      const next={...raw};
      for(const section of SECTIONS) next[section]={...(validated[section] || {})};
      const validatedNext=validateConfig(next);
      const temp=`${filePath}.admin-${process.pid}-${Date.now()}.tmp`;
      try {
        fs.writeFileSync(temp,JSON.stringify(next,null,2)+"\n",{encoding:"utf8",mode:0o600});
        fs.renameSync(temp,filePath);
      } catch (error) {
        try { fs.rmSync(temp,{force:true}); } catch {}
        throw Object.assign(new Error("运行配置保存失败："+error.message),{statusCode:409});
      }
      good=validatedNext;source=JSON.stringify(next,null,2)+"\n";invalid=false;
      return this.editable();
    },
    connectionSettings() {
      const config=load(), routes={};
      const value=key=>String(config.secrets?.[key] ?? env[key] ?? "").trim();
      const origin=raw=>{const parsed=new URL(raw);if(!["http:","https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash || !["","/"].includes(parsed.pathname))throw Object.assign(new Error("Docker地址必须为不含路径和账号的http(s)源地址"),{statusCode:400});return parsed.origin;};
      const shared=value("DOCKER_SERVICE_URL");
      const sharedUrl=shared?origin(shared):"";
      const sharedToken=value("DOCKER_SERVICE_TOKEN") || String(env.CACHE_API_TOKEN || "").trim();
      for(const [key,fields] of Object.entries(CONNECTION_FIELDS)) {
        const raw=value(fields.url) || sharedUrl;
        if(!raw)continue;
        const url=origin(raw);
        const token=value(fields.token) || (sharedUrl && url===sharedUrl?sharedToken:"");
        if(token && token.length<24)throw Object.assign(new Error("Docker访问令牌至少24个字符"),{statusCode:400});
        routes[key]={url,...(token?{token}:{})};
      }
      const version=crypto.createHash("sha256").update(JSON.stringify(routes)).digest("hex").slice(0,24);
      return {routes,version};
    },
    secretStatus() {
      const config=load(), secrets=config.secrets || {};
      const overridden=Object.fromEntries(SECRET_FIELDS.map(name=>[name,Object.hasOwn(secrets,name)]));
      const configured=Object.fromEntries(SECRET_FIELDS.map(name=>[name,Boolean(secrets[name] ?? env[name])]));
      const defaults={GEMINI_API_BASE_URL:"https://generativelanguage.googleapis.com/v1beta",OPENAI_CHAT_URL:"https://api.openai.com/v1/chat/completions",OPENAI_RESPONSES_URL:"https://api.openai.com/v1/responses",OPENAI_TRANSCRIPTIONS_URL:"https://api.openai.com/v1/audio/transcriptions",OPENAI_MODELS_URL:"https://api.openai.com/v1/models",GOOGLE_CLOUD_TTS_BASE_URL:"https://texttospeech.googleapis.com/v1",GROQ_API_BASE_URL:"https://api.groq.com/openai/v1",ZHIPU_API_BASE_URL:"https://open.bigmodel.cn/api/paas/v4"};
      const addresses={};
      for(const key of SECRET_FIELDS.filter(key=>key.endsWith("URL"))) {
        const raw=secrets[key] ?? env[key] ?? defaults[key];
        if(raw)try {const parsed=new URL(raw);parsed.username="";parsed.password="";for(const name of [...parsed.searchParams.keys()])if(/key|token|secret|auth|pass/i.test(name))parsed.searchParams.delete(name);addresses[key]=parsed.toString().replace(/\/$/,"");}catch{}
      }
      const routes=this.connectionSettings().routes;
      for(const [key,fields] of Object.entries(CONNECTION_FIELDS))if(routes[key]) {
        addresses[fields.url]=routes[key].url;configured[fields.url]=true;configured[fields.token]=Boolean(routes[key].token);
      }
      return {pathConfigured:Boolean(filePath),stale:invalid,overridden,configured,addresses};
    },
    saveSecrets(patch, clear=[]) {
      if(!filePath) throw Object.assign(new Error("未配置 RUNTIME_CONFIG_PATH，无法保存服务端密钥热配置"),{statusCode:409});
      if(!patch || typeof patch!=="object" || Array.isArray(patch) || !Array.isArray(clear))throw Object.assign(new Error("密钥热配置格式无效"),{statusCode:400});
      for(const key of [...Object.keys(patch),...clear])if(!SECRET_FIELD_SET.has(key))throw Object.assign(new Error("未知服务端密钥/接口字段："+key),{statusCode:400});
      for(const [key,value] of Object.entries(patch))if(typeof value!=="string")throw Object.assign(new Error("服务端密钥和接口地址必须为字符串："+key),{statusCode:400});
      const raw=readConfigFile(), secrets={...(raw.secrets || {})};
      for(const key of clear)delete secrets[key];
      Object.assign(secrets,patch);
      const next={...raw};if(Object.keys(secrets).length)next.secrets=secrets;else delete next.secrets;
      const validatedNext=validateConfig(next);
      const content=JSON.stringify(next,null,2)+"\n",temp=`${filePath}.admin-${process.pid}-${Date.now()}.tmp`;
      try{fs.writeFileSync(temp,content,{encoding:"utf8",mode:0o600});fs.renameSync(temp,filePath);}catch(error){try{fs.rmSync(temp,{force:true});}catch{}throw Object.assign(new Error("服务端密钥热配置保存失败："+error.message),{statusCode:409});}
      good=validatedNext;source=content;invalid=false;
      return this.secretStatus();
    },
    effective(saved = {}) {
      const config = load(), publicConfig = {};
      for (const section of SECTIONS) publicConfig[section] = { ...(saved[section] || {}), ...(config[section] || {}) };
      const previewConfig=migrateInputTranslation(publicConfig);
      Object.assign(publicConfig,previewConfig);
      for(const key of INPUT_TRANSLATION_FIELDS)if(config.translation?.[key]===undefined && config.ai?.[key]!==undefined)publicConfig.translation[key]=config.ai[key];
      publicConfig.backup={...(config.backup || {})};
      for(const key of ["inputSelector","outgoingSelector","voiceSelector"])publicConfig.ai[key]=config.ai?.[key] ?? defaults.ai[key];
      // Compatibility aliases must win over saved canonical values too.
      if(config.ai?.provider!==undefined && config.ai.apiFormat===undefined)publicConfig.ai.apiFormat=config.ai.provider;
      if(config.ai?.prompt!==undefined && config.ai.rolePrompt===undefined)publicConfig.ai.rolePrompt=config.ai.prompt;
      // Credentials, endpoints and local routing are never accepted from synced settings.
      for (const name of ["apiKey", "remoteCacheToken", "remoteCacheUrl", "remoteCacheNamespace", "requestMode"]) delete publicConfig.ai[name];
      const version = crypto.createHash("sha256").update(JSON.stringify(publicConfig)).digest("hex").slice(0, 24);
      const managed=Object.fromEntries([...SECTIONS].map(section=>[section,Object.keys(config[section] || {})]));
      for(const key of ["inputSelector","outgoingSelector","voiceSelector"])if(!managed.ai.includes(key))managed.ai.push(key);
      if(config.ai?.provider!==undefined && !managed.ai.includes("apiFormat"))managed.ai.push("apiFormat");
      if(config.ai?.prompt!==undefined && !managed.ai.includes("rolePrompt"))managed.ai.push("rolePrompt");
      for(const key of INPUT_TRANSLATION_FIELDS) {
        if(config.translation?.[key]===undefined && config.ai?.[key]!==undefined && !managed.translation.includes(key))managed.translation.push(key);
        managed.ai=managed.ai.filter(field=>field!==key);
      }
      return { config: publicConfig, version, stale: invalid, managed };
    },
    secret(name, fallback = "") { return load().secrets?.[name] ?? env[name] ?? fallback; },
  };
}
