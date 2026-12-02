(function () {
  "use strict";

  const CHANNEL = "shardx-web-assistant-compose-v1";
  const INSTANCE_KEY = "__shardxWebAssistantComposeBridge";
  const ACTIONS = new Set(["get-active-chat", "get-sync-identity", "set-compose-text", "revoke-message", "stage-audio", "read-audio-blob", "read-chat-image"]);
  const VOICE_BLOB_CHANNEL = "shardx-web-assistant-voice-v1";

  if (window[INSTANCE_KEY]) return;
  window[INSTANCE_KEY] = true;

  let sessionToken = "";
  let stagingAudio = false;
  const AUDIO_MIMES = new Set(["audio/mpeg", "audio/wav", "audio/ogg", "audio/webm"]);
  const capturedAudioBlobs = new Map();
  const messageAudioUrls = new Map();
  const messageAudioFiles = new Map();
  const audioBlobHashCache = new WeakMap();
  let pendingVoicePlayback = null;

  function rememberMessageAudio(messageId, blob) {
    const id = String(messageId || "").trim();
    if (!id || !isBlobLike(blob) || !blob.size || blob.size > 15 * 1024 * 1024) return;
    if (messageAudioFiles.has(id)) return;
    messageAudioFiles.set(id, blob);
    while (messageAudioFiles.size > 40) messageAudioFiles.delete(messageAudioFiles.keys().next().value);
  }

  function trackVoicePlayback(event) {
    const target = event.target?.nodeType === 3 ? event.target.parentElement : event.target;
    const play = target?.closest?.('button[aria-label*="播放语音消息"], button[aria-label*="Play voice message"], button[aria-label*="Reproducir mensaje de voz"], button[aria-label*="Reproduzir mensagem de voz"], button[aria-label*="Lire le message vocal"], button[aria-label*="Sprachnachricht abspielen"], button[aria-label*="Воспроизвести голосовое сообщение"], button[aria-label*="تشغيل رسالة صوتية"], button[data-testid*="ptt-play"]');
    const control = play || target?.closest?.('button, [role="button"]');
    const icon = control?.querySelector?.('[data-icon="audio-play"], [data-icon="audio-pause"], [data-icon="ptt-play"], [data-icon="ptt-pause"], [data-testid="ptt-play"], [data-testid="ptt-pause"]')
      || [...(control?.querySelectorAll?.("svg > title") || [])].find((node) => /^(?:ic-play-arrow-filled|ic-pause-filled|ic-pause)$/.test(String(node.textContent || "").trim()));
    const player = play || (icon ? control : null);
    if (!player || player.closest?.('header, footer, [data-testid="quoted-message"], [data-testid="quoted-message-container"], .quoted-message, .quoted-mention, .shardx-voice-result, .shardx-archived-history')) return;
    const root = player.closest('[data-testid="msg-container"]') || player.closest("[data-id]") || player.closest('[role="row"]');
    const id = root?.getAttribute("data-id") || root?.closest?.("[data-id]")?.getAttribute("data-id")
      || root?.querySelector?.("[data-id]")?.getAttribute("data-id") || "";
    pendingVoicePlayback = id ? { messageId: String(id), expiresAt: Date.now() + 30000 } : null;
  }

  document.addEventListener("click", trackVoicePlayback, true);

  function announceAudioBlob(url, mimeType, blob) {
    const normalizedMime = String(mimeType || "").split(";")[0].toLowerCase();
    if (!/^blob:https?:\/\//i.test(url) || !normalizedMime.startsWith("audio/")) return;
    const now = Date.now();
    const messageId = pendingVoicePlayback?.expiresAt >= now ? pendingVoicePlayback.messageId : "";
    const entry = { url, mimeType: normalizedMime, createdAt: now, messageId, size: Number(blob?.size) || 0, blob };
    if (messageId) {
      messageAudioUrls.set(messageId, url);
    } else if (pendingVoicePlayback && pendingVoicePlayback.expiresAt < now) {
      pendingVoicePlayback = null;
    }
    capturedAudioBlobs.set(url, entry);
    window.postMessage({ channel: VOICE_BLOB_CHANNEL, type: "audio-blob", url, mimeType: normalizedMime, createdAt: now, messageId, size: entry.size }, "*");
    while (capturedAudioBlobs.size > 80) {
      const [oldUrl, oldEntry] = capturedAudioBlobs.entries().next().value;
      capturedAudioBlobs.delete(oldUrl);
      if (oldEntry.messageId && messageAudioUrls.get(oldEntry.messageId) === oldUrl) messageAudioUrls.delete(oldEntry.messageId);
    }
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.data?.channel !== VOICE_BLOB_CHANNEL || event.data?.type !== "request-audio-blobs") return;
    window.postMessage({
      channel: VOICE_BLOB_CHANNEL,
      type: "audio-blob-list",
      items: Array.from(capturedAudioBlobs.values(), ({ url, mimeType, createdAt, messageId, size }) => ({ url, mimeType, createdAt, messageId, size })),
    }, "*");
  }, true);

  const originalCreateObjectURL = URL.createObjectURL?.bind(URL);
  if (originalCreateObjectURL && !URL.__shardxVoiceCreateObjectURL) {
    try {
      URL.__shardxVoiceCreateObjectURL = true;
      URL.createObjectURL = function (object) {
        const url = originalCreateObjectURL(object);
        announceAudioBlob(url, object?.type, object);
        return url;
      };
    } catch (_) {
      // 某些页面会冻结 URL 对象；此时仍保留其它桥接能力。
    }
  }

  const originalRevokeObjectURL = URL.revokeObjectURL?.bind(URL);
  if (originalRevokeObjectURL && !URL.__shardxVoiceRevokeObjectURL) {
    try {
      URL.__shardxVoiceRevokeObjectURL = true;
      URL.revokeObjectURL = function (url) {
        const entry = capturedAudioBlobs.get(url);
        capturedAudioBlobs.delete(url);
        if (entry?.messageId && messageAudioUrls.get(entry.messageId) === url) messageAudioUrls.delete(entry.messageId);
        if (entry) window.postMessage({ channel: VOICE_BLOB_CHANNEL, type: "audio-blob-revoked", url }, "*");
        return originalRevokeObjectURL(url);
      };
    } catch (_) {
      // 页面冻结 URL 对象时，已捕获的音频索引仍可正常读取。
    }
  }

  function getRequire() {
    return typeof window.require === "function" ? window.require : null;
  }

  function tryRequire(require, name) {
    try { return require?.(name) || null; } catch (_) { return null; }
  }

  function isAudioBytes(bytes, mime) {
    if (!(bytes instanceof Uint8Array) || bytes.length < 4) return false;
    if (mime === "audio/mpeg") {
      return (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33)
        || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0);
    }
    if (mime === "audio/wav") {
      return bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
        && bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45;
    }
    if (mime === "audio/ogg") return bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53;
    return bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
  }

  function audioMimeForBytes(value) {
    const bytes = toUint8Array(value);
    if (!bytes || bytes.length < 4 || bytes.length > 15 * 1024 * 1024) return "";
    for (const mime of AUDIO_MIMES) {
      if (isAudioBytes(bytes, mime)) return mime;
    }
    return "";
  }

  function isWhatsAppMediaUrl(value) {
    const url = typeof value === "string" ? value : String(value?.url || "");
    return /^https:\/\/(?:[a-z0-9-]+\.)*whatsapp\.net\/v\/t\d+[./-]/i.test(url);
  }

  async function audioResponseBytes(response) {
    const copy = response.clone();
    const reader = copy.body?.getReader?.();
    if (!reader) {
      const buffer = await copy.arrayBuffer();
      return buffer.byteLength <= 15 * 1024 * 1024 ? buffer : null;
    }
    const chunks = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 15 * 1024 * 1024) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes.buffer;
  }

  function captureAudioBytes(value, messageId = pendingVoicePlayback?.expiresAt >= Date.now() ? pendingVoicePlayback.messageId : "") {
    const id = String(messageId || "").trim();
    const bytes = toUint8Array(value);
    const mimeType = audioMimeForBytes(bytes);
    if (!id || !mimeType) return false;
    rememberMessageAudio(id, new Blob([bytes.slice()], { type: mimeType }));
    return true;
  }

  function installAudioCaptureHooks() {
    const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
    const decode = AudioContextConstructor?.prototype?.decodeAudioData;
    if (typeof decode === "function" && !decode.__shardxVoiceCapture) {
      const wrapped = function (audioData) {
        try { captureAudioBytes(audioData); } catch (_) { /* Keep WhatsApp playback unaffected. */ }
        return decode.apply(this, arguments);
      };
      wrapped.__shardxVoiceCapture = true;
      try { AudioContextConstructor.prototype.decodeAudioData = wrapped; } catch (_) { /* The browser may expose a read-only prototype. */ }
    }

    const originalFetch = window.fetch;
    if (typeof originalFetch === "function" && !originalFetch.__shardxVoiceCapture) {
      const wrapped = function () {
        const messageId = pendingVoicePlayback?.expiresAt >= Date.now() ? pendingVoicePlayback.messageId : "";
        const request = arguments[0];
        const requestUrl = typeof request === "string" ? request : String(request?.url || "");
        const mediaRequest = isWhatsAppMediaUrl(requestUrl);
        const result = originalFetch.apply(this, arguments);
        if (messageId && (mediaRequest || /audio\//i.test(String(arguments[1]?.headers?.accept || "")))) {
          result.then((response) => {
            if (!response?.ok || (!mediaRequest && !/^audio\//i.test(response.headers?.get?.("content-type") || ""))) return;
            const size = Number(response.headers?.get?.("content-length") || 0);
            if (size > 15 * 1024 * 1024) return;
            audioResponseBytes(response).then((buffer) => captureAudioBytes(buffer, messageId)).catch(() => {});
          }).catch(() => {});
        }
        return result;
      };
      wrapped.__shardxVoiceCapture = true;
      try { window.fetch = wrapped; } catch (_) { /* The browser may expose a read-only fetch function. */ }
    }

    const Xhr = window.XMLHttpRequest;
    if (Xhr?.prototype && !Xhr.prototype.__shardxVoiceCapture) {
      const originalOpen = Xhr.prototype.open;
      if (typeof originalOpen === "function") {
        const wrappedOpen = function () {
          this.__shardxVoiceRequestUrl = String(arguments[1] || "");
          return originalOpen.apply(this, arguments);
        };
        try { Xhr.prototype.open = wrappedOpen; } catch (_) { /* The browser may expose a read-only XMLHttpRequest prototype. */ }
      }
      const originalSend = Xhr.prototype.send;
      if (typeof originalSend === "function") {
        const wrapped = function () {
          const xhr = this;
          const messageId = pendingVoicePlayback?.expiresAt >= Date.now() ? pendingVoicePlayback.messageId : "";
          const mediaRequest = isWhatsAppMediaUrl(xhr.__shardxVoiceRequestUrl);
          if (messageId && mediaRequest) {
            xhr.addEventListener("load", () => {
              try {
                if (!mediaRequest && !isWhatsAppMediaUrl(xhr.responseURL) && !/^audio\//i.test(xhr.getResponseHeader("content-type") || "")) return;
                const size = Number(xhr.getResponseHeader("content-length") || 0);
                if (size > 15 * 1024 * 1024) return;
                const response = xhr.responseType === "blob" ? xhr.response : xhr.responseType === "arraybuffer" ? xhr.response : null;
                if (isBlobLike(response)) response.arrayBuffer().then((buffer) => captureAudioBytes(buffer, messageId)).catch(() => {});
                else if (response) captureAudioBytes(response, messageId);
              } catch (_) { /* Ignore response types that cannot be inspected as audio bytes. */ }
            }, { once: true });
          }
          return originalSend.apply(this, arguments);
        };
        wrapped.__shardxVoiceCapture = true;
        try {
          Xhr.prototype.send = wrapped;
          Xhr.prototype.__shardxVoiceCapture = true;
        } catch (_) { /* The browser may expose a read-only XMLHttpRequest prototype. */ }
      }
    }
  }

  installAudioCaptureHooks();

  function extensionForMime(mime) {
    return mime === "audio/wav" ? "wav" : mime === "audio/ogg" ? "ogg" : mime === "audio/webm" ? "webm" : "mp3";
  }

  function base64FromBuffer(buffer) {
    const bytes = new Uint8Array(buffer);
    let output = "";
    const chunkSize = 0x8000;
    for (let index = 0; index < bytes.length; index += chunkSize) {
      output += String.fromCharCode(...bytes.subarray(index, Math.min(index + chunkSize, bytes.length)));
    }
    return btoa(output);
  }

  function isBlobLike(value) {
    return Boolean(value && typeof value.size === "number" && typeof value.arrayBuffer === "function");
  }

  function collectMessageMediaData(value, output, seen, budget, depth = 0) {
    if (!value || typeof value !== "object" || seen.has(value) || depth > 7 || budget.remaining <= 0 || isBlobLike(value)) return;
    seen.add(value);
    budget.remaining -= 1;
    let keys;
    try { keys = Object.keys(value); } catch (_) { return; }
    for (const key of keys) {
      let item;
      try { item = value[key]; } catch (_) { continue; }
      if (/^_?mediaData$/i.test(key) && item && typeof item === "object") output.add(item);
      if (item && typeof item === "object" && !isBlobLike(item)) {
        collectMessageMediaData(item, output, seen, budget, depth + 1);
      }
    }
  }

  function audioMessageRoot(messageId) {
    const roots = Array.from(document.querySelectorAll('[data-testid="msg-container"]'));
    const root = roots.find((node) => {
      const owner = node.getAttribute("data-id") ? node : node.closest?.("[data-id]");
      return owner?.getAttribute("data-id") === messageId;
    });
    return root || Array.from(document.querySelectorAll('#main [data-id]'))
      .find((node) => node.getAttribute("data-id") === messageId) || null;
  }

  function messageMediaData(messageId) {
    const output = new Set();
    const budget = { remaining: 1200 };
    const seen = new WeakSet();
    const require = getRequire();
    if (require) {
      const collections = tryRequire(require, "WAWebCollections");
      const message = collections?.Msg?.get?.(messageId)
        || collections?.Message?.get?.(messageId)
        || collections?.getMessage?.(messageId);
      const direct = message?.mediaData || message?._mediaData;
      if (direct && typeof direct === "object") output.add(direct);
    }

    const root = audioMessageRoot(messageId);
    if (!root) return Array.from(output);

    const nodes = [root, ...root.querySelectorAll("*")];
    for (const node of nodes) {
      let keys;
      try { keys = Object.keys(node); } catch (_) { continue; }
      for (const key of keys) {
        let value;
        try { value = node[key]; } catch (_) { continue; }
        if (key.startsWith("__reactProps$") || key.startsWith("__reactInternalInstance$")) {
          collectMessageMediaData(value, output, seen, budget);
        }
        if (!key.startsWith("__reactFiber$")) continue;
        for (let fiber = value, depth = 0; fiber && depth < 24; fiber = fiber.return, depth += 1) {
          collectMessageMediaData(fiber.memoizedProps, output, seen, budget);
          collectMessageMediaData(fiber.pendingProps, output, seen, budget);
          collectMessageMediaData(fiber.memoizedState, output, seen, budget);
          if (fiber.stateNode && typeof fiber.stateNode === "object" && !fiber.stateNode.nodeType) {
            collectMessageMediaData(fiber.stateNode, output, seen, budget);
          }
        }
      }
    }
    return Array.from(output);
  }

  function audioBlobInMediaData(mediaData) {
    for (const key of ["mediaBlob", "audioBlob", "blob"]) {
      let direct;
      try { direct = mediaData?.[key]; } catch (_) { continue; }
      if (isBlobLike(direct)) return direct;
    }
    const seen = new WeakSet();
    const pending = [{ value: mediaData, depth: 0 }];
    let visited = 0;
    while (pending.length && visited < 256) {
      const { value, depth } = pending.shift();
      if (!value || typeof value !== "object" || seen.has(value) || depth > 5) continue;
      if (isBlobLike(value)) return value;
      seen.add(value);
      visited += 1;
      let keys;
      try { keys = Object.keys(value); } catch (_) { continue; }
      for (const key of keys) {
        if (!/blob|audio|file|data/i.test(key)) continue;
        let item;
        try { item = value[key]; } catch (_) { continue; }
        if (isBlobLike(item)) return item;
        if (item && typeof item === "object") pending.push({ value: item, depth: depth + 1 });
      }
    }
    return null;
  }

  function audioUrlInMediaData(mediaData) {
    for (const key of ["blobUrl", "objectUrl", "url", "src", "currentSrc", "renderableUrl", "staticUrl"]) {
      const value = String(mediaData?.[key] || "").trim();
      if (/^(?:blob:|https?:\/\/)/i.test(value)) return value;
    }
    return "";
  }

  function messageVoiceDuration(root) {
    const value = String(root?.innerText || "").match(/\b(\d{1,2}):(\d{2})\b/);
    return value ? Number(value[1]) * 60 + Number(value[2]) : NaN;
  }

  function durationMatches(mediaData, expectedDuration) {
    if (!Number.isFinite(expectedDuration)) return false;
    const duration = Number(mediaData?.duration);
    if (!Number.isFinite(duration) || duration <= 0) return false;
    return Math.abs(duration - expectedDuration) <= 1 || Math.abs(duration / 1000 - expectedDuration) <= 1;
  }

  function messageAudioCandidate(messageId) {
    const candidates = [];
    for (const mediaData of messageMediaData(messageId)) {
      const blob = audioBlobInMediaData(mediaData);
      const url = blob ? "" : audioUrlInMediaData(mediaData);
      if (!blob && !url) continue;
      const existing = candidates.find((candidate) => candidate.blob === blob && candidate.url === url);
      if (!existing) candidates.push({ blob, url, mediaData });
    }
    if (candidates.length <= 1) return candidates[0] || null;
    const root = audioMessageRoot(messageId);
    const expectedDuration = messageVoiceDuration(root);
    const matching = candidates.filter((candidate) => durationMatches(candidate.mediaData, expectedDuration));
    return matching.length === 1 ? matching[0] : null;
  }

  function messageAudioMetadata(messageId) {
    const root = audioMessageRoot(messageId);
    const expectedDuration = messageVoiceDuration(root);
    const unique = new Map();
    for (const mediaData of messageMediaData(messageId)) {
      let size = 0;
      let mimeType = "";
      let duration = NaN;
      let filehash = "";
      try { size = Number(mediaData?.size || mediaData?.fileLength || mediaData?.__x_size || 0); } catch (_) {}
      try { mimeType = String(mediaData?.mimetype || mediaData?.mimeType || mediaData?.__x_mimetype || "").split(";")[0].trim().toLowerCase(); } catch (_) {}
      try { duration = Number(mediaData?.duration || mediaData?.__x_duration); } catch (_) {}
      try { filehash = String(mediaData?.filehash || mediaData?.__x_filehash || "").trim(); } catch (_) {}
      if (!Number.isFinite(size) || size <= 0 || !mimeType.startsWith("audio/")) continue;
      const item = { size, mimeType, duration, filehash };
      unique.set([size, mimeType, duration, filehash].join("|"), item);
    }
    const items = Array.from(unique.values());
    if (Number.isFinite(expectedDuration)) {
      const matching = items.filter((item) => durationMatches(item, expectedDuration));
      if (matching.length) return matching;
    }
    return items;
  }

  function normalizeAudioHash(value) {
    return String(value || "").trim().replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  }

  function audioBlobFilehash(blob) {
    if (!isBlobLike(blob) || !window.crypto?.subtle) return Promise.resolve("");
    let pending = audioBlobHashCache.get(blob);
    if (!pending) {
      pending = blob.arrayBuffer()
        .then((buffer) => window.crypto.subtle.digest("SHA-256", buffer))
        .then((digest) => base64FromBuffer(digest))
        .catch(() => "");
      audioBlobHashCache.set(blob, pending);
    }
    return pending;
  }

  async function audioBlobMatchesMetadata(blob, metadata, requireFilehash = false) {
    if (!isBlobLike(blob)) return false;
    if (!metadata.length) return !requireFilehash;
    const mimeType = String(blob.type || "").split(";")[0].trim().toLowerCase();
    const matching = metadata.filter((item) => item.size === Number(blob.size)
      && (!item.mimeType || item.mimeType === mimeType));
    if (!matching.length) return false;
    const hashes = matching.map((item) => normalizeAudioHash(item.filehash)).filter(Boolean);
    if (!hashes.length) return !requireFilehash;
    return hashes.includes(normalizeAudioHash(await audioBlobFilehash(blob)));
  }

  function bindCapturedAudioToMessage(url, messageId) {
    const entry = capturedAudioBlobs.get(url);
    if (!entry || (entry.messageId && entry.messageId !== messageId)) return false;
    if (!entry.messageId) {
      entry.messageId = messageId;
      messageAudioUrls.set(messageId, url);
      window.postMessage({ channel: VOICE_BLOB_CHANNEL, type: "audio-blob", url, mimeType: entry.mimeType, createdAt: entry.createdAt, messageId, size: entry.size }, "*");
    }
    return true;
  }

  async function readAudioSource(url, mimeType = "audio/ogg", messageId = "", metadata = []) {
    const response = await fetch(url, { credentials: "include" });
    if (!response.ok) throw new Error(`语音读取失败（HTTP ${response.status}）`);
    const blob = await response.blob();
    if (blob.size > 15 * 1024 * 1024) throw new Error("语音文件超过 15 MB");
    if (messageId && !(await audioBlobMatchesMetadata(blob, metadata))) {
      throw new Error("语音文件指纹与当前消息不匹配，拒绝跨消息读取。");
    }
    return {
      base64: base64FromBuffer(await blob.arrayBuffer()),
      mimeType: String(blob.type || mimeType || response.headers.get("content-type") || "audio/ogg").split(";")[0],
    };
  }

  async function readAudioBlob(payload) {
    const messageId = String(payload?.messageId || "").trim();
    const requestedUrl = String(payload?.url || "").trim();
    if (!messageId) throw new Error("缺少语音消息标识。");

    const metadata = messageAudioMetadata(messageId);
    const candidate = messageAudioCandidate(messageId);
    if (candidate?.blob) {
      if (candidate.blob.size > 15 * 1024 * 1024) throw new Error("语音文件超过 15 MB");
      if (await audioBlobMatchesMetadata(candidate.blob, metadata)) {
        return { base64: base64FromBuffer(await candidate.blob.arrayBuffer()), mimeType: String(candidate.blob.type || candidate.mediaData?.mimeType || candidate.mediaData?.mimetype || "audio/ogg").split(";")[0] };
      }
    }
    if (candidate?.url) {
      try { return await readAudioSource(candidate.url, candidate.mediaData?.mimeType || candidate.mediaData?.mimetype, messageId, metadata); }
      catch (error) { if (!/指纹与当前消息不匹配/.test(error?.message || "")) throw error; }
    }

    const capturedFile = messageAudioFiles.get(messageId);
    if (capturedFile && capturedFile.size <= 15 * 1024 * 1024 && await audioBlobMatchesMetadata(capturedFile, metadata)) {
      return {
        base64: base64FromBuffer(await capturedFile.arrayBuffer()),
        mimeType: String(capturedFile.type || "audio/ogg").split(";")[0],
      };
    }

    const messageUrl = messageAudioUrls.get(messageId) || "";
    const messageUrlEntry = capturedAudioBlobs.get(messageUrl);
    if (messageUrlEntry?.messageId === messageId && messageUrlEntry.blob
      && await audioBlobMatchesMetadata(messageUrlEntry.blob, metadata)) {
      return { base64: base64FromBuffer(await messageUrlEntry.blob.arrayBuffer()), mimeType: messageUrlEntry.mimeType };
    }

    if (requestedUrl) {
      const captured = capturedAudioBlobs.get(requestedUrl);
      if (!captured) throw new Error("页面尚未捕获到该语音的 Blob 地址，请先播放一次语音。");
      if (captured.messageId && captured.messageId !== messageId) {
        throw new Error("该语音文件已绑定到另一条消息，拒绝跨消息读取。");
      }
      if (captured.blob && captured.blob.size <= 15 * 1024 * 1024
        && await audioBlobMatchesMetadata(captured.blob, metadata, true)) {
        bindCapturedAudioToMessage(requestedUrl, messageId);
        return { base64: base64FromBuffer(await captured.blob.arrayBuffer()), mimeType: captured.mimeType };
      }
      if (captured.messageId === messageId) {
        return readAudioSource(requestedUrl, captured.mimeType, messageId, metadata);
      }
      throw new Error("无法验证这条语音与当前消息一致，拒绝跨消息读取。");
    }

    for (const [url, entry] of capturedAudioBlobs) {
      if (entry.messageId || !entry.blob || entry.size > 15 * 1024 * 1024) continue;
      if (!await audioBlobMatchesMetadata(entry.blob, metadata, true)) continue;
      bindCapturedAudioToMessage(url, messageId);
      return { base64: base64FromBuffer(await entry.blob.arrayBuffer()), mimeType: entry.mimeType };
    }

    throw new Error("尚未捕获到与这条消息指纹匹配的语音文件，请先播放这条语音。");
  }

  let chatImageLoader;
  async function readChatImage(payload) {
    const id=String(payload?.messageId || ""), url=String(payload?.url || "");
    const helper=globalThis.ShardXChatImages, root=helper?.messageRoot(document,id);
    if (!id || id.length>500 || !helper) throw Error("图片消息标识无效");
    // A queued message may leave the DOM while its exact native model remains loaded.
    // Caller URLs are never fetched; album elements must still match their own slot.
    const bound = root && helper.images(root).some(img=>(img.currentSrc || img.src)===url);
    const require=getRequire(), collections=require && tryRequire(require,"WAWebCollections");
    let message=collections?.Msg?.get?.(id) || collections?.Message?.get?.(id);
    if(!message && typeof collections?.Msg?.getMessagesById==="function"){
      const found=await collections.Msg.getMessagesById([id]);
      message=found?.messages?.[0];
    }
    let downloadError;
    if (message && (message.type==="image" || message.__x_type==="image")) {
      const nativeId=String(message.id?._serialized || message.id?.toString?.() || "");
      if(nativeId!==id)throw Error("图片与原生消息不匹配");
      if(globalThis.ShardXChatImageLoader.restricted(message))throw Error("阅后即焚或已撤回图片不参与自动备份");
      try {
        chatImageLoader ||= globalThis.ShardXChatImageLoader.create({
          compress:blob=>helper.compress(blob),
          readCache:msg=>tryRequire(require,"WAWebMediaInMemoryBlobCache")?.InMemoryMediaBlobCache?.get?.(msg.mediaObject?.filehash),
          reason:tryRequire(require,"WAWebWamEnumWebcRmrReasonCode")?.WEBC_RMR_REASON_CODE?.OTHER ?? 0,
        });
        return await chatImageLoader.capture(message);
      } catch(error) { downloadError=error; }
    }
    if (!bound) throw downloadError || Error("图片尚未加载，等待会话消息可用后自动补采");
    try {
      return {...await helper.capture(document,id,{url}),captureSource:"displayed-image",
        ...(downloadError?{imageError:downloadError.message}:{})};
    } catch (_) {
      throw downloadError || Error("图片尚未加载，插件将在后续备份中自动补采");
    }
  }

  function toUint8Array(value) {
    if (!value) return null;
    if (value instanceof Uint8Array) return value;
    const byteLength = Number(value.byteLength);
    if (Number.isFinite(byteLength) && byteLength >= 0) {
      try {
        return new Uint8Array(value.buffer || value, Number(value.byteOffset) || 0, byteLength);
      } catch (_) {
        // WhatsApp 的模块和页面脚本可能来自不同 Realm，不能依赖 instanceof。
      }
    }
    if (typeof value.length === "number") {
      try { return Uint8Array.from(value); } catch (_) { /* 返回不可读 */ }
    }
    return null;
  }

  function oggPage(packet, sequence, flags, granule, serial) {
    const segments = Math.floor(packet.length / 255) + 1;
    const page = new Uint8Array(27 + segments + packet.length);
    const view = new DataView(page.buffer);
    page.set([79, 103, 103, 83, 0, flags]);
    view.setUint32(6, granule >>> 0, true);
    view.setUint32(10, Math.floor(granule / 4294967296), true);
    view.setUint32(14, serial, true);
    view.setUint32(18, sequence, true);
    page[26] = segments;
    for (let i = 0; i < segments; i++) page[27 + i] = Math.min(255, packet.length - i * 255);
    page.set(packet, 27 + segments);
    let crc = 0;
    for (const byte of page) {
      crc ^= byte << 24;
      for (let bit = 0; bit < 8; bit++) crc = (crc << 1) ^ (crc & 0x80000000 ? 0x04c11db7 : 0);
    }
    view.setUint32(22, crc >>> 0, true);
    return page;
  }

  async function encodePttOpus(samples) {
    if (typeof AudioEncoder !== "function" || typeof AudioData !== "function") {
      throw new Error("当前浏览器缺少 Opus 编码器，语音未发送。");
    }
    const config = { codec: "opus", sampleRate: 48000, numberOfChannels: 1, bitrate: 32000 };
    const support = await AudioEncoder.isConfigSupported(config);
    if (!support.supported) throw new Error("当前浏览器不支持 Opus 编码，语音未发送。");
    const packets = [];
    let encodeError;
    let preSkip = 312; // Opus encoder lookahead: replaced by its OpusHead when supplied.
    const encoder = new AudioEncoder({
      output(chunk, metadata) {
        const bytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(bytes);
        const description = toUint8Array(metadata?.decoderConfig?.description);
        if (description?.length >= 19 && new TextDecoder().decode(description.subarray(0, 8)) === "OpusHead") {
          preSkip = new DataView(description.buffer, description.byteOffset, description.byteLength).getUint16(10, true);
        }
        packets.push({ bytes, samples: Math.round((chunk.duration || 20000) * 48000 / 1000000) });
      },
      error(error) { encodeError = error; },
    });
    try {
      encoder.configure(config);
      for (let offset = 0; offset < samples.length; offset += 960) {
        const pcm = new Float32Array(960);
        pcm.set(samples.subarray(offset, Math.min(samples.length, offset + 960)));
        const data = new AudioData({
          format: "f32-planar", sampleRate: 48000, numberOfFrames: 960, numberOfChannels: 1,
          timestamp: Math.round(offset * 1000000 / 48000), data: pcm,
        });
        try { encoder.encode(data); } finally { data.close(); }
        while (encoder.encodeQueueSize > 30 && !encodeError) {
          await new Promise(resolve => setTimeout(resolve, 0));
        }
        if (encodeError) throw encodeError;
      }
      await encoder.flush();
      if (encodeError) throw encodeError;
    } finally { if (encoder.state !== "closed") encoder.close(); }
    if (!packets.length) throw new Error("Opus 编码未返回音频，语音未发送。");
    const header = new Uint8Array(19);
    header.set(new TextEncoder().encode("OpusHead"));
    header[8] = 1;
    header[9] = 1;
    const headView = new DataView(header.buffer);
    headView.setUint16(10, preSkip, true);
    headView.setUint32(12, 48000, true);
    const tags = new Uint8Array(22);
    tags.set(new TextEncoder().encode("OpusTags"));
    new DataView(tags.buffer).setUint32(8, 6, true);
    tags.set(new TextEncoder().encode("niuniu"), 12);
    const serial = crypto.getRandomValues(new Uint32Array(1))[0];
    const pages = [oggPage(header, 0, 2, 0, serial), oggPage(tags, 1, 0, 0, serial)];
    let decodedSamples = 0;
    packets.forEach((packet, index) => {
      decodedSamples += packet.samples;
      const last = index === packets.length - 1;
      const granule = last ? samples.length + preSkip : decodedSamples;
      pages.push(oggPage(packet.bytes, index + 2, last ? 4 : 0, Math.max(0, granule), serial));
    });
    return new Uint8Array(await new Blob(pages).arrayBuffer());
  }

  async function preparePttFile(bytes, mime, filename) {
    const Context = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
    if (!Context) throw new Error("当前浏览器无法解码语音，语音未发送。");
    const context = new Context(1, 1, 48000);
    let decoded;
    try { decoded = await context.decodeAudioData(bytes.slice().buffer); }
    catch (_) { throw new Error("无法解码音频，语音未发送。"); }
    if (!decoded.length || decoded.sampleRate !== 48000 || !Number.isFinite(decoded.duration) || decoded.duration <= 0) {
      throw new Error("音频时长无效，语音未发送。");
    }
    const samples = new Float32Array(decoded.length);
    for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
      const channelData = decoded.getChannelData(channel);
      for (let i = 0; i < samples.length; i++) samples[i] += channelData[i] / decoded.numberOfChannels;
    }
    const isOpus = mime === "audio/ogg" && isAudioBytes(bytes, mime)
      && new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 128))).includes("OpusHead");
    const outputBytes = isOpus ? bytes : await encodePttOpus(samples);
    if (!isAudioBytes(outputBytes, "audio/ogg") || outputBytes.length > 8 * 1024 * 1024) {
      throw new Error("PTT 音频无效或超过 8 MB，语音未发送。");
    }
    const levels = Array.from({ length: 64 }, (_, index) => {
      const start = Math.floor(index * samples.length / 64);
      const end = Math.max(start + 1, Math.floor((index + 1) * samples.length / 64));
      let sum = 0;
      for (let i = start; i < end && i < samples.length; i++) sum += Math.abs(samples[i]);
      return sum / (end - start);
    });
    const peak = Math.max(...levels);
    const waveform = Uint8Array.from(levels, value => peak > 0 ? Math.round(value / peak * 100) : 0);
    const outputFilename = filename.replace(/\.[^.]+$/, "") + ".ogg";
    const outputMime = "audio/ogg; codecs=opus";
    return {
      file: new File([outputBytes], outputFilename, { type: outputMime }),
      filename: outputFilename, mime: outputMime, ptt: true,
      duration: Math.max(1, Math.ceil(decoded.duration)), waveform,
    };
  }

  function getActiveChat() {
    const require = getRequire();
    if (!require) throw new Error("WhatsApp 页面模块尚未就绪。");
    const collections = require("WAWebCollections");
    const chatCollection = collections?.Chat;
    const activeChat = chatCollection?.toArray?.().find((chat) => chat?.active);
    return activeChat || chatCollection?.getActive?.() || null;
  }

  function activeChatInfo() {
    const chat = getActiveChat();
    if (!chat) return { active: false, id: "", canSend: false };
    return {
      active: true,
      id: String(chat.id ?? ""),
      canSend: chat.canSend !== false,
    };
  }

  function setComposeText(payload) {
    const text = String(payload?.text ?? "").trim();
    if (!text) throw new Error("译文为空。");

    const chat = getActiveChat();
    if (!chat) throw new Error("没有找到当前 WhatsApp 会话。");
    const expectedChatId = String(payload?.expectedChatId ?? "");
    if (expectedChatId && String(chat.id ?? "") !== expectedChatId) {
      throw new Error("当前会话已变化，原文未发送。");
    }
    if (chat.canSend === false) throw new Error("当前会话不可发送消息。");
    if (typeof chat.setComposeContents !== "function") {
      throw new Error("当前 WhatsApp 版本不支持 ComposeBox 草稿写入。");
    }

    const require = getRequire();
    const timeUtils = require("WATimeUtils");
    const composeActions = require("WAWebComposeBoxActions")?.ComposeBoxActions;
    if (!composeActions || typeof composeActions.setTextContent !== "function") {
      throw new Error("当前 WhatsApp 版本不支持 ComposeBox 文本写入。");
    }

    const timestamp = typeof timeUtils?.unixTime === "function"
      ? timeUtils.unixTime()
      : Math.floor(Date.now() / 1000);
    chat.setComposeContents({ text, timestamp });
    composeActions.setTextContent(chat, text);

    return {
      active: true,
      id: String(chat.id ?? ""),
      text,
    };
  }

  function identityJid(value) {
    if (!value) return "";
    const candidates=typeof value==="string"?[value]:[
      value._serialized,
      typeof value.user==="string" && typeof value.server==="string"?value.user+"@"+value.server:"",
      String(value),
    ];
    for(const candidate of candidates){
      const jid=String(candidate || "").replace(/:\d+(?=@)/,"").replace(/@s\.whatsapp\.net$/,"@c.us");
      if(/^\d+(?:-\d+)?@(c\.us|lid|g\.us)$/.test(jid))return jid;
    }
    return "";
  }

  function syncIdentity() {
    const require = getRequire();
    if (!require) throw new Error("WhatsApp 页面模块尚未就绪。");
    const prefs = tryRequire(require,"WAWebUserPrefsMeUser");
    let accountId="";
    for(const name of ["getMaybeMePnUser","getMaybeMeLidUser"]){
      try {const jid=identityJid(prefs?.[name]?.());if(/^\d+@(c\.us|lid)$/.test(jid)){accountId=jid;break;}} catch (_) {}
    }
    // The chat collection is optional during WhatsApp startup. Its loading
    // failure must not discard an independently identified login account.
    const collection=tryRequire(require,"WAWebCollections")?.Chat;
    let chats=[],chat=null;
    try {const items=collection?.toArray?.();if(Array.isArray(items))chats=items;} catch (_) {}
    chat=chats.find(item=>item?.active) || null;
    if(!chat)try {chat=collection?.getActive?.() || null;} catch (_) {}
    const describe = item => ({id:identityJid(item.id),name:String(item.formattedTitle || item.name || item.contact?.formattedName || "")});
    const active=chat?describe(chat):null;
    return {accountId,active:active?.id?active:null,chats:chats.slice(0,5000).filter(Boolean).map(describe).filter(item=>item.id)};
  }

  async function stageAudio(payload) {
    if (stagingAudio) throw new Error("正在发送语音，请稍候。");
    if (!AUDIO_MIMES.has(payload?.mime) || typeof payload.base64 !== "string"
      || !payload.base64 || payload.base64.length > 11184812
      || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(payload.base64)) {
      throw new Error("无效的音频数据或音频超出 8 MB 限制。");
    }
    if (!payload.expectedChatId || !payload.expectedAccountId) throw new Error("缺少会话或账号标识，请重新选择当前聊天。");
    const require = getRequire();
    if (!require) throw new Error("WhatsApp 页面模块尚未就绪。");
    const getters = tryRequire(require, "WAWebFrontendChatGetters");
    const prepRawMedia = tryRequire(require, "WAWebPrepRawMedia")?.prepRawMedia;
    const OpaqueData = tryRequire(require, "WAWebMediaOpaqueData");
    if (typeof prepRawMedia !== "function" || typeof OpaqueData?.createFromData !== "function") {
      throw new Error("当前 WhatsApp 版本不支持原生 PTT 发送，语音未发送。");
    }
    const checkChat = () => {
      const chat = getActiveChat();
      const prefs = require("WAWebUserPrefsMeUser");
      const account = prefs?.getMaybeMePnUser?.() || prefs?.getMaybeMeLidUser?.();
      if (String(account || "") !== payload.expectedAccountId) throw new Error("WhatsApp 账号已变化，音频未放入聊天。");
      if (!chat || String(chat.id || "") !== payload.expectedChatId) throw new Error("当前会话已变化，音频未放入聊天。");
      if (chat.canSend === false) throw new Error("当前会话不可发送消息。");
      return chat;
    };
    let chat = checkChat();
    if (getters?.getAttachMediaContents?.(chat)) throw new Error("当前已有附件预览，请先发送或关闭它。");
    const bytes = Uint8Array.from(atob(payload.base64), char => char.charCodeAt(0));
    if (bytes.length < 4 || bytes.length > 8 * 1024 * 1024 || !isAudioBytes(bytes, payload.mime)) {
      throw new Error("音频不是有效的音频文件。");
    }
    const extension = extensionForMime(payload.mime);
    const filename = String(payload.filename || "voice." + extension).replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 150).replace(/\.(?:mp3|wav|ogg|webm)$/i, "") + "." + extension;
    stagingAudio = true;
    try {
      const prepared = await preparePttFile(bytes, payload.mime, filename);
      chat = checkChat();
      const opaque = await OpaqueData.createFromData(prepared.file, prepared.mime);
      checkChat();
      // scrm/WA-JS applies these before prepRawMedia, not only at sendToChat.
      const media = prepRawMedia(opaque, {
        isPtt: true, precomputedFields: { duration: prepared.duration, waveform: prepared.waveform },
      });
      if (!media || typeof media.waitForPrep !== "function" || typeof media.sendToChat !== "function") {
        throw new Error("WhatsApp 未接受 PTT 媒体准备，语音未发送。");
      }
      await media.waitForPrep();
      chat = checkChat();
      const mediaData = media.mediaData || media._mediaData;
      if (mediaData?.type !== "ptt") throw new Error("媒体准备未生成 PTT，已停止发送。");
      if (!mediaData.waveform?.length) throw new Error("PTT 波形缺失，已停止发送。");
      require("WAWebPrepareMessageSendingAction").prepareChatForMessageSending(chat);
      const sendResult = await media.sendToChat({ chat, options: { type: "audio", isPtt: true, waveform: true } });
      if (sendResult?.messageSendResult !== "OK") {
        throw new Error("PTT 已提交但未确认发送成功，请检查聊天记录，勿重复点击。" + (sendResult?.messageSendResult ? `（${sendResult.messageSendResult}）` : ""));
      }
      return { sent: true, ptt: true, audioAttachment: false, filename: prepared.filename, duration: prepared.duration, waveformLength: mediaData.waveform.length };
    } finally { stagingAudio = false; }
  }

  async function revokeMessage(payload) {
    const messageId = String(payload?.messageId ?? "").trim();
    if (!messageId) throw new Error("没有找到要撤回的消息。");

    const chat = getActiveChat();
    if (!chat) throw new Error("没有找到当前 WhatsApp 会话。");
    const require = getRequire();
    const collections = require("WAWebCollections");
    const message = collections?.Msg?.get?.(messageId)
      || collections?.Message?.get?.(messageId)
      || collections?.getMessage?.(messageId);
    if (!message) throw new Error("当前 WhatsApp 未找到这条消息。");
    if (message.id?.fromMe !== true && message.fromMe !== true) {
      throw new Error("只能撤回自己发送的消息。");
    }
    const remoteId = String(message.id?.remote ?? "");
    if (remoteId && remoteId !== String(chat.id ?? "")) {
      throw new Error("消息不属于当前会话。");
    }

    const sendMessages = require("WAWebChatSendMessages");
    if (typeof sendMessages?.sendRevokeMsgs !== "function") {
      throw new Error("当前 WhatsApp 版本不支持内部撤回接口。");
    }
    const result = await sendMessages.sendRevokeMsgs(chat, {
      type: "message",
      list: [message],
    }, true);
    if (result?.[0]?.messageSendResult && result[0].messageSendResult !== "OK") {
      throw new Error("WhatsApp 未接受撤回操作。");
    }
    return { revoked: true, messageId };
  }

  function cloneable(value, seen = new WeakSet()) {
    if (value === null || value === undefined || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
    if (typeof value !== "object" || seen.has(value)) return undefined;
    seen.add(value);
    if (Array.isArray(value)) return value.map((item) => cloneable(item, seen)).filter((item) => item !== undefined);
    const output = {};
    for (const key of Object.keys(value)) {
      const item = cloneable(value[key], seen);
      if (item !== undefined) output[key] = item;
    }
    return output;
  }

  function reply(message) {
    window.postMessage({
      channel: CHANNEL,
      type: "response",
      token: sessionToken,
      requestId: message.requestId,
      ok: message.ok,
      result: cloneable(message.result),
      error: message.error,
    }, "*");
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || event.data.channel !== CHANNEL) return;
    const message = event.data;
    if (message.type !== "request" || !ACTIONS.has(message.action)) return;
    if (typeof message.token !== "string" || !message.token || typeof message.requestId !== "string") return;
    if (!sessionToken) sessionToken = message.token;
    if (sessionToken !== message.token) return;

    try {
      const result = message.action === "get-active-chat"
        ? activeChatInfo()
        : message.action === "get-sync-identity"
          ? syncIdentity()
        : message.action === "set-compose-text"
          ? setComposeText(message.payload)
          : message.action === "stage-audio"
          ? stageAudio(message.payload)
          : message.action === "read-audio-blob"
            ? readAudioBlob(message.payload)
            : message.action === "read-chat-image"
              ? readChatImage(message.payload)
            : revokeMessage(message.payload);
      if (result && typeof result.then === "function") {
        result.then((value) => reply({ ...message, ok: true, result: value }))
          .catch((error) => reply({ ...message, ok: false, error: error instanceof Error ? error.message : String(error) }));
      } else {
        reply({ ...message, ok: true, result });
      }
    } catch (error) {
      reply({ ...message, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }, true);
})();
