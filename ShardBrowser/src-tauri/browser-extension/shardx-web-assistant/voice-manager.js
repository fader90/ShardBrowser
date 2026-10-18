(function () {
  "use strict";
  const SETTINGS_KEY = "shardx.webAssistant.voiceSettings.v1";
  const DEFAULTS = { language: "es", locale: "es-MX", gender: "Male", voice: "es-MX-JorgeNeural", rate: 0, pitch: 0, volume: 0 };
  const TTS_PROVIDERS = ["edge", "gemini", "google-cloud"];
  const TTS_REQUEST_MODES = ["local", "docker"];
  const GEMINI_TTS_MODEL_OPTIONS = [
    ["gemini-3.8-flash-tts", "gemini-3.8-flash-tts · 高保真 / 表现力"],
    ["gemini-3.8-flash-lite-tts", "gemini-3.8-flash-lite-tts · 低延迟 / 高吞吐"],
  ];
  const GEMINI_TTS_MODELS = GEMINI_TTS_MODEL_OPTIONS.map(([model]) => model);
  const GEMINI_TTS_GENDER_OPTIONS = [
    ["", "全部预置音色"], ["Male", "男声（预置）"], ["Female", "女声（预置）"],
  ];
  const GEMINI_TTS_VOICE_OPTIONS = [
    ["Kore", "Kore · 坚定", "Female"], ["Zephyr", "Zephyr · 明亮", "Female"], ["Puck", "Puck · 轻快", "Male"], ["Charon", "Charon · 信息丰富", "Male"],
    ["Fenrir", "Fenrir · 易兴奋", "Male"], ["Leda", "Leda · 稚嫩", "Female"], ["Orus", "Orus · 公司", "Male"], ["Aoede", "Aoede · 微风", "Female"],
    ["Callirrhoe", "Callirrhoe · 轻松", "Female"], ["Autonoe", "Autonoe · 明亮", "Female"], ["Enceladus", "Enceladus · 气声", "Male"], ["Iapetus", "Iapetus · 清晰", "Male"],
    ["Umbriel", "Umbriel · 随和", "Male"], ["Algieba", "Algieba · 平滑", "Male"], ["Despina", "Despina · 流畅", "Female"], ["Erinome", "Erinome · 清晰", "Female"],
    ["Alnilam", "Alnilam · 坚定", "Male"], ["Achird", "Achird · 友好", "Male"], ["Laomedeia", "Laomedeia · 欢快", "Female"], ["Achernar", "Achernar · 柔和", "Female"],
  ];
  const GOOGLE_CLOUD_TTS_VOICE_OPTIONS = [
    ["es-ES-Neural2-B", "es-ES-Neural2-B · 西班牙语（西班牙）· 男声"],
    ["es-ES-Neural2-A", "es-ES-Neural2-A · 西班牙语（西班牙）· 女声"],
    ["es-MX-Neural2-B", "es-MX-Neural2-B · 西班牙语（墨西哥）· 男声"],
    ["es-MX-Neural2-A", "es-MX-Neural2-A · 西班牙语（墨西哥）· 女声"],
    ["es-US-Neural2-B", "es-US-Neural2-B · 西班牙语（美国）· 男声"],
    ["es-US-Neural2-A", "es-US-Neural2-A · 西班牙语（美国）· 女声"],
    ["en-US-Neural2-C", "en-US-Neural2-C · 英语（美国）· 女声"],
    ["en-US-Neural2-D", "en-US-Neural2-D · 英语（美国）· 男声"],
  ];
  const DEFAULT_TTS_CONFIG = {
    configVersion: 2,
    requestMode: "local",
    provider: "edge",
    endpoint: "https://generativelanguage.googleapis.com/v1beta",
    dockerUrl: "",
    model: "gemini-3.8-flash-tts",
    geminiGender: "",
    voice: "es-MX-JorgeNeural",
    style: "",
    languageCode: "es-MX",
    format: "mp3",
    sampleRate: 24000,
    speakingRate: 1,
    pitch: 0,
    volumeGainDb: 0,
  };
  const TTS_OUTPUT_FORMAT = ["mp3", "MP3（固定）"];

  function create({ request, bridge, storage = globalThis.chrome?.storage?.local }) {
    let root;
    let voices = [];
    let settings = { ...DEFAULTS };
    let ttsConfig = { ...DEFAULT_TTS_CONFIG };
    let localTtsConfig = { ...DEFAULT_TTS_CONFIG };
    let ttsConfigDirty = false;
    let loading = false;
    let generating = false;
    let testing = false;
    let staging = false;
    let savingConfig = false;
    let audio;
    let audioUrl = "";
    let loaded = false;
    let disposed = false;
    let writeQueue = Promise.resolve();
    const languageNames = new Intl.DisplayNames(["zh-CN"], { type: "language" });
    const localeNames = new Intl.DisplayNames(["zh-CN"], { type: "region" });
    const label = (names, code) => { try { return names.of(code) || code; } catch { return code; } };
    const language = voice => voice.Locale.split("-")[0];
    const regionLabel = locale => {
      const region = locale.split("-").find((part, index) => index > 0 && /^(?:[A-Z]{2}|\d{3})$/.test(part));
      return region ? `${label(localeNames, region)} · ${locale}` : locale;
    };
    const node = selector => root?.querySelector(selector);
    const status = (message, error = false) => {
      if (!root || disposed) return;
      node("[data-voice-status]").textContent = message;
      node("[data-voice-status]").dataset.error = String(error);
    };
    const options = (select, items, value) => {
      select.replaceChildren(...items.map(([key, text]) => {
        const option = document.createElement("option");
        option.value = key; option.textContent = text;
        return option;
      }));
      select.value = value;
    };
    const providerVoice = (provider, value) => {
      const voice = String(value || "").trim();
      if (provider === "gemini") return GEMINI_TTS_VOICE_OPTIONS.some(([name]) => name === voice) ? voice : "Kore";
      if (provider === "google-cloud") return GOOGLE_CLOUD_TTS_VOICE_OPTIONS.some(([name]) => name === voice)
        ? voice : "es-MX-Neural2-B";
      return /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]+){1,5}$/.test(voice)
        && !GOOGLE_CLOUD_TTS_VOICE_OPTIONS.some(([name]) => name === voice) ? voice : DEFAULTS.voice;
    };
    const save = () => {
      if (!storage) return;
      const snapshot = { ...settings };
      writeQueue = writeQueue.catch(() => {}).then(() => new Promise((resolve, reject) => {
        storage.set({ [SETTINGS_KEY]: snapshot }, () => {
          const error = globalThis.chrome?.runtime?.lastError;
          error ? reject(new Error(error.message)) : resolve();
        });
      })).catch(() => status("音色设置保存失败，当前页面仍可使用。", true));
    };
    function updateControls() {
      if (!root || disposed) return;
      root.querySelectorAll("[data-voice-settings], [data-tts-config]").forEach(group => { group.disabled = generating || testing || loading || staging || savingConfig; });
      node("[data-voice-text]").disabled = generating || testing || staging;
      node('[data-voice-action="refresh"]').disabled = generating || testing || loading || staging || savingConfig;
      node('[data-voice-action="generate"]').disabled = generating || testing || loading || staging || ttsConfigDirty
        || (ttsConfig.provider === "edge" && (!voices.length || !settings.voice));
      node('[data-voice-action="generate"]').textContent = generating ? "正在生成…" : "生成语音";
      node('[data-voice-action="stage"]').disabled = !audio || generating || testing || staging;
      node('[data-voice-action="stage"]').textContent = staging ? "正在发送…" : "发送语音到当前聊天";
      const save = node('[data-voice-action="save-config"]');
      if (save) save.disabled = savingConfig || generating || testing || staging;
      const test = node('[data-voice-action="test-config"]');
      if (test) { test.disabled = savingConfig || generating || testing || loading || staging; test.textContent = testing ? "测试中…" : "测试当前接口"; }
      root.setAttribute("aria-busy", String(generating || testing || loading || staging));
    }
    function renderTtsMode() {
      if (!root || disposed) return;
      const edge = ttsConfig.provider === "edge";
      root.querySelectorAll("[data-voice-edge-only]").forEach((panel) => { panel.hidden = !edge; });
      const summary = node("[data-voice-config]");
      const providerLabel = edge ? "Edge TTS" : ttsConfig.provider === "gemini" ? "Gemini TTS" : "Google Cloud TTS";
      const sourceLabel = ttsConfig.sourceLabel || (ttsConfig.requestMode === "docker" ? "Docker 热配置" : "本地配置");
      const modelLabel = ttsConfig.provider === "google-cloud" ? "由音色决定" : (ttsConfig.model || "未选择模型");
      if (summary) summary.textContent = edge
        ? "Edge TTS · 默认墨西哥男声，无需 API Key；音色设置保存在本地。 · " + sourceLabel
        : providerLabel + " · " + modelLabel + " · " + (ttsConfig.voice || "未选择音色")
          + (ttsConfig.style ? " · " + ttsConfig.style : "") + " · " + sourceLabel;
      const configSummary = node("[data-tts-config-summary]");
      if (configSummary) configSummary.textContent = `${sourceLabel}${ttsConfigDirty ? " · 有未保存修改" : ""}`;
      const generationSummary = node('[data-voice-section="generate"] > summary small');
      if (generationSummary) generationSummary.textContent = "输入文字并生成 MP3";
      const refresh = node('[data-voice-action="refresh"]');
      if (refresh) refresh.textContent = edge ? "刷新音色" : "刷新可用音色";
      renderTtsConfigFields();
      renderTtsVoiceOptions();
      updateControls();
    }
    function renderTtsConfigFields() {
      if (!root || disposed) return;
      const provider = ttsConfig.provider;
      const mode = ttsConfig.requestMode;
      const local = node("[data-tts-local-fields]");
      const docker = node("[data-tts-docker-fields]");
      const nonEdge = node("[data-tts-non-edge-fields]");
      if (local) local.hidden = mode === "docker";
      if (docker) docker.hidden = mode !== "docker";
      if (nonEdge) nonEdge.hidden = provider === "edge";
      const apiKey = node('[data-tts-field="apiKey"]');
      if (apiKey) {
        apiKey.value = "";
        apiKey.placeholder = ttsConfig.hasApiKey
          ? (ttsConfig.apiKeySource === "translation" ? "已复用翻译页 Gemini Key，留空保持不变" : "已配置，留空保持不变")
          : "粘贴 API Key";
      }
      const dockerToken = node('[data-tts-field="dockerToken"]');
      if (dockerToken) {
        dockerToken.value = "";
        dockerToken.placeholder = ttsConfig.hasDockerToken ? "已配置，留空保持不变" : "Docker 模式必填";
      }
      const values = {
        requestMode: TTS_REQUEST_MODES.includes(mode) ? mode : "local",
        provider: TTS_PROVIDERS.includes(provider) ? provider : "edge",
        endpoint: ttsConfig.endpoint || "",
        dockerUrl: ttsConfig.dockerUrl || "",
        model: ttsConfig.model || DEFAULT_TTS_CONFIG.model,
        voice: ttsConfig.voice || DEFAULT_TTS_CONFIG.voice,
        languageCode: ttsConfig.languageCode || DEFAULT_TTS_CONFIG.languageCode,
        format: "mp3",
        sampleRate: ttsConfig.sampleRate || DEFAULT_TTS_CONFIG.sampleRate,
        speakingRate: ttsConfig.speakingRate || DEFAULT_TTS_CONFIG.speakingRate,
        pitch: ttsConfig.pitch ?? DEFAULT_TTS_CONFIG.pitch,
        volumeGainDb: ttsConfig.volumeGainDb ?? DEFAULT_TTS_CONFIG.volumeGainDb,
        style: ttsConfig.style || "",
        geminiGender: ["", "Male", "Female"].includes(ttsConfig.geminiGender) ? ttsConfig.geminiGender : "",
      };
      for (const [key, value] of Object.entries(values)) {
        const field = node(`[data-tts-field="${key}"]`);
        if (field && field !== apiKey && field !== dockerToken) field.value = String(value);
      }
      const model = node('[data-tts-field="model"]');
      if (model) {
        const current = provider === "gemini"
          ? (GEMINI_TTS_MODELS.includes(values.model) ? values.model : GEMINI_TTS_MODELS[0])
          : "";
        const items = provider === "gemini"
          ? [...new Set([current, ...GEMINI_TTS_MODELS].filter(Boolean))].map(item => [
            item,
            GEMINI_TTS_MODEL_OPTIONS.find(([model]) => model === item)?.[1] || `${item} · 当前配置`
          ])
          : [["", "Google Cloud TTS 不使用模型（由音色决定）"]];
        options(model, items, current);
        model.disabled = provider !== "gemini";
      }
      const geminiGender = node('[data-tts-field="geminiGender"]');
      const geminiGenderLabel = geminiGender?.closest("label");
      if (geminiGenderLabel) geminiGenderLabel.hidden = provider !== "gemini";
      if (geminiGender) {
        options(geminiGender, GEMINI_TTS_GENDER_OPTIONS, values.geminiGender);
        geminiGender.disabled = provider !== "gemini";
      }
      const format = node('[data-tts-field="format"]');
      if (format) {
        options(format, [TTS_OUTPUT_FORMAT], TTS_OUTPUT_FORMAT[0]);
        format.disabled = true;
      }
      const language = node('[data-tts-field="languageCode"]');
      if (language) language.placeholder = provider === "google-cloud" ? "例如 es-MX" : "Gemini 自动识别语言，可选填写";
      const geminiHint = node("[data-tts-gemini-hint]");
      if (geminiHint) {
        geminiHint.hidden = provider !== "gemini";
        geminiHint.textContent = provider === "gemini"
          ? "Gemini 原始返回 WAV，插件会自动转成 MP3 供试听和下载；发送时转换为 OGG/Opus 语音消息。"
          : "";
      }
      const localHint = node("[data-tts-local-hint]");
      if (localHint) localHint.textContent = provider === "edge"
        ? "Edge TTS 使用浏览器本地连接；如果出现微软握手失败，可切换到 Gemini 或 Google Cloud。"
        : provider === "gemini" && ttsConfig.apiKeySource === "translation"
          ? "语音页未单独填写 Key，当前复用翻译设置中已保存的 Gemini API Key；也可以在这里单独覆盖。"
          : "API Key 仅保存在此浏览器扩展的本地存储，不会写入 WhatsApp 页面或 Docker。";
      const dockerHint = node("[data-tts-docker-hint]");
      if (dockerHint) dockerHint.textContent = provider === "edge"
        ? "Docker 服务不执行 Edge WebSocket；请切换 Gemini TTS 或 Google Cloud TTS。"
        : "Docker 模式的 API Key、模型和提示参数由服务端热配置提供，页面只显示已配置状态。";
    }
    function renderTtsVoiceOptions() {
      const select = node('[data-tts-field="voice"]');
      if (!select) return;
      let items = ttsConfig.provider === "gemini" ? GEMINI_TTS_VOICE_OPTIONS
        .filter(([, , gender]) => !ttsConfig.geminiGender || gender === ttsConfig.geminiGender)
        .map(([name, text, gender]) => [name, text + " · " + (gender === "Male" ? "男声" : "女声")])
        : ttsConfig.provider === "google-cloud" ? GOOGLE_CLOUD_TTS_VOICE_OPTIONS
          : voices.map((voice) => [
            voice.ShortName,
            voice.displayName ? voice.ShortName + " · " + voice.displayName : voice.ShortName + " · " + regionLabel(voice.Locale),
          ]);
      const selected = items.some(([value]) => value === ttsConfig.voice)
        ? ttsConfig.voice : items[0]?.[0] || "";
      if (ttsConfig.provider === "gemini" && selected) ttsConfig.voice = selected;
      options(select, items.length ? items : [["", "请先刷新音色列表"]], selected);
    }
    async function loadTtsConfig() {
      try {
        const identity = await bridge("get-sync-identity");
        const response = await request({ type: "shardx-tts-config", accountId: identity?.accountId || "" });
        if (response?.ok && response.config && typeof response.config === "object") {
          ttsConfig = { ...DEFAULT_TTS_CONFIG, ...response.config };
          localTtsConfig = response.localConfig && typeof response.localConfig === "object"
            ? { ...DEFAULT_TTS_CONFIG, ...response.localConfig } : { ...ttsConfig };
        } else {
          ttsConfig = { ...DEFAULT_TTS_CONFIG };
          localTtsConfig = { ...DEFAULT_TTS_CONFIG };
        }
      } catch (_) {
        ttsConfig = { ...DEFAULT_TTS_CONFIG };
      }
      ttsConfigDirty = false;
      renderTtsMode();
    }
    function collectTtsConfig() {
      const value = { ...ttsConfig };
      for (const key of ["requestMode", "provider", "endpoint", "dockerUrl", "model", "geminiGender", "voice", "languageCode", "format", "style"]) {
        const field = node(`[data-tts-field="${key}"]`);
        if (field) value[key] = field.value;
      }
      for (const key of ["sampleRate", "speakingRate", "pitch", "volumeGainDb"]) {
        const field = node(`[data-tts-field="${key}"]`);
        if (field) value[key] = Number(field.value);
      }
      for (const key of ["apiKey", "dockerToken"]) {
        const field = node(`[data-tts-field="${key}"]`);
        if (field?.value.trim()) value[key] = field.value.trim();
        else delete value[key];
      }
      return value;
    }
    async function saveTtsConfig() {
      if (savingConfig || generating || staging || disposed) return;
      savingConfig = true; updateControls(); status("正在保存语音接口配置…");
      try {
        const response = await request({ type: "shardx-set-tts-config", config: collectTtsConfig() });
        if (!response?.ok) throw new Error(response?.error || "语音配置保存失败。");
        localTtsConfig = { ...DEFAULT_TTS_CONFIG, ...(response.config || {}) };
        await loadTtsConfig();
        status("语音配置已保存；本地模式立即使用，Docker 模式按服务端热配置读取。请刷新音色列表。");
      } catch (error) {
        status(error.message, true);
      } finally {
        savingConfig = false; updateControls();
      }
    }
    function clearAudio() {
      audio = null;
      const player = node("audio");
      if (player) { player.pause(); player.removeAttribute("src"); player.load(); }
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      audioUrl = "";
      if (root) {
        const preview = node("[data-voice-preview]");
        preview.hidden = true;
        preview.open = false;
      }
      updateControls();
    }
    function renderSelectors() {
      if (!root || disposed) return;
      const languages = [...new Set(voices.map(language))].sort((a, b) => label(languageNames, a).localeCompare(label(languageNames, b), "zh-CN"));
      if (!languages.includes(settings.language)) settings.language = languages.includes("es") ? "es" : languages[0] || "es";
      options(node('[data-voice-setting="language"]'), languages.map(code => [code, `${label(languageNames, code)} · ${code}`]), settings.language);
      const locales = [...new Set(voices.filter(voice => language(voice) === settings.language).map(voice => voice.Locale))].sort();
      if (settings.locale && !locales.includes(settings.locale)) {
        settings.locale = locales.includes(DEFAULTS.locale) ? DEFAULTS.locale : "";
      }
      options(node('[data-voice-setting="locale"]'), [["", "全部地区"], ...locales.map(locale => [locale, regionLabel(locale)])], settings.locale);
      node('[data-voice-setting="gender"]').value = settings.gender;
      const filtered = voices.filter(voice => language(voice) === settings.language
        && (!settings.locale || voice.Locale === settings.locale)
        && (!settings.gender || voice.Gender === settings.gender));
      if (!filtered.some(voice => voice.ShortName === settings.voice)) {
        settings.voice = filtered.find(voice => voice.ShortName === DEFAULTS.voice)?.ShortName
          || filtered[0]?.ShortName || "";
      }
      options(node('[data-voice-setting="voice"]'), filtered.length ? filtered.map(voice => [voice.ShortName,
        `${voice.ShortName.split("-").at(-1).replace(/Neural$/, "")} · ${regionLabel(voice.Locale)} · ${voice.Gender === "Male" ? "男声" : "女声"}`]) : [["", "此筛选下没有音色，请切换地区或性别"]], settings.voice);
      node("[data-voice-count]").textContent = `当前筛选可选 ${filtered.length} 款音色`;
      const selected = filtered.find(voice => voice.ShortName === settings.voice);
      node("[data-voice-selection]").textContent = selected
        ? `${selected.ShortName.split("-").at(-1).replace(/Neural$/, "")} · ${regionLabel(selected.Locale)} · ${selected.Gender === "Male" ? "男声" : "女声"}`
        : "请选择音色";
      for (const key of ["rate", "pitch", "volume"]) {
        node(`[data-voice-setting="${key}"]`).value = settings[key];
        node(`[data-voice-value="${key}"]`).textContent = `${settings[key] >= 0 ? "+" : ""}${settings[key]}${key === "pitch" ? " Hz" : "%"}`;
      }
      updateControls();
    }
    async function loadVoices(refresh = false, reloadConfig = true) {
      if (loading || disposed) return;
      loading = true; updateControls(); status("正在读取语音配置和音色列表…");
      try {
        if (reloadConfig) await loadTtsConfig();
        if (ttsConfig.provider !== "edge") {
          renderTtsVoiceOptions();
          status(`${ttsConfig.provider === "gemini" ? "Gemini TTS" : "Google Cloud TTS"} 已就绪：${ttsConfig.provider === "gemini" ? ttsConfig.model : "模型由音色决定"} · ${ttsConfig.voice}。`);
          return;
        }
        if (!loaded && storage) {
          try {
            const saved = await new Promise(resolve => storage.get(SETTINGS_KEY, result => {
              void globalThis.chrome?.runtime?.lastError;
              resolve(result?.[SETTINGS_KEY]);
            }));
            if (saved && typeof saved === "object") {
              for (const key of ["language", "locale", "voice"]) if (typeof saved[key] === "string") settings[key] = saved[key];
              if (["", "Male", "Female"].includes(saved.gender)) settings.gender = saved.gender;
              for (const [key, min, max] of [["rate", -50, 100], ["pitch", -50, 50], ["volume", -50, 50]]) {
                if (Number.isInteger(saved[key]) && saved[key] >= min && saved[key] <= max) settings[key] = saved[key];
              }
            }
          } catch { /* default settings are usable */ }
          loaded = true;
        }
        const response = await request({ type: "shardx-tts-voices", refresh });
        if (!response?.ok || !Array.isArray(response.voices) || !response.voices.length) throw new Error(response?.error || "音色列表为空。");
        if (disposed) return;
        voices = response.voices;
        renderSelectors();
        status(response.stale ? "网络不可用，正在使用上次缓存的音色列表。" : "音色已就绪，输入文字后即可生成。");
      } catch (error) {
        if (!disposed) node("[data-voice-selection]").textContent = "音色加载失败";
        status(error.message, true);
      }
      finally { loading = false; updateControls(); }
    }
    function parseAudioResponse(response) {
      const mime = response?.mime === "audio/wav" ? "audio/wav" : response?.mime === "audio/mpeg" ? "audio/mpeg" : "";
      if (!mime || typeof response?.base64 !== "string" || !response.base64 || response.base64.length > 11184812) {
        throw new Error("后台返回了无效音频。");
      }
      const bytes = Uint8Array.from(atob(response.base64), char => char.charCodeAt(0));
      if (!bytes.length) throw new Error("后台返回了空音频。");
      if (mime === "audio/wav" && (bytes.length < 12
        || String.fromCharCode(...bytes.slice(0, 4)) !== "RIFF"
        || String.fromCharCode(...bytes.slice(8, 12)) !== "WAVE")) {
        throw new Error("后台返回的不是有效 WAV 音频。");
      }
      if (mime === "audio/mpeg" && !(bytes.length >= 4
        && ((bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33)
          || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)))) {
        throw new Error("后台返回的不是有效 MP3 音频。");
      }
      return { mime, bytes };
    }
    function base64FromBytes(bytes) {
      let binary = "";
      const chunkSize = 0x8000;
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
      }
      return btoa(binary);
    }
    async function generate() {
      if (generating || testing || loading || staging || disposed) return;
      const text = node("[data-voice-text]").value.trim();
      if (!text) { status("请输入要朗读的文字。", true); node("[data-voice-text]").focus(); return; }
      if (text.length > 5000) { status("单次最多 5000 个字符。", true); return; }
      clearAudio(); generating = true; updateControls(); status("正在生成语音，通常需要数秒…");
      try {
        const identity = await bridge("get-sync-identity").catch(() => ({}));
        const response = await request({ type: "shardx-tts-generate", ...settings, accountId: identity?.accountId || "", text });
        if (!response?.ok) throw new Error(response?.error || "生成失败。");
        if (disposed) return;
        let { mime, bytes } = parseAudioResponse(response);
        const converted = mime === "audio/wav";
        if (converted) {
          const wavToMp3 = globalThis.ShardXAudioCodec?.wavToMp3;
          if (typeof wavToMp3 !== "function") throw new Error("WAV 转 MP3 编码器尚未加载，请重新加载扩展后重试。");
          bytes = wavToMp3(bytes);
          mime = "audio/mpeg";
        }
        const extension = "mp3";
        const base64 = base64FromBytes(bytes);
        audioUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
        audio = { base64, mime, filename: `voice-${response.voice || settings.voice || ttsConfig.voice}-${Date.now()}.${extension}` };
        const player = node("audio"); player.src = audioUrl;
        const download = node("[data-voice-download]"); download.href = audioUrl; download.download = audio.filename;
        download.textContent = `下载 ${extension.toUpperCase()}`;
        node("[data-voice-result]").textContent = `${response.voice || settings.voice || ttsConfig.voice} · ${extension.toUpperCase()} · ${(bytes.length / 1024).toFixed(1)} KB`;
        const preview = node("[data-voice-preview]");
        preview.hidden = false;
        preview.open = true;
      node("[data-voice-result-summary]").textContent = `${response.voice || settings.voice || ttsConfig.voice} · ${extension.toUpperCase()} · ${(bytes.length / 1024).toFixed(1)} KB`;
        preview.scrollIntoView?.({ block: "nearest" });
        status(converted ? "Gemini WAV 已转换为 MP3；发送时会继续转成 OGG/Opus 语音消息。" : "MP3 已生成；发送时会转成 OGG/Opus 语音消息。");
      } catch (error) { status(error.message, true); }
      finally { generating = false; updateControls(); }
    }
    async function testTts() {
      if (generating || testing || loading || staging || disposed) return;
      if (ttsConfigDirty) {
        status("配置已修改，请先点击“保存语音配置”后再测试。", true);
        return;
      }
      testing = true; updateControls(); status("正在测试当前语音接口…");
      try {
        const identity = await bridge("get-sync-identity").catch(() => ({}));
        const response = await request({
          type: "shardx-tts-generate",
          ...settings,
          accountId: identity?.accountId || "",
          text: "Hola, esta es una prueba de conexión de texto a voz.",
        });
        if (!response?.ok) throw new Error(response?.error || "语音接口测试失败。");
        const { bytes } = parseAudioResponse(response);
        const providerLabel = ttsConfig.provider === "edge" ? "Edge TTS"
          : ttsConfig.provider === "gemini" ? "Gemini TTS" : "Google Cloud TTS";
        status(`${providerLabel} 接口测试成功，已返回 ${(bytes.length / 1024).toFixed(1)} KB 音频；未放入聊天。`);
      } catch (error) { status(error.message, true); }
      finally { testing = false; updateControls(); }
    }
    async function stage() {
      if (!audio || staging || generating || testing || disposed) return;
      staging = true; updateControls();
      try {
        const identity = await bridge("get-sync-identity");
        if (!identity?.accountId || !identity.active?.id) throw new Error("请先打开一个可发送消息的 WhatsApp 会话。");
        const result = await bridge("stage-audio", { ...audio, expectedChatId: identity.active.id, expectedAccountId: identity.accountId }, 120000);
        if (result?.sent && result.ptt) {
          status("已作为 WhatsApp 语音消息发送。");
        } else if (result?.sent && result.audioAttachment) {
          throw new Error("发送链路返回了普通音频附件，未按语音消息发送。");
        } else {
          throw new Error("WhatsApp 未接受语音消息发送。");
        }
      } catch (error) { status(error.message, true); }
      finally { staging = false; updateControls(); }
    }
    function render(container) {
      if (disposed || !container) return;
      if (root === container && node("[data-voice-text]")) return;
      root = container;
      root.innerHTML = `
        <style>
          .voice-manager { display:grid; gap:10px; padding-bottom:12px; }
          .voice-manager [hidden] { display:none !important; }
          .voice-manager .voice-card { margin:0; padding:0; border:1px solid #dfebe6; border-radius:13px; background:#fff; overflow:hidden; }
          .voice-manager .voice-card > summary { display:flex; align-items:center; gap:8px; min-height:44px; padding:10px 12px; list-style:none; cursor:pointer; color:#21483b; font-weight:750; }
          .voice-manager .voice-card > summary::-webkit-details-marker { display:none; }
          .voice-manager .voice-card > summary::before { content:"›"; flex:0 0 auto; color:#00a884; font-size:20px; line-height:1; transition:transform 150ms ease-out; }
          .voice-manager .voice-card[open] > summary::before { transform:rotate(90deg); }
          .voice-manager .voice-card > summary small { margin-inline-start:auto; max-width:55%; color:#526b60; font-size:11px; font-weight:400; line-height:1.4; text-align:end; overflow-wrap:anywhere; }
          .voice-manager .voice-card > summary:focus-visible { outline:2px solid #00a884; outline-offset:-2px; }
          .voice-manager .voice-card-body { display:grid; gap:10px; padding:0 12px 12px; }
          .voice-manager .voice-card:not([open]) > .voice-card-body { display:none; }
          .voice-manager .voice-toolbar { display:flex; align-items:center; justify-content:space-between; gap:8px; }
          .voice-manager .voice-toolbar .voice-hint { flex:1 1 auto; }
          .voice-manager fieldset { margin:0; padding:0; border:0; min-width:0; display:grid; gap:10px; }
          .voice-manager .voice-sr-only { position:absolute; width:1px; height:1px; padding:0; margin:-1px; overflow:hidden; clip:rect(0,0,0,0); white-space:nowrap; border:0; }
          .voice-manager .voice-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:10px; }
          .voice-manager label { display:grid; gap:5px; font-size:12px; min-width:0; }
          .voice-manager select, .voice-manager textarea { box-sizing:border-box; width:100%; min-width:0; }
          .voice-manager select, .voice-manager button, .voice-manager a { min-height:38px; }
          .voice-manager textarea { resize:vertical; min-height:116px; line-height:1.6; }
          .voice-manager input[type=range] { padding:0; width:100%; min-height:28px; accent-color:#00a884; }
          .voice-manager .voice-range-label { display:flex; justify-content:space-between; }
          .voice-manager .voice-hint { font-size:12px; line-height:1.6; opacity:.72; margin:0; overflow-wrap:anywhere; }
          .voice-manager .voice-config-note { padding:8px 10px; border-inline-start:3px solid #f0b44d; background:#fff9ec; color:#6f531c; border-radius:6px; line-height:1.55; }
          .voice-manager .voice-config-status { min-height:20px; }
          .voice-manager audio { width:100%; height:40px; }
          .voice-manager .voice-actions { display:flex; flex-wrap:wrap; gap:8px; }
          .voice-manager a { display:inline-flex; align-items:center; justify-content:center; text-decoration:none; box-sizing:border-box; }
          .voice-manager [data-voice-status][data-error=true] { color:#df5b64; opacity:1; }
          .voice-manager :is(button,select,textarea,input,a):focus-visible { outline:2px solid #00a884; outline-offset:2px; }
          .voice-manager button:disabled { opacity:.5; cursor:not-allowed; }
          @media(max-width:360px) { .voice-manager .voice-grid { grid-template-columns:1fr; } }
          @media (prefers-reduced-motion: reduce) { .voice-manager .voice-card > summary::before { transition:none; } }
        </style>
        <section class="voice-manager" aria-label="语音管理">
          <details class="voice-card" data-voice-section="config" open>
            <summary><span>服务与路由</span><small data-tts-config-summary>本地配置</small></summary>
            <div class="voice-card-body">
              <fieldset data-tts-config><legend class="voice-sr-only">语音服务与路由</legend>
                <div class="voice-grid">
                  <label>接口来源<select data-tts-field="requestMode" aria-label="接口来源">
                    <option value="local">本地配置 / 扩展直连</option>
                    <option value="docker">Docker 配置 / 远程接口</option>
                  </select></label>
                  <label>语音服务商<select data-tts-field="provider" aria-label="语音服务商">
                    <option value="edge">Edge TTS（本地）</option>
                    <option value="gemini">Gemini TTS</option>
                    <option value="google-cloud">Google Cloud TTS</option>
                  </select></label>
                </div>
                <div data-tts-local-fields>
                  <div class="voice-grid">
                    <label>本地 API Key<input data-tts-field="apiKey" type="password" autocomplete="new-password" placeholder="粘贴 API Key" /></label>
                    <label>本地接口地址<input data-tts-field="endpoint" type="url" autocomplete="url" placeholder="按服务商使用默认地址" /></label>
                  </div>
                  <p class="voice-hint" data-tts-local-hint>API Key 只保存在本地。</p>
                </div>
                <div data-tts-docker-fields hidden>
                  <div class="voice-grid">
                    <label>Docker 服务地址<input data-tts-field="dockerUrl" type="url" autocomplete="url" placeholder="可使用客户管理中的已连接服务" /></label>
                    <label>Docker 访问令牌<input data-tts-field="dockerToken" type="password" autocomplete="off" placeholder="Docker 模式必填" /></label>
                  </div>
                  <p class="voice-hint" data-tts-docker-hint>Docker 模式使用服务端热配置。</p>
                </div>
                <fieldset data-tts-non-edge-fields hidden><legend class="voice-sr-only">云端语音参数</legend>
                  <div class="voice-grid">
                    <label>模型<select data-tts-field="model" aria-label="语音模型"></select></label>
                    <label data-tts-gemini-gender>声音类型<select data-tts-field="geminiGender" aria-label="Gemini 声音类型">
                      <option value="">全部预置音色</option><option value="Male">男声（预置）</option><option value="Female">女声（预置）</option>
                    </select></label>
                    <label>音色<select data-tts-field="voice" aria-label="语音音色"></select></label>
                    <label>语言代码<input data-tts-field="languageCode" type="text" autocomplete="language" placeholder="例如 es-MX" /></label>
                    <label>音频格式<select data-tts-field="format" aria-label="音频格式"><option value="mp3">MP3（固定）</option></select></label>
                    <label>采样率<input data-tts-field="sampleRate" type="number" min="8000" max="48000" step="100" inputmode="numeric" /></label>
                    <label>语速<input data-tts-field="speakingRate" type="number" min="0.25" max="4" step="0.05" inputmode="decimal" /></label>
                    <label>音调<input data-tts-field="pitch" type="number" min="-20" max="20" step="1" inputmode="numeric" /></label>
                    <label>音量增益（dB）<input data-tts-field="volumeGainDb" type="number" min="-96" max="16" step="1" inputmode="numeric" /></label>
                  </div>
                  <label>朗读风格<textarea data-tts-field="style" maxlength="500" aria-label="朗读风格" placeholder="例如 calm, clear and friendly"></textarea></label>
                  <p class="voice-hint voice-config-note" data-tts-gemini-hint hidden></p>
                </fieldset>
                <div class="voice-actions"><button class="button secondary" type="button" data-voice-action="save-config">保存语音配置</button><button class="button secondary" type="button" data-voice-action="test-config">测试当前接口</button></div>
                <p class="voice-hint voice-config-note" data-tts-config-status role="status" aria-live="polite">本地配置和 Docker 配置可以分别使用；Docker 连接不会覆盖本地 API Key。</p>
              </fieldset>
            </div>
          </details>
          <details class="voice-card" data-voice-section="generate" open>
            <summary><span>立即生成</span><small>输入文字并生成语音</small></summary>
            <div class="voice-card-body">
              <p class="voice-hint" data-voice-config>Edge TTS · 默认墨西哥男声，无需 API Key；音色设置保存在本地。</p>
              <label>要朗读的文字<textarea data-voice-text maxlength="5000" aria-label="要朗读的文字" placeholder="Hola, ¿cómo estás? Escribe aquí el texto que quieres escuchar."></textarea></label>
              <p class="voice-hint" data-voice-length>0 / 5000 字符</p>
              <button class="button primary" type="button" data-voice-action="generate">生成语音</button>
            </div>
          </details>
          <details class="voice-card" data-voice-edge-only data-voice-section="voice">
            <summary><span>音色设置</span><small data-voice-selection>正在加载音色</small></summary>
            <div class="voice-card-body">
              <div class="voice-toolbar"><p class="voice-hint">先筛选适合的语言和地区，再选择具体男声或女声。</p><button type="button" class="button secondary" data-voice-action="refresh">刷新音色</button></div>
              <fieldset data-voice-settings><legend class="voice-sr-only">音色设置</legend>
                <div class="voice-grid">
                  <label>朗读语言<select data-voice-setting="language" aria-label="朗读语言"></select></label>
                  <label>地区 / 口音<select data-voice-setting="locale" aria-label="地区 / 口音"></select></label>
                  <label>声音性别<select data-voice-setting="gender" aria-label="声音性别"><option value="">全部声音</option><option value="Male">男声</option><option value="Female">女声</option></select></label>
                  <label>音色<select data-voice-setting="voice" aria-label="音色"></select></label>
                </div>
                <p class="voice-hint" data-voice-count></p>
              </fieldset>
            </div>
          </details>
          <details class="voice-card" data-voice-edge-only data-voice-section="advanced">
            <summary><span>高级参数</span><small>语速、音调和音量</small></summary>
            <div class="voice-card-body">
              <fieldset data-voice-settings><legend class="voice-sr-only">高级声音参数</legend>
                <label><span class="voice-range-label">语速<output data-voice-value="rate">+0%</output></span><input type="range" aria-label="语速" data-voice-setting="rate" min="-50" max="100" step="5" value="0"></label>
                <label><span class="voice-range-label">音调<output data-voice-value="pitch">+0 Hz</output></span><input type="range" aria-label="音调" data-voice-setting="pitch" min="-50" max="50" step="1" value="0"></label>
                <label><span class="voice-range-label">音量<output data-voice-value="volume">+0%</output></span><input type="range" aria-label="音量" data-voice-setting="volume" min="-50" max="50" step="5" value="0"></label>
              </fieldset>
            </div>
          </details>
          <details class="voice-card" data-voice-preview hidden>
            <summary><span>生成结果</span><small data-voice-result-summary>尚未生成</small></summary>
            <div class="voice-card-body">
              <p class="voice-hint" data-voice-result></p>
              <audio controls preload="metadata" aria-label="生成语音试听"></audio>
              <div class="voice-actions"><a class="button secondary" data-voice-download>下载 MP3</a><button class="button primary" type="button" data-voice-action="stage" disabled>发送语音到当前聊天</button></div>
            <p class="voice-hint">下载保留 MP3；发送时按 WhatsApp 语音消息（PTT）转成 OGG/Opus，并生成波形。</p>
            </div>
          </details>
          <p class="voice-hint" data-voice-status role="status" aria-live="polite"></p>
        </section>`;
      root.addEventListener("change", event => {
        const key = event.target.dataset.voiceSetting;
        const ttsKey = event.target.dataset.ttsField;
        if (generating || testing || staging || savingConfig) return;
        if (ttsKey) {
          if (ttsKey === "requestMode") {
            const nextMode = TTS_REQUEST_MODES.includes(event.target.value) ? event.target.value : "local";
            const source = nextMode === "local" ? localTtsConfig : ttsConfig;
            ttsConfig = { ...DEFAULT_TTS_CONFIG, ...source, requestMode: nextMode };
          } else {
            ttsConfig[ttsKey] = ["sampleRate", "speakingRate", "pitch", "volumeGainDb"].includes(ttsKey)
              ? Number(event.target.value) : event.target.value;
            if (ttsKey === "provider") {
              const provider = TTS_PROVIDERS.includes(event.target.value) ? event.target.value : "edge";
              ttsConfig.endpoint = provider === "google-cloud"
                ? "https://texttospeech.googleapis.com/v1" : "https://generativelanguage.googleapis.com/v1beta";
              ttsConfig.model = provider === "gemini"
                ? (GEMINI_TTS_MODELS.includes(ttsConfig.model) ? ttsConfig.model : GEMINI_TTS_MODELS[0]) : "";
              ttsConfig.voice = providerVoice(provider, ttsConfig.voice);
              ttsConfig.format = "mp3";
            }
          }
          ttsConfigDirty = true;
          clearAudio(); renderTtsMode();
          if (ttsConfig.provider === "edge") void loadVoices(true, false);
          const configStatus = node("[data-tts-config-status]");
          if (configStatus) configStatus.textContent = "配置已修改，请点击“保存语音配置”后再生成。";
          return;
        }
        if (!key) return;
        settings[key] = ["rate", "pitch", "volume"].includes(key) ? Number(event.target.value) : event.target.value;
        if (key === "language") settings.locale = "";
        clearAudio(); renderSelectors(); save();
      });
      root.addEventListener("input", event => {
        if (event.target.matches("[data-voice-text]")) {
          node("[data-voice-length]").textContent = `${event.target.value.length} / 5000 字符`;
          if (audio) { clearAudio(); status("文字已修改，请重新生成语音。"); }
        }
        const key = event.target.dataset.voiceSetting;
        if (["rate", "pitch", "volume"].includes(key)) {
          const value = Number(event.target.value);
          node(`[data-voice-value="${key}"]`).textContent = `${value >= 0 ? "+" : ""}${value}${key === "pitch" ? " Hz" : "%"}`;
        }
      });
      root.addEventListener("click", event => {
        const action = event.target.closest("[data-voice-action]")?.dataset.voiceAction;
        if (action === "refresh") loadVoices(true);
        if (action === "generate") generate();
        if (action === "stage") stage();
        if (action === "save-config") saveTtsConfig();
        if (action === "test-config") testTts();
      });
      node("audio").addEventListener("error", () => { if (audio) status("音频无法播放，请尝试下载或重新生成。", true); });
      loadVoices();
    }
    function dispose() { if (disposed) return; clearAudio(); disposed = true; }
    return { render, dispose };
  }
  globalThis.ShardXVoiceManager = { create };
})();
