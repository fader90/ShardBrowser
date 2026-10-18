(function () {
  "use strict";

  const CHANNEL = "shardx-web-assistant-compose-v1";
  const INSTANCE_KEY = "__shardxWebAssistantComposeBridge";
  const ACTIONS = new Set(["get-active-chat", "get-sync-identity", "set-compose-text", "revoke-message", "stage-audio", "read-audio-blob"]);
  const VOICE_BLOB_CHANNEL = "shardx-web-assistant-voice-v1";

  if (window[INSTANCE_KEY]) return;
  window[INSTANCE_KEY] = true;

  let sessionToken = "";
  let stagingAudio = false;
  const AUDIO_MIMES = new Set(["audio/mpeg", "audio/wav", "audio/ogg", "audio/webm"]);
  const capturedAudioBlobs = new Map();

  function announceAudioBlob(url, mimeType) {
    const normalizedMime = String(mimeType || "").split(";")[0].toLowerCase();
    if (!/^blob:https?:\/\//i.test(url) || !normalizedMime.startsWith("audio/")) return;
    const entry = { url, mimeType: normalizedMime, createdAt: Date.now() };
    capturedAudioBlobs.set(url, entry);
    while (capturedAudioBlobs.size > 80) capturedAudioBlobs.delete(capturedAudioBlobs.keys().next().value);
    window.postMessage({ channel: VOICE_BLOB_CHANNEL, type: "audio-blob", ...entry }, "*");
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.data?.channel !== VOICE_BLOB_CHANNEL || event.data?.type !== "request-audio-blobs") return;
    window.postMessage({
      channel: VOICE_BLOB_CHANNEL,
      type: "audio-blob-list",
      items: Array.from(capturedAudioBlobs.values()),
    }, "*");
  }, true);

  const originalCreateObjectURL = URL.createObjectURL?.bind(URL);
  if (originalCreateObjectURL && !URL.__shardxVoiceCreateObjectURL) {
    try {
      URL.__shardxVoiceCreateObjectURL = true;
      URL.createObjectURL = function (object) {
        const url = originalCreateObjectURL(object);
        announceAudioBlob(url, object?.type);
        return url;
      };
    } catch (_) {
      // 某些页面会冻结 URL 对象；此时仍保留其它桥接能力。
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

  async function readAudioBlob(payload) {
    const url = String(payload?.url || "").trim();
    const captured = capturedAudioBlobs.get(url);
    if (!captured) throw new Error("页面尚未捕获到该语音的 Blob 地址，请先播放一次语音。");
    const response = await fetch(url, { credentials: "include" });
    if (!response.ok) throw new Error(`语音 Blob 读取失败（HTTP ${response.status}）`);
    const blob = await response.blob();
    if (blob.size > 15 * 1024 * 1024) throw new Error("语音文件超过 15 MB");
    const buffer = await blob.arrayBuffer();
    return {
      base64: base64FromBuffer(buffer),
      mimeType: String(blob.type || captured.mimeType || "audio/ogg").split(";")[0],
    };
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
    tags.set(new TextEncoder().encode("ShardX"), 12);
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

  function syncIdentity() {
    const require = getRequire();
    if (!require) throw new Error("WhatsApp 页面模块尚未就绪。");
    // Confirmed exports in captured 011-script.js; names are never account keys.
    const prefs = require("WAWebUserPrefsMeUser");
    const account = prefs?.getMaybeMePnUser?.() || prefs?.getMaybeMeLidUser?.();
    const chat = getActiveChat();
    const chats = require("WAWebCollections")?.Chat?.toArray?.() || [];
    const describe = (item) => ({ id: String(item.id || ""), name: String(item.formattedTitle || item.name || item.contact?.formattedName || "") });
    return { accountId: String(account || ""), active: chat ? describe(chat) : null, chats: chats.slice(0,5000).map(describe) };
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
