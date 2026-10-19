const languages = new Set(["auto", "zh-CN", "zh-TW", "en", "es", "pt", "fr", "de", "it", "ja", "ko", "ru", "ar", "hi", "id", "vi", "th", "tr"]);
// No chat text is logged. Use Cloud Translation v2 when a server API key exists; keep free Google as compatibility fallback.
export async function translateText(body, config, runtime, generate, request = fetch, report = ()=>{}) {
  const text = String(body.text || "").trim(), source = body.source || "auto", target = body.target || "zh-CN";
  const bad = (message) => { throw Object.assign(new Error(message), { statusCode: 400 }); };
  if (!text || text.length > 20000 || !languages.has(source) || !languages.has(target) || target === "auto") bad("翻译内容或语言无效");
  if (source === target) return text;
  const service = config.translationService || {};
  const providers = [...new Set([service.provider || "google", ...(service.fallbackOrder || [])])];
  const failures=[];
  for (const provider of providers) {
    const providerStartedAt = performance.now();
    const reportResult = (details) => {
      try { report({ provider, source, target, proxyConfigured: Boolean(runtime.secret("SOCKS5_PROXY")), ...details }); }
      catch (_) { /* Diagnostics must never change translation results. */ }
    };
    try {
      if (provider === "google") {
        let result = "";
        const chars = Array.from(text);
        const apiKey = runtime.secret("GOOGLE_TRANSLATE_API_KEY");
        for (let i = 0; i < chars.length; i += 1200) {
          const chunk = chars.slice(i,i+1200).join("");
          let url, options;
          if (apiKey) {
            const q = new URLSearchParams({key:apiKey});
            url = `https://translation.googleapis.com/language/translate/v2?${q}`;
            options = {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({q:[chunk],target,...(source !== "auto" ? {source} : {}),format:"text"}),signal:AbortSignal.timeout(20000)};
          } else {
            const q = new URLSearchParams({ client: "gtx", sl: source, tl: target, dt: "t", dj: "1", q: chunk });
            url = `https://translate.googleapis.com/translate_a/single?${q}`;
            options = {signal:AbortSignal.timeout(20000)};
          }
          const response = await request(url, options);
          if (!response.ok) throw Object.assign(new Error("Google 翻译请求失败"),{upstreamStatus:response.status});
          const data = await response.json();
          const value = apiKey
            ? data.data?.translations?.map(item=>item.translatedText || "").join("")
            : data.sentences?.map(s=>s.trans || "").join("") || (Array.isArray(data[0]) ? data[0].map(s=>s[0] || "").join("") : "");
          if (!value?.trim()) throw Object.assign(new Error("译文为空"),{translationReason:'empty_response'});
          result += value;
        }
        reportResult({ outcome: "success", durationMs: Math.round(performance.now() - providerStartedAt) });
        return result.trim();
      }
      const prompt = `Translate from ${source} to ${target}. Return only the translation, preserving meaning and formatting.`;
      if (provider === "gemini") {
        const result=await generate({ provider: "gemini", prompt, text, model: service.geminiModel });
        if(typeof result!=="string" || !result.trim())throw Object.assign(new Error("译文为空"),{translationReason:'empty_response'});
        reportResult({ outcome: "success", durationMs: Math.round(performance.now() - providerStartedAt) });
        return result.trim();
      }
      if (!["groq", "zhipu"].includes(provider)) bad("翻译供应商无效");
      const key = runtime.secret(provider === "groq" ? "GROQ_API_KEY" : "ZHIPU_API_KEY");
      if (!key) throw Object.assign(new Error("服务端尚未配置翻译密钥"),{translationReason:'missing_key'});
      const baseUrl = provider === "groq"
        ? runtime.secret("GROQ_API_BASE_URL", "https://api.groq.com/openai/v1")
        : runtime.secret("ZHIPU_API_BASE_URL", "https://open.bigmodel.cn/api/paas/v4");
      if(!baseUrl)throw Object.assign(new Error("服务端尚未配置翻译接口地址"),{translationReason:'missing_endpoint'});
      const url = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
      const response = await request(url, { method: "POST", signal: AbortSignal.timeout(30000), headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, body: JSON.stringify({ model: service[`${provider}Model`] || (provider === "groq" ? "llama-3.3-70b-versatile" : "GLM-4-Flash"), messages: [{role:"system",content:prompt},{role:"user",content:text}] }) }, provider);
      if (!response.ok) throw Object.assign(new Error("翻译上游请求失败"),{upstreamStatus:response.status});
      const result = (await response.json()).choices?.[0]?.message?.content;
      if (typeof result!=="string" || !result.trim()) throw Object.assign(new Error("译文为空"),{translationReason:'empty_response'});
      reportResult({ outcome: "success", durationMs: Math.round(performance.now() - providerStartedAt) });
      return result.trim();
    } catch(error) {
      // 只记录状态、语言和白名单错误码，不包含消息正文、URL、密钥或代理凭据。
      const upstreamStatus=Number(error.upstreamStatus)||undefined;
      const networkCode=[error.cause?.code,error.code].find(code=>['ECONNREFUSED','ECONNRESET','ENOTFOUND','ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT','UND_ERR_SOCKET','CERT_HAS_EXPIRED','UNABLE_TO_VERIFY_LEAF_SIGNATURE'].includes(code));
      const reason=error.translationReason || (upstreamStatus?'http_error':error instanceof SyntaxError?'invalid_json':['TimeoutError','AbortError'].includes(error.name)?'timeout':'network_error');
      const failure={provider,outcome:"failure",reason,durationMs:Math.round(performance.now()-providerStartedAt),...(upstreamStatus?{upstreamStatus}:{}),...(networkCode?{networkCode}:{}),source,target,proxyConfigured:Boolean(runtime.secret('SOCKS5_PROXY'))};
      failures.push(failure);report(failure);
    }
  }
  const names={google:'Google',gemini:'Gemini',groq:'Groq',zhipu:'智谱'};
  const reasons={empty_response:'译文为空',missing_key:'未配置密钥',missing_endpoint:'未配置地址',invalid_json:'上游返回非JSON',timeout:'请求超时',network_error:'网络或代理请求失败'};
  const detail=failures.map(item=>`${names[item.provider] || '翻译上游'}：${item.upstreamStatus?'HTTP '+item.upstreamStatus:reasons[item.reason] || '请求失败'}${item.networkCode?' ('+item.networkCode+')':''}`).join('；');
  throw Object.assign(new Error("翻译服务暂不可用，原文未发送。"+detail), { statusCode: 502, expose: true });
}
