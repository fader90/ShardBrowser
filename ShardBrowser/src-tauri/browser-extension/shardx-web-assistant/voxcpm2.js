(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ShardXVoxCpm2 = api;
})(globalThis, function () {
  "use strict";
  const DEFAULT_ENDPOINT = "https://openapi.aivoiceapi.cn";
  const MAX_UPLOAD = 16 * 1024 * 1024;
  const MAX_AUDIO = 8 * 1024 * 1024;
  const EMOTIONS = { happy: "开心", angry: "愤怒", sad: "悲伤", afraid: "害怕", disgusted: "厌恶", melancholic: "忧郁", surprised: "惊讶", calm: "平静" };
  // Convenience mixes for the existing eight-dimensional API, not separate voices.
  const EMOTION_PRESETS = {
    professional: { name: "专业医生", emotion: { calm: 0.8, happy: 0.1 } },
    conversational: { name: "家常医生", emotion: { calm: 0.6, happy: 0.3 } },
    reassuring: { name: "温和安抚", emotion: { calm: 0.9, happy: 0.1 } },
    patient: { name: "耐心讲解", emotion: { calm: 0.8, happy: 0.2 } },
    encouraging: { name: "积极鼓励", emotion: { calm: 0.4, happy: 0.6 } },
    serious: { name: "认真提醒", emotion: { calm: 0.9, happy: 0 } }
  };
  const LANGUAGES = Object.entries({ es: "西班牙语", mandarin: "普通话", english: "英语", ja: "日语", ar: "阿拉伯语", sichuan: "四川话", northeast: "东北话", henan: "河南话", shaanxi: "陕西话", guizhou: "贵州话", yunnan: "云南话", guilin: "桂林话", jinan: "济南话", shijiazhuang: "石家庄话", gansu: "甘肃话", ningxia: "宁夏话", qingdao: "青岛话", yue: "粤语", nan: "闽南语", ug: "维吾尔语", bo: "藏语", mn: "蒙古语", kk: "哈萨克语", ky: "柯尔克孜语", ko: "韩语", fr: "法语", de: "德语", ru: "俄语", pt: "葡萄牙语", it: "意大利语", th: "泰语", vi: "越南语", id: "印尼语", ms: "马来语", hi: "印地语", fa: "波斯语", tr: "土耳其语", ur: "乌尔都语", bn: "孟加拉语", ta: "泰米尔语", nl: "荷兰语", pl: "波兰语", sv: "瑞典语", no: "挪威语", da: "丹麦语", fi: "芬兰语", el: "希腊语", cs: "捷克语", hu: "匈牙利语", uk: "乌克兰语", he: "希伯来语", fil: "菲律宾语", my: "缅甸语", km: "高棉语", lo: "老挝语", ne: "尼泊尔语", sw: "斯瓦希里语" });
  const object = value => value && typeof value === "object" && !Array.isArray(value) ? value : {};
  function normalize(value = {}) {
    const v = object(value);
    return { style: v.style === undefined ? "2" : String(v.style), language: v.language === undefined ? "es" : String(v.language), speed: v.speed === undefined ? 1.2 : Number(v.speed), genre: v.genre === undefined ? 0 : Number(v.genre), emotion: { ...object(v.emotion) }, emotionPreset: Object.hasOwn(EMOTION_PRESETS, v.emotionPreset) ? v.emotionPreset : "", emotionPath: String(v.emotionPath || "").trim(), audioOrigins: String(v.audioOrigins || "").trim() };
  }
  function baseUrl(value = DEFAULT_ENDPOINT) {
    let url;
    try { url = new URL(value); } catch { throw new Error("VoxCPM2 接口地址无效。"); }
    if (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))) throw new Error("VoxCPM2 接口须使用 HTTPS。");
    if (url.username || url.password || url.search || url.hash || url.pathname !== "/") throw new Error("VoxCPM2 地址只填写源地址，不含路径、查询参数或账号。");
    return url.origin;
  }
  function origins(value, endpoint) {
    const base = baseUrl(endpoint);
    const values = String(value || "").split(/[\s,]+/).filter(Boolean);
    if (values.length > 10) throw new Error("音频下载域名最多配置 10 个。");
    return new Set([base, ...values.map(baseUrl)]);
  }
  function validate(value) {
    const v = normalize(value);
    if (!["1", "2", "3"].includes(v.style)) throw new Error("请选择有效的 VoxCPM2 合成版本。");
    if (v.language && !LANGUAGES.some(([code]) => code === v.language)) throw new Error("VoxCPM2 目标语言无效。");
    if (v.language && !["mandarin", "english"].includes(v.language) && v.style === "1") throw new Error("该语言请使用 V2.5 或方言／多语言版本。");
    if (v.language && !["mandarin", "english", "ja", "es", "ar"].includes(v.language) && v.style !== "3") throw new Error("该语言需要方言／多语言版本。");
    if (!Number.isFinite(v.speed) || v.speed < 0.5 || v.speed > 2 || Math.abs(v.speed * 10 - Math.round(v.speed * 10)) > 1e-8) throw new Error("VoxCPM2 语速须为 0.5～2.0，步长 0.1。");
    if (![0, 1, 2].includes(v.genre)) throw new Error("VoxCPM2 情绪方式无效。");
    if (v.genre !== 0 && v.style !== "2") throw new Error("情绪控制仅支持 V2.5。");
    if (Object.entries(v.emotion).some(([key, n]) => !Object.hasOwn(EMOTIONS, key) || typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > 1)) throw new Error("情绪强度须为 0～1，且仅支持列出的八个维度。");
    if (v.genre === 2 && !v.emotionPath) throw new Error("请先上传情绪参考音频。");
    if (v.emotionPath.length > 500) throw new Error("情绪参考文件名过长。");
    return v;
  }
  function payload(config, text, audioId) {
    const v = validate(config);
    const content = String(text || "").trim();
    if (!content || content.length > 10000) throw new Error("VoxCPM2 朗读文字须为 1～10000 个字符。");
    if (!audioId || String(audioId).length > 200) throw new Error("请先选择并保存声音模型。");
    return { content, audioId: String(audioId), style: v.style, speed: v.speed, ...(v.language ? { targetSpeech: v.language } : {}), genre: v.genre, ...(v.genre === 1 ? { ext: v.emotion } : {}), ...(v.genre === 2 ? { emotionPath: v.emotionPath } : {}) };
  }
  function bytesToBase64(bytes) {
    let text = "";
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
  }
  function createClient({ endpoint = DEFAULT_ENDPOINT, apiKey = "", audioOrigins = "", fetch: fetcher = globalThis.fetch, permission = async (_origin) => {}, timeoutMs = 20000 } = {}) {
    const base = baseUrl(endpoint);
    const allowed = origins(audioOrigins, base);
    const clean = value => String(value || "").split(apiKey || "\0").join("[密钥]").replace(/([?&]sign=)[^\s&]+/gi, "$1[密钥]").slice(0, 500);
    async function call(path, options = {}, binary = false) {
      if (!apiKey) throw new Error("请配置 VoxCPM2 API Key。");
      const url = new URL(path, base);
      if (!allowed.has(url.origin) || url.username || url.password || url.hash) throw new Error("音频下载域名未授权，请在语音配置中添加该源地址后重试。");
      await permission(url.origin);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetcher(url.href, { ...options, headers: { ...options.headers, sign: apiKey }, credentials: "omit", redirect: "error", signal: controller.signal });
        if (!response.ok) throw new Error(`VoxCPM2 请求失败（HTTP ${response.status}）。`);
        if (binary) {
          if (Number(response.headers.get("content-length")) > MAX_AUDIO) throw new Error("生成音频超过插件 8 MiB 上限，请缩短文本。");
          const chunks = []; let size = 0;
          const reader = response.body?.getReader();
          if (!reader) throw new Error("音频下载响应没有可读内容。");
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              size += value.length;
              if (size > MAX_AUDIO) { await reader.cancel(); throw new Error("生成音频超过插件 8 MiB 上限，请缩短文本。"); }
              chunks.push(value);
            }
          } finally { reader.releaseLock(); }
          const bytes = new Uint8Array(size); let offset = 0;
          for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
          const tag = String.fromCharCode(...bytes.subarray(0, 12));
          const mime = tag.startsWith("RIFF") && tag.slice(8, 12) === "WAVE" ? "audio/wav"
            : (tag.startsWith("ID3") || (bytes.length >= 4 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) ? "audio/mpeg" : "";
          if (!mime) throw new Error("VoxCPM2 返回的不是有效 MP3/WAV 音频。");
          return { base64: bytesToBase64(bytes), mime };
        }
        let data;
        try { data = await response.json(); } catch { throw new Error("VoxCPM2 返回了非 JSON 响应。"); }
        if (data?.code !== 0) throw new Error(`VoxCPM2：${clean(data?.msg || "接口响应无效")}`);
        return data.data;
      } catch (error) {
        if (error.name === "AbortError") throw new Error("VoxCPM2 请求超时；已有任务请继续查询，不要重新生成。");
        throw new Error(clean(error.message || "VoxCPM2 网络请求失败。"));
      } finally { clearTimeout(timer); }
    }
    return {
      async voices() {
        const voices = [];
        const deadline = Date.now() + 40000;
        for (let page = 1; page <= 100; page++) {
          if (Date.now() > deadline) throw new Error("音色列表读取超时，请稍后刷新。");
          const data = await call(`/api/third/reference/list?page=${page}&pageSize=30`);
          if (!Array.isArray(data?.list)) throw new Error("VoxCPM2 音色列表响应无效。");
          for (const item of data.list) {
            if (typeof item.audioId !== "string" || !item.audioId || item.audioId.length > 200) throw new Error("VoxCPM2 返回了无效音色 ID。");
            if (!voices.some(v => v.ShortName === item.audioId)) voices.push({ ShortName: item.audioId, displayName: String(item.name || item.audioId).slice(0, 200), description: String(item.describe || "").slice(0, 500), Locale: "多语言", Gender: "" });
          }
          if (!data.list.length || (Number.isFinite(data.total) && page * 30 >= data.total) || data.list.length < 30) return { voices };
        }
        throw new Error("音色数量超过插件分页上限，请精简声音模型后重试。");
      },
      async upload({ kind, base64, filename, name, describe }) {
        if (!["reference", "emotion"].includes(kind)) throw new Error("音频上传类型无效。");
        if (typeof base64 !== "string" || base64.length > Math.ceil(MAX_UPLOAD / 3) * 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) throw new Error("参考音频最大支持 16 MiB。");
        let bytes;
        try { bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0)); } catch { throw new Error("参考音频编码无效。"); }
        const ext = String(filename || "").split(".").pop().toLowerCase();
        if (!bytes.length || bytes.length > MAX_UPLOAD || !["mp3", "wav", "m4a"].includes(ext)) throw new Error("请上传 16 MiB 以内的 MP3/WAV/M4A 文件。");
        const title = String(name || "").trim();
        if (kind === "reference" && (!title || title.length > 100)) throw new Error("声音模型名称须为 1～100 个字符。");
        const form = new FormData();
        form.append("file", new Blob([bytes], { type: ext === "wav" ? "audio/wav" : ext === "mp3" ? "audio/mpeg" : "audio/mp4" }), `reference.${ext}`);
        if (kind === "reference") { form.append("name", title); form.append("describe", String(describe || "").slice(0, 500)); }
        const result = await call(`/api/third/${kind === "reference" ? "reference/upload" : "file/uploadCustom"}`, { method: "POST", body: form });
        if (kind === "reference" ? !result?.audioId : !result?.emotionPath) throw new Error("音频上传响应缺少模型 ID 或情绪文件名。");
        return kind === "reference" ? { audioId: String(result.audioId), name: String(result.name || title) } : { emotionPath: String(result.emotionPath) };
      },
      async start(config, text, audioId) {
        const data = await call("/api/third/tts/create", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload(config, text, audioId)) });
        if (typeof data?.taskId !== "string" || !data.taskId || data.taskId.length > 200) throw new Error("VoxCPM2 未返回有效任务 ID，请检查任务列表后再提交。");
        return { taskId: data.taskId, status: 1 };
      },
      async result(taskId) {
        if (!taskId || String(taskId).length > 200) throw new Error("任务 ID 无效。");
        const data = await call(`/api/third/tts/result?taskId=${encodeURIComponent(taskId)}`);
        if (![1, 2, 3].includes(data?.status)) throw new Error("VoxCPM2 返回了未知任务状态。");
        if (data.status === 1) return { taskId, status: 1 };
        if (data.status === 3) return { taskId, status: 3, error: clean(data.message || "VoxCPM2 合成失败。") };
        if (!data.voiceUrl) throw new Error("已完成任务缺少音频下载地址。");
        return { taskId, status: 2, ...await call(data.voiceUrl, {}, true) };
      },
    };
  }
  return { DEFAULT_ENDPOINT, EMOTIONS, EMOTION_PRESETS, LANGUAGES, MAX_UPLOAD, normalize, validate, payload, baseUrl, origins, bytesToBase64, createClient };
});
