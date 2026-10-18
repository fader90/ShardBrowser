(function () {
  "use strict";

  const CACHE_KEY = "shardx.webAssistant.edgeVoices.v1";
  const RULE_ID = 42171;
  const SOCKET_ERROR_GRACE_MS = 250;
  const MAX_TEXT = 5000;
  const MAX_AUDIO = 8 * 1024 * 1024;
  let voicesCache;
  let voicesRequest;
  let rulesRequest;
  let busy = false;
  const config = globalThis.ShardXEdgeCore({}).config;

  function randomHex(length) {
    const bytes = new Uint8Array(Math.ceil(length / 2));
    if (globalThis.crypto?.getRandomValues) {
      globalThis.crypto.getRandomValues(bytes);
    } else {
      for (let index = 0; index < bytes.length; index++) bytes[index] = Math.floor(Math.random() * 256);
    }
    return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("").slice(0, length);
  }

  function storage(method, value) {
    return new Promise((resolve, reject) => {
      chrome.storage.local[method](value, result => {
        const error = chrome.runtime.lastError;
        error ? reject(new Error(error.message)) : resolve(result);
      });
    });
  }

  function normalizeVoices(list) {
    if (!Array.isArray(list)) return [];
    return list.filter(voice => /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]+){1,5}$/.test(voice?.ShortName)
      && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]+){1,3}$/.test(voice.Locale)
      && ["Male", "Female"].includes(voice.Gender)).map(voice => ({
      ShortName: voice.ShortName, Locale: voice.Locale, Gender: voice.Gender,
      FriendlyName: String(voice.FriendlyName || voice.ShortName).slice(0, 200),
    }));
  }

  async function listVoices(refresh = false) {
    if (voicesRequest) return voicesRequest;
    voicesRequest = (async () => {
      if (!voicesCache) {
        try { voicesCache = (await storage("get", CACHE_KEY))[CACHE_KEY]; } catch { /* cache is optional */ }
      }
      const cached = normalizeVoices(voicesCache?.voices);
      if (!refresh && cached.length && Date.now() - voicesCache.at < 86400000) return { voices: cached, stale: false };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
      try {
        const response = await fetch(config.VOICE_LIST_URL, { signal: controller.signal, credentials: "omit" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const voices = normalizeVoices(await response.json());
        if (!voices.length) throw new Error("音色列表为空");
        voicesCache = { at: Date.now(), voices };
        try { await storage("set", { [CACHE_KEY]: voicesCache }); } catch { /* synthesis does not depend on disk cache */ }
        return { voices, stale: false };
      } catch (error) {
        if (cached.length) return { voices: cached, stale: true };
        throw new Error(`无法获取 Edge 音色列表，请检查网络后重试（${error.name === "AbortError" ? "请求超时" : error.message}）。`);
      } finally { clearTimeout(timer); }
    })();
    try { return await voicesRequest; } finally { voicesRequest = null; }
  }

  async function ensureHeaders() {
    if (!chrome.declarativeNetRequest?.updateSessionRules || !chrome.runtime.id) {
      throw new Error("当前浏览器不支持 Edge 语音所需的扩展请求头规则，请使用支持 MV3 declarativeNetRequest 的浏览器。");
    }
    if (!rulesRequest) {
      rulesRequest = chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [RULE_ID],
        addRules: [{
          id: RULE_ID, priority: 1,
          action: { type: "modifyHeaders", requestHeaders: [
            { header: "Origin", operation: "set", value: config.ORIGIN },
            { header: "User-Agent", operation: "set", value: config.USER_AGENT },
            { header: "Cookie", operation: "set", value: `muid=${randomHex(32).toUpperCase()};` },
            { header: "Pragma", operation: "set", value: "no-cache" },
            { header: "Cache-Control", operation: "set", value: "no-cache" },
            { header: "Accept-Language", operation: "set", value: config.ACCEPT_LANGUAGE },
          ] },
          condition: {
            urlFilter: "|wss://api.msedgeservices.com/tts/cognitiveservices/websocket/v1?",
            resourceTypes: ["websocket"],
            requestDomains: [new URL(config.WSS_URL).hostname],
          },
        }],
      }).catch(error => { rulesRequest = null; throw new Error(`Edge 语音请求头规则设置失败：${error.message}`); });
    }
    await rulesRequest;
  }

  function validate(input) {
    if (!input || typeof input.text !== "string" || !input.text.trim()) throw new Error("请输入要朗读的文字。");
    if (input.text.length > MAX_TEXT) throw new Error(`单次最多 ${MAX_TEXT} 个字符。`);
    if (!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]+){1,5}$/.test(input.voice || "")) throw new Error("请选择有效音色。");
    const prosody = {};
    for (const [name, min, max, unit] of [["rate", -50, 100, "%"], ["pitch", -50, 50, "Hz"], ["volume", -50, 50, "%"]]) {
      const value = input[name] === undefined ? 0 : Number(input[name]);
      if (!Number.isInteger(value) || value < min || value > max) throw new Error(`无效的 ${name} 参数。`);
      prosody[name] = `${value >= 0 ? "+" : ""}${value}${unit}`;
    }
    return { text: input.text.trim(), voice: input.voice, prosody };
  }

  function runCore(input) {
    return new Promise((resolve, reject) => {
      const timers = new Set();
      const sockets = new Set();
      const requests = new Set();
      let closed = false;
      const finish = (error, result) => {
        if (closed) return;
        closed = true;
        clearTimeout(deadline);
        clearInterval(keepAlive);
        timers.forEach(id => { clearTimeout(id); clearInterval(id); });
        sockets.forEach(socket => { try { socket.close(); } catch { /* already closed */ } });
        requests.forEach(controller => controller.abort());
        error ? reject(error) : resolve(result);
      };
      const deadline = setTimeout(() => finish(new Error("语音生成超时，请缩短文字或稍后重试。")), 60000);
      // Extension API activity keeps MV3's worker alive while upstream is quiet.
      const keepAlive = setInterval(() => {
        try { chrome.runtime.getPlatformInfo?.(() => { void chrome.runtime.lastError; }); } catch { /* worker shutting down */ }
      }, 20000);
      const host = {
        $option: { customVoice: input.voice, ...input.prosody },
        $log: { info() {}, error() {} },
        $data: { isData: value => typeof value?.toByteArray === "function" },
        $signal: { new: () => { const controller = new AbortController(); return { controller, send: () => controller.abort() }; } },
        $timer: {
          schedule(params) {
            if (closed) return null;
            let id;
            const handler = () => { if (!params.repeats) timers.delete(id); if (!closed) params.handler(); };
            id = (params.repeats ? setInterval : setTimeout)(handler, Math.max(1, params.interval * 1000));
            timers.add(id);
            return id;
          },
          invalidate(id) { clearTimeout(id); clearInterval(id); timers.delete(id); },
        },
        $http: { request(params) {
          if (closed) return;
          const controller = params.cancelSignal?.controller || new AbortController();
          requests.add(controller);
          const timer = setTimeout(() => controller.abort(), (params.timeout || 10) * 1000);
          fetch(params.url, { signal: controller.signal, credentials: "omit" }).then(response => {
            if (!closed) params.handler({ response: { statusCode: response.status, headers: Object.fromEntries(response.headers.entries()) } });
            response.body?.cancel().catch(() => {});
          }).catch(error => { if (!closed) params.handler({ error: { message: error.message } }); })
            .finally(() => { clearTimeout(timer); requests.delete(controller); });
        } },
        $websocket: { new(params) {
          let socket;
          let totalBytes = 0;
          let errorTimer = null;
          const handlers = {};
          const wrapper = {
            listenOpen: fn => { handlers.open = fn; },
            listenClose: fn => { handlers.close = fn; },
            listenError: fn => { handlers.error = fn; },
            listenReceiveString: fn => { handlers.text = fn; },
            listenReceiveData: fn => { handlers.data = fn; },
            open() {
              if (closed) return;
              socket = new WebSocket(params.url);
              sockets.add(socket);
              socket.binaryType = "arraybuffer";
              socket.onopen = () => { if (!closed) handlers.open?.(wrapper); };
              socket.onerror = event => {
                if (closed || errorTimer !== null) return;
                errorTimer = setTimeout(() => {
                  errorTimer = null;
                  if (closed) return;
                  const state = Number.isInteger(socket?.readyState) ? `，readyState ${socket.readyState}` : "";
                  const eventType = event?.type ? `，事件 ${event.type}` : "";
                  handlers.error?.(wrapper, { message: `Edge WebSocket 连接失败（浏览器可能拦截了微软握手${state}${eventType}）` });
                }, SOCKET_ERROR_GRACE_MS);
              };
              socket.onclose = event => {
                if (errorTimer !== null) { clearTimeout(errorTimer); errorTimer = null; }
                sockets.delete(socket);
                if (!closed) handlers.close?.(wrapper, event.code, event.reason);
              };
              socket.onmessage = event => {
                if (closed) return;
                if (typeof event.data === "string") { handlers.text?.(wrapper, event.data); return; }
                const bytes = new Uint8Array(event.data);
                totalBytes += bytes.length;
                if (totalBytes > MAX_AUDIO) { finish(new Error("生成音频超出 8 MB 限制，请缩短文字。")); return; }
                handlers.data?.(wrapper, { toByteArray: () => bytes });
              };
            },
            sendString: text => { if (!closed) socket.send(text); },
            close() {
              if (!socket) return;
              if (errorTimer !== null) { clearTimeout(errorTimer); errorTimer = null; }
              socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
              sockets.delete(socket);
              try { socket.close(); } catch { /* connection already gone */ }
            },
          };
          return wrapper;
        } },
      };
      try {
        const core = globalThis.ShardXEdgeCore(host);
        core.plugin.tts({ text: input.text, lang: input.voice.split("-")[0] }, response => {
          if (response.error) { finish(new Error(response.error.message || "Edge 语音生成失败。")); return; }
          const result = response.result;
          if (!result?.value || result.value.length > Math.ceil(MAX_AUDIO / 3) * 4) { finish(new Error("语音服务未返回有效音频。")); return; }
          finish(null, { base64: result.value, mime: "audio/mpeg", voice: input.voice, ...result.raw });
        });
      } catch (error) { finish(error); }
    });
  }

  async function generate(value) {
    const input = validate(value);
    if (busy) throw new Error("已有语音正在生成，请稍候。");
    busy = true;
    try {
      await ensureHeaders();
      return await runCore(input);
    } finally { busy = false; }
  }

  globalThis.ShardXEdgeTts = { listVoices, generate };
})();
