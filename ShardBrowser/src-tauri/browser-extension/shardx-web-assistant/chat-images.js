// Shared in the page and isolated worlds. No network requests or original-file persistence.
(() => {
  "use strict";
  const MAX_EDGE = 2560, MAX_BYTES = 600 * 1024;
  const cache = new Map(); let cacheBytes = 0;
  const EXCLUDE = '[data-testid*="quoted"], .quoted-mention, .quoted-box, .shardx-translation, .shardx-ai-result, .shardx-voice-result, [data-testid*="avatar"], [data-testid*="profile-picture"], [data-testid*="reaction"], [data-testid*="link-preview"], [data-testid*="sticker"], [data-testid="video-thumb"]';
  function images(root) {
    const candidates=[...root.querySelectorAll("img")].filter(img =>
      !img.closest(EXCLUDE) && !img.classList.contains("emoji")
      && !/emoji|avatar|sticker/i.test(img.getAttribute("data-testid") || "")
      && /^(blob:|https?:|data:image\/(?:jpeg|png|webp);)/i.test(img.currentSrc || img.src || ""));
    const groups=[],identity=globalThis.ShardXImageIdentity;
    const area=img=>img.complete?img.naturalWidth*img.naturalHeight:0;
    const source=img=>img.currentSrc || img.src;
    const overlaps=(a,b)=>{
      const x=a.getBoundingClientRect(),y=b.getBoundingClientRect();
      const intersection=Math.max(0,Math.min(x.right,y.right)-Math.max(x.left,y.left))*Math.max(0,Math.min(x.bottom,y.bottom)-Math.max(x.top,y.top));
      const largest=Math.max(x.width*x.height,y.width*y.height);
      return largest>0 && intersection/largest>.9;
    };
    for(const img of candidates) {
      const tile=img.closest('[data-testid="image-thumb"]');
      const group=groups.find(item=>{
        if(tile && item.tile && tile!==item.tile)return false;
        const sameTile=tile && tile===item.tile,siblings=img.parentElement===item.img.parentElement;
        if(source(item.img)===source(img))return sameTile || siblings;
        // A known single-photo tile may contain an unloaded/full/blurred layer.
        // Different tiles remain independent even when they show identical photos.
        const layered=overlaps(img,item.img);
        if(!sameTile && !layered && (!siblings || (Math.max(img.naturalWidth,img.naturalHeight)<800)===(Math.max(item.img.naturalWidth,item.img.naturalHeight)<800)))return false;
        if(!area(img) || !area(item.img))return Boolean(sameTile);
        if(!identity)return Boolean(sameTile);
        const a=identity?.signature(item.img),b=identity?.signature(img);
        return identity.same(a,b);
      });
      if(!group)groups.push({img,tile});
      else if(area(img)>area(group.img))group.img=img;
    }
    return groups.map(item=>item.img);
  }
  function messageRoot(doc, id) {
    return [...doc.querySelectorAll('#main [data-testid="msg-container"]')].find(node =>
      (node.closest('[data-testid^="conv-msg-"][data-id], .message-in[data-id], .message-out[data-id]')?.getAttribute("data-id") || node.getAttribute("data-id")) === id);
  }
  async function compress(source) {
    const cacheable=source instanceof Blob || source.tagName==="IMG";
    const key=source instanceof Blob?source:[source,source.currentSrc || source.src,source.naturalWidth,source.naturalHeight];
    const cached=cacheable?cache.get(source):null;
    if(cached && (key===source || cached.key.slice(1).every((v,i)=>v===key[i+1])))return {...cached.value};
    let bitmap;
    const original=source;
    try {
      if (source instanceof Blob) {
        if (!/^image\/(?:jpeg|png|webp)$/.test(source.type) || source.size > 40 * 1024 * 1024) throw Error("图片格式或原文件大小不适合备份");
        bitmap = await createImageBitmap(source);
        source = bitmap;
      }
      const originalWidth = source.naturalWidth || source.width, originalHeight = source.naturalHeight || source.height;
      if (!originalWidth || !originalHeight || originalWidth * originalHeight > 60e6) throw Error("图片尚未加载或尺寸过大");
      let scale = Math.min(1, MAX_EDGE / Math.max(originalWidth, originalHeight));
      const canvas = document.createElement("canvas");
      for (let attempt = 0; attempt < 7; attempt++) {
        canvas.width = Math.max(1, Math.round(originalWidth * scale));
        canvas.height = Math.max(1, Math.round(originalHeight * scale));
        const ctx = canvas.getContext("2d", {alpha: false});
        ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
        ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
        const quality = attempt === 0 ? .86 : .78;
        const blob = await new Promise((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(Error("图片编码失败")), "image/jpeg", quality));
        if (blob.size <= MAX_BYTES) {
          const bytes = new Uint8Array(await blob.arrayBuffer());
          let binary = "";
          for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
          const value={imageBase64: btoa(binary), mimeType: "image/jpeg", width: String(canvas.width), height: String(canvas.height),
            sourceWidth: String(originalWidth), sourceHeight: String(originalHeight), bytes: String(blob.size)};
          if(cached){cache.delete(original);cacheBytes-=cached.value.imageBase64.length;}
          if(cacheable){cache.set(original,{key,value});cacheBytes+=value.imageBase64.length;}
          while(cacheBytes>8*1024*1024 || cache.size>20){const oldest=cache.keys().next().value;cacheBytes-=cache.get(oldest).value.imageBase64.length;cache.delete(oldest);}
          return {...value};
        }
        if (attempt > 0) scale *= Math.min(.88, Math.sqrt(MAX_BYTES / blob.size) * .94);
      }
      throw Error("图片压缩后仍超过 600 KiB");
    } finally { bitmap?.close(); }
  }
  async function capture(doc, messageId, attachment) {
    const root = messageRoot(doc, messageId);
    if (!root) throw Error("图片消息已离开当前已加载会话");
    const img = images(root).find(item => (item.currentSrc || item.src) === attachment.url);
    if (!img || !img.complete) throw Error("图片尚未加载，请在网页打开图片后重试备份");
    return compress(img);
  }
  globalThis.ShardXChatImages = {MAX_EDGE, MAX_BYTES, images, messageRoot, compress, capture};
})();
