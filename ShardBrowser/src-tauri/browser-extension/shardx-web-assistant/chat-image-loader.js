// Native WhatsApp media downloads stay in the logged-in page, never on the server.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ShardXChatImageLoader = api;
})(globalThis, function () {
  "use strict";
  const MAX_SOURCE_BYTES = 40 * 1024 * 1024;
  const isBlob = value => value && typeof value.size === "number" && typeof value.arrayBuffer === "function";
  function restricted(message) {
    const media = message?.mediaData || message?._mediaData;
    return Boolean(message?.isViewOnce || message?.__x_isViewOnce || media?.isViewOnce || media?.__x_isViewOnce
      || message?.isRevoked || message?.__x_isRevoked || message?.type === "revoked");
  }
  async function cachedBlob(message, cached) {
    for (const media of [{mediaBlob:cached}, message.mediaObject, message.mediaData, message._mediaData]) {
      for (let blob of [media?.mediaBlob, media?.blob]) {
        try {
          if (!isBlob(blob) && typeof blob?.getBlob === "function") blob = await blob.getBlob();
          if (!isBlob(blob) && typeof blob?.forceToBlob === "function") blob = await blob.forceToBlob();
          if (!isBlob(blob)) blob = blob?._blob || blob?.blob;
          if (isBlob(blob) && blob.size && blob.size <= MAX_SOURCE_BYTES
            && /^image\/(?:jpeg|png|webp)$/i.test(String(blob.type).split(";")[0])) return blob;
        } catch (_) { /* Evicted opaque data may coexist with another readable cache. */ }
      }
    }
    return null;
  }
  function create({compress, readCache = () => null, now = Date.now, reason = 0} = {}) {
    const entries = new Map(), queue = [];
    let active = false, cacheBytes = 0;
    async function read(message) {
      let cached;
      try { cached = await readCache(message); } catch (_) { /* Native cache is version-dependent. */ }
      return cachedBlob(message, cached);
    }
    function remember(entry, value) {
      cacheBytes -= entry.value?.imageBase64?.length || 0;
      entry.value = value;
      cacheBytes += value.imageBase64?.length || 0;
      for (const old of entries.values()) {
        if (cacheBytes <= 8 * 1024 * 1024) break;
        if (old === entry || !old.value) continue;
        cacheBytes -= old.value.imageBase64?.length || 0;
        old.value = null;
      }
    }
    async function pump() {
      if (active || !queue.length) return;
      active = true;
      const entry = queue.shift(), message = entry.message;
      try {
        if (restricted(message)) throw Error("该图片不参与自动备份");
        await message.downloadMedia({
          downloadEvenIfExpensive: false, isAutoDownload: true, isUserInitiated: false,
          shouldSequenceDownload: true, rmrReason: reason,
        });
        if (restricted(message)) throw Error("该图片已失效");
        const blob = await read(message);
        if (!blob) throw Error("WhatsApp 尚未提供可读取的图片文件");
        remember(entry, {...await compress(blob), captureSource: "message-file"});
        entry.attempts = 0; entry.error = "";
      } catch (_) {
        entry.attempts++;
        entry.retryAt = now() + Math.min(10 * 60 * 1000, 30000 * 2 ** Math.min(entry.attempts - 1, 5));
        entry.error = "自动下载暂未完成，插件将在稍后重试";
      } finally {
        entry.pending = false; active = false;
        void pump();
      }
    }
    async function capture(message) {
      if (restricted(message)) throw Error("阅后即焚或已撤回图片不参与自动备份");
      if (Number(message.size || message.mediaObject?.size || message.mediaData?.size) > MAX_SOURCE_BYTES)
        throw Error("图片原文件超过 40 MiB 自动采集上限");
      let entry = entries.get(message);
      if (entry?.value) return {...entry.value};
      const blob = await read(message);
      if (blob) {
        const value = {...await compress(blob), captureSource: "message-file"};
        if (entry) remember(entry, value);
        return value;
      }
      if (typeof message.downloadMedia !== "function") throw Error("当前 WhatsApp 版本未提供自动图片下载入口");
      if (!entry) {
        if (entries.size >= 128) {
          const old = [...entries.values()].find(item => !item.pending);
          if (!old) throw Error("自动图片队列繁忙，下一轮备份重试");
          cacheBytes -= old.value?.imageBase64?.length || 0;
          entries.delete(old.message);
        }
        entry = {message, value: null, pending: false, retryAt: 0, attempts: 0, error: ""};
        entries.set(message, entry);
      }
      if (!entry.pending && now() >= entry.retryAt) {
        if (queue.length >= 32) throw Error("自动图片队列繁忙，下一轮备份重试");
        entry.pending = true; queue.push(entry); void pump();
      }
      throw Error(entry.error || "图片已进入自动下载队列，无需手动打开");
    }
    return {capture};
  }
  return {create, cachedBlob, restricted};
});
