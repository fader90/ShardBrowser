// Export filtering and TXT serialization migrated from fangyi/web-chat-exporter/popup.js.
// Extraction and the embedded panel below adapt that implementation to WhatsApp Web.
(() => {
  "use strict";
function visibleMessages(data, options) {
  const { direction, includeRevoked } = options;
  return data.messages.filter((message) => {
    const isRevoked = message.isRevoked ?? /撤回/.test(message.status || "");
    const matchesDirection = direction === "all" || message.direction === direction;
    return matchesDirection && (includeRevoked || !isRevoked);
  });
}

function buildExport(data, options) {
  const { fields } = options;
  // 白名单构建：未勾选字段不进入 JSON，而非只在预览中隐藏。
  const messages = visibleMessages(data, options).map((message) => {
    const output = { index: message.index };
    if (fields.sender) Object.assign(output, { sender: message.sender, direction: message.direction });
    if (fields.time) output.time = message.time;
    if (fields.text) {
      output.text = message.text;
      // 未识别组件的兜底文本可能包含翻译或媒体 URL，不归入正文。
      if (!message.text && message.attachments.length) {
        const names = { image: "图片", video: "视频", audio: "语音", file: "文件" };
        output.text = `[${[...new Set(message.attachments.map((attachment) => names[attachment.type] || "附件"))].join(" / ")}消息]`;
      } else if (!message.text) output.text = "[正文未在页面显示]";
    }
    if (fields.quote) output.quote = message.quote;
    if (fields.status) Object.assign(output, { operator: message.operator, status: message.status });
    if (fields.original) output.originalText = message.originalText || "";
    if (fields.translations) output.translations = message.translations;
    if (fields.context) output.contextNote = message.contextNote || "";
    if (fields.reply) output.replySuggestion = message.replySuggestion || "";
    if (fields.attachments) output.attachments = message.attachments;
    if (fields.session) output.id = message.id;
    return output;
  });
  const output = { schemaVersion: 2, scope: data.scope, messageCount: messages.length, messages };
  if (fields.session) Object.assign(output, {
    platform: data.platform, contact: data.contact, sourceUrl: data.sourceUrl,
    exportedAt: data.exportedAt, scopeNote: data.scopeNote,
    ...(data.ownerAccountId ? {ownerAccountId:data.ownerAccountId} : {})
  });
  return output;
}

function toText(data) {
  const lines = [];
  if (data.ownerAccountId) lines.push(`所属登录账号：${data.ownerAccountId}`);
  if (data.contact) lines.push(
    `WhatsApp 会话：${data.contact.name || data.contact.account}`,
    `联系人账号：${data.contact.account || "未显示"}`,
    `来源：${data.sourceUrl}`, `提取时间：${data.exportedAt}`,
    `消息数量：${data.messageCount}`, `范围：${data.scopeNote}`, ""
  );
  for (const message of data.messages) {
    const heading = [];
    if ("time" in message) heading.push(`[${message.time || "时间未显示"}]`);
    if ("sender" in message) {
      const side = { incoming: "对方", outgoing: "我方", unknown: "未知方向" }[message.direction] || "未知方向";
      heading.push(`${side} · ${message.sender || "发送人未显示"}`);
    }
    if (heading.length) lines.push(heading.join(" "));
    if (message.operator) lines.push(`操作人：${message.operator}`);
    if (message.status) lines.push(`状态：${message.status}`);
    if (message.quote) lines.push(`引用：${message.quote}`);
    if (message.text) lines.push(message.text);
    if (message.originalText) lines.push(`原文：${message.originalText}`);
    for (const translation of message.translations || []) lines.push(`${translation.label}：${translation.text}`);
    if (message.contextNote) lines.push(`语境解析：${message.contextNote}`);
    if (message.replySuggestion) lines.push(`回复建议：${message.replySuggestion}`);
    for (const attachment of message.attachments || []) {
      const type = { image: "图片", video: "视频", audio: "语音", file: "文件" }[attachment.type] || "附件";
      lines.push(`[${type}]${attachment.name ? ` ${attachment.name}` : ""} ${attachment.mediaId?`压缩备份 ${attachment.mediaId} · ${attachment.width}×${attachment.height}（JSON 可含图片数据）`:attachment.url || "图片待加载补采"}`);
    }
    if ("id" in message && message.id) lines.push(`消息编号：${message.id}`);
    lines.push("");
  }
  return lines.join("\n");
}


  const clean = (value) => String(value || "").replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ").trim();
  const nodeText = (node) => clean(node?.innerText ?? node?.textContent);
  const QUOTES = '[data-testid="quoted-message"], [data-testid="quoted-message-container"], [data-testid="quoted-msg"], .quoted-mention, .quoted-box';
  const EXTRA = '.shardx-translation, .shardx-ai-result, .shardx-voice-result, .shardx-message-action, .shardx-voice-action';
  const FIELD_LABELS = {
    text: "发送内容（正文）", sender: "发送人 / 方向", time: "消息时间", quote: "引用消息",
    status: "操作人 / 状态", session: "会话信息", original: "原文", translations: "翻译内容",
    context: "语境解析", reply: "回复建议", attachments: "附件 / 图片（JSON 含压缩图）",
  };
  const SETTINGS_KEY = "shardx.chatExport.settings.v1";
  const BACKUP_DEFAULTS = {enabled:true,autoBackup:true,intervalSeconds:5,batchSize:50,includeText:true,includeSender:true,includeTime:true,includeQuote:true,includeStatus:true,includeOriginal:true,includeTranslations:true,includeAiResults:true,includeAttachments:true};
  function identityLabel(jid) {
    if (/^\d+@c\.us$/.test(jid)) return `+${jid.split("@")[0]}（${jid}）`;
    if (/^\d+@lid$/.test(jid)) return `${jid}（隐私标识，不是手机号）`;
    return jid || "尚未识别";
  }

  function defaultOptions(includeSessionInfo = false) {
    return { direction: "all", includeRevoked: false, fields: Object.fromEntries(
      Object.keys(FIELD_LABELS).map((key) => [key, ["text", "sender", "time"].includes(key) || (key === "session" && includeSessionInfo)])
    ) };
  }

  function textWithoutControls(node) {
    if (!node) return "";
    const clone = node.cloneNode(true);
    clone.querySelectorAll(`${QUOTES}, ${EXTRA}, button, [data-testid="msg-meta"], [aria-hidden="true"]`).forEach((item) => item.remove());
    clone.querySelectorAll("br").forEach((item) => item.replaceWith("\n"));
    clone.querySelectorAll("img.emoji[alt]").forEach((item) => item.replaceWith(item.getAttribute("alt")));
    // textContent preserves line breaks in WhatsApp's pre-wrapped spans even when off screen.
    return clean(clone.textContent);
  }

  function extractWhatsApp(doc, adapter = {}) {
    if (doc.location.hostname !== "web.whatsapp.com") throw new Error("请在 WhatsApp Web 的聊天页面使用聊天数据工具。");
    const main = doc.querySelector("#main");
    if (!main) throw new Error("请先打开一个聊天，再提取当前会话。");
    const conversation = adapter.currentConversation?.();
    const title = main.querySelector('[data-testid="conversation-info-header-chat-title"], header [title], header [dir="auto"]');
    const name = clean(conversation?.name || title?.getAttribute("title") || nodeText(title));
    if (!name) throw new Error("未识别到当前联系人，请先打开一个聊天。");
    const seen = new Set();
    const nodes = [...main.querySelectorAll('[data-testid="msg-container"]')];
    const messages = [];
    for (const node of nodes) {
      if (node.closest('header, footer, [contenteditable="true"]')) continue;
      const id = node.closest('[data-testid^="conv-msg-"][data-id], .message-in[data-id], .message-out[data-id]')?.getAttribute("data-id") || node.getAttribute("data-id") || "";
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      const metadata = node.querySelector("[data-pre-plain-text]")?.getAttribute("data-pre-plain-text") || "";
      const match = metadata.match(/^\[([^\]]*)\]\s*([\s\S]*?)[:：]\s*$/);
      const directionValue = adapter.messageDirection?.(node) || (node.closest(".message-out") ? "out" : node.closest(".message-in") ? "in" :
        node.querySelector('[data-testid="tail-out"], [data-icon="msg-check"], [data-icon="msg-dblcheck"]') ? "out" :
        node.querySelector('[data-testid="tail-in"]') ? "in" : "unknown");
      const direction = { out: "outgoing", in: "incoming" }[directionValue] || "unknown";
      const bodyNodes = [...node.querySelectorAll('[data-testid="selectable-text"], .selectable-text')]
        .filter((item) => !item.closest(`${QUOTES}, ${EXTRA}`))
        .filter((item, _, all) => !all.some((parent) => parent !== item && parent.contains(item)));
      let text = bodyNodes.map(textWithoutControls).filter(Boolean).join("\n\n");
      if (!text) text = textWithoutControls(node.querySelector("[data-pre-plain-text]"));
      const quoteNode = node.querySelector(QUOTES);
      const quote = quoteNode ? textWithoutControls(quoteNode) : "";
      const revokedNode = node.querySelector('[data-testid="recalled"], [data-icon="recalled"]');
      const isRevoked = Boolean(revokedNode);
      if (isRevoked) text = "[已撤回消息]";
      const statuses = [...node.querySelectorAll('[data-testid="msg-meta"] [data-icon]')]
        .map((item) => ({ "msg-check": "已发送", "msg-dblcheck": "已送达", "wds-ic-read": "已读", "wds-ic-sent": "已发送", "wds-ic-delivered": "已送达", "msg-time": "发送中", "msg-error": "发送失败" }[item.getAttribute("data-icon")]))
        .filter(Boolean);
      const status = isRevoked ? "已撤回" : [...new Set(statuses)].join("；");
      const attachments = [];
      const mediaSeen = new Set();
      const addMedia = (type, url = "", name = "") => {
        const key = `${type}:${url}:${name}`;
        if (!mediaSeen.has(key)) { mediaSeen.add(key); attachments.push({ type, url, name }); }
      };
      const photoNodes=globalThis.ShardXChatImages?new Set(globalThis.ShardXChatImages.images(node)):null;
      for (const item of node.querySelectorAll("img, video, audio, source, a[href]")) {
        if (item.closest(`${QUOTES}, ${EXTRA}, [data-testid="avatar"], [data-testid="link-preview"], [data-testid="link-preview-thumbnail"]`)) continue;
        if (item.tagName === "IMG" && (item.classList.contains("emoji") || /emoji|avatar|sticker/i.test(item.getAttribute("data-testid") || "") || item.closest('[data-testid="sticker-thumb"], [data-testid="video-thumb"]'))) continue;
        if(item.tagName==="IMG" && photoNodes && !photoNodes.has(item))continue;
        const raw = item.getAttribute(item.tagName === "A" ? "href" : "src");
        // Ordinary hyperlinks belong to the text. Only document/download anchors are attachments.
        if (item.tagName === "A" && !item.hasAttribute("download") && !item.closest('[data-testid="document-thumb"], [data-testid="document-message"]')) continue;
        if (!raw) continue;
        let url;
        try { url = new URL(raw, doc.location.href); } catch { continue; }
        if (!["https:", "http:", "blob:"].includes(url.protocol) && !(item.tagName==="IMG" && /^data:image\/(?:jpeg|png|webp);/i.test(url.href))) continue;
        const type = item.tagName === "IMG" ? "image" : item.tagName === "A" ? "file" : item.tagName === "SOURCE" ? item.parentElement.tagName.toLowerCase() : item.tagName.toLowerCase();
        addMedia(type, item.tagName==="IMG"?(item.currentSrc || url.href):url.href, item.tagName === "A" ? nodeText(item) : item.getAttribute("alt") || "");
      }
      // WhatsApp may show a thumbnail/voice control without a downloadable URL yet.
      for (const [selector, type] of [
        ['[data-testid="image-thumb"]', "image"], ['[data-testid="video-thumb"]', "video"],
        ['[data-testid="audio"], [data-testid="ptt-play"], [data-icon="audio-play"], [data-testid="ptt-status"]', "audio"],
        ['[data-testid="document-thumb"], [data-testid="document-message"]', "file"],
        ['[data-testid="sticker-thumb"]', "image"],
      ]) {
        const media = [...node.querySelectorAll(selector)].find((item) => !item.closest(`${QUOTES}, ${EXTRA}`));
        if (media && !attachments.some((item) => item.type === type)) addMedia(type, "", type === "file" ? nodeText(media) : "");
      }
      const ai = node.querySelector(".shardx-ai-result");
      const sections = new Map([...ai?.querySelectorAll(".shardx-ai-section") || []].map((section) => [
        nodeText(section.querySelector(".shardx-ai-section-title")), nodeText(section.querySelector(".shardx-ai-section-content")),
      ]));
      const saved = adapter.readAiMessageResult?.(node, adapter.messageText?.(node) || text) || {};
      const translations = [];
      for (const item of node.querySelectorAll(".shardx-translation:not(.shardx-outgoing-original)")) {
        const value = nodeText(item.querySelector(".shardx-translation-output, :scope > span:last-child"));
        if (value && !/^(翻译中|翻译服务暂时不可用)/.test(value)) translations.push({ label: "翻译", text: value });
      }
      const translated = sections.get("精准翻译") || saved.translated || "";
      if (translated && !translations.some((item) => item.text === translated)) translations.push({ label: "AI 翻译", text: translated });
      const suggestions = [...node.querySelectorAll(".shardx-ai-suggestion")].map((item, index) => [
        `建议 ${index + 1}`, nodeText(item.querySelector(".shardx-ai-suggestion-reply")), nodeText(item.querySelector(".shardx-ai-suggestion-meaning")),
      ].filter(Boolean).join("\n")).join("\n\n");
      const originalText = nodeText(node.querySelector(".shardx-original-text")) ||
        (direction === "outgoing" ? adapter.findOutgoingOriginal?.(node, adapter.messageText?.(node) || text) : "") || sections.get("规范原文") || saved.normalized || "";
      attachments.forEach((attachment,index)=>{if(attachment.type==="image")attachment.slot=String(index);});
      messages.push({
        index: messages.length + 1, id, direction,
        sender: clean(match?.[2]) || (direction === "outgoing" ? "我" : direction === "incoming" ? name : ""),
        time: clean(match?.[1]) || nodeText(node.querySelector('[data-testid="msg-meta"]')),
        operator: "", status, isRevoked, text, quote, attachments, originalText,
        translations, translationText: translated,
        contextNote: sections.get("语境解析") || saved.context || "", replySuggestion: suggestions,
      });
    }
    if (!messages.length) throw new Error("当前聊天尚无已加载消息，请等待网页加载后重试。");
    const account = /^\+?[\d\s()-]{7,}$/.test(name) ? name.replace(/[\s()-]/g, "") : "";
    return {
      schemaVersion: 1, platform: "WhatsApp Web", contact: { name, account }, sourceUrl: doc.location.href,
      exportedAt: new Date().toISOString(), scope: "loaded-dom", messageCount: messages.length, messages,
      scopeNote: "仅包含提取时当前聊天在网页中已加载的消息，不代表完整历史记录。时间保留网页原值，未推断年份或时区。勾选附件后，JSON 导出嵌入可读取的压缩图片；TXT 仅记录附件说明。",
    };
  }

  function exportFilename(data, format) {
    const name = `${data.contact?.name || "会话"}_${data.contact?.account || ""}`
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").slice(0, 100).replace(/[. ]+$/g, "");
    return `${name || "会话"}_${data.exportedAt.replace(/[:.]/g, "-")}.${format}`;
  }

  async function copyText(value) {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard API unavailable");
      await navigator.clipboard.writeText(value);
    } catch (_) {
      let focused = document.activeElement;
      while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
      const selection = document.getSelection();
      const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index).cloneRange()) : [];
      const inputRange = focused && typeof focused.selectionStart === "number" ? [focused.selectionStart, focused.selectionEnd, focused.selectionDirection] : null;
      const textarea = document.createElement("textarea");
      textarea.value = value;
      textarea.readOnly = true;
      textarea.style.cssText = "position:fixed;left:-9999px;top:0";
      // Clipboard fallback must stay inside an open modal's focus scope.
      (document.querySelector("dialog.web-chat-exporter-dialog[open]") || document.body).append(textarea);
      try {
        textarea.select();
        if (!document.execCommand?.("copy")) throw new Error("复制失败，请检查浏览器剪贴板权限。");
      } finally {
        textarea.remove();
        if (focused?.isConnected) focused.focus?.({ preventScroll: true });
        if (inputRange) focused.setSelectionRange(...inputRange);
        if (selection && ranges.length) {
          selection.removeAllRanges();
          ranges.forEach((range) => selection.addRange(range));
        }
      }
    }
  }

  function downloadExport(snapshot, options, format) {
    if (!["txt", "json"].includes(format)) throw new Error("不支持的导出格式。");
    const data = buildExport(snapshot, options);
    if (!data.messageCount) throw new Error("当前范围内没有可导出的消息。");
    const value = format === "txt" ? `\uFEFF${toText(data)}` : JSON.stringify(data, null, 2);
    const blob = new Blob([value], { type: format === "txt" ? "text/plain;charset=utf-8" : "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = exportFilename(snapshot, format);
    document.body.append(link);
    try { link.click(); } finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000); }
    return data.messageCount;
  }

  function panelMarkup() {
    return `<div class="chat-export stack">
      <details class="settings-card accent export-section" data-export-section="chat" open>
        <summary><span class="section-title">当前聊天</span><small>提取网页已加载消息</small></summary>
        <div class="export-section-body">
          <button class="button primary" type="button" data-export-action="extract">提取当前会话 ↗</button>
          <div class="status" data-export-status role="status" aria-live="polite">打开一个聊天，然后点击提取。</div>
        </div>
      </details>
      <details class="settings-card export-section" data-export-result hidden>
        <summary><span class="section-title">提取结果</span><small data-export-result-summary>尚未提取聊天数据</small></summary>
        <div class="export-section-body">
          <div class="export-summary"><div><strong class="section-title" data-export-contact></strong><div class="hint" data-export-account></div></div><strong data-export-count></strong></div>
          <strong class="section-title">会话预览</strong>
          <div class="export-preview" data-export-preview tabindex="0" role="region" aria-label="聊天数据预览"></div>
          <p class="hint" data-export-note></p>
          <div class="export-actions">
            <button class="button secondary" type="button" data-export-action="copy">复制</button>
            <button class="button primary" type="button" data-export-action="txt">导出 TXT</button>
            <button class="button secondary" type="button" data-export-action="json">导出 JSON</button>
          </div>
          <div class="status" data-export-status role="status" aria-live="polite"></div>
        </div>
      </details>
      <div class="export-empty" data-export-empty>尚未提取聊天数据</div>
      <details class="settings-card export-section" data-export-section="export">
        <summary><span class="section-title">导出设置</span><small>消息范围与字段</small></summary>
        <div class="export-section-body">
          <label class="label">消息范围<select data-export-direction><option value="all">全部消息</option><option value="incoming">仅对方消息</option><option value="outgoing">仅我方消息</option></select></label>
          <fieldset class="export-fieldset"><legend>选择导出内容</legend><div class="export-fields">
            ${Object.entries(FIELD_LABELS).map(([key, label]) => `<label class="export-check"><input type="checkbox" data-export-field="${key}" ${["text", "sender", "time"].includes(key) ? "checked" : ""}>${label}</label>`).join("")}
            <label class="export-check"><input type="checkbox" data-export-revoked>导出已撤回消息</label>
          </div></fieldset>
          <label class="setting-row"><span>网页悬浮工具<small class="hint">可拖动位置，快捷复制和导出</small></span><input data-export-floating type="checkbox" role="switch" checked></label>
          <label class="setting-row"><span>悬浮工具包含会话信息<small class="hint">仅影响悬浮工具，默认关闭</small></span><input data-export-floating-info type="checkbox" role="switch"></label>
        </div>
      </details>
      <details class="settings-card export-section" data-export-section="remote">
        <summary><span class="section-title">远程聊天资料库</span><small>搜索已备份会话</small></summary>
        <div class="export-section-body">
          <div class="hint" data-backup-owner role="status" aria-live="polite"></div>
          <p class="hint">仅查询当前登录账号的备份。输入客户姓名、完整号码或会话 JID 搜索，留空可列出全部客户。@lid 是隐私标识，不等于手机号。</p>
          <label class="label">查找客户或消息<input type="search" maxlength="300" data-backup-query placeholder="联系人、号码、标签或聊天关键词"></label>
          <div class="export-actions"><button type="button" class="button primary" data-backup-action="list">搜索 / 刷新会话</button><button type="button" class="button secondary" data-backup-action="more-chats" hidden>更多远程会话</button></div>
          <div data-backup-results class="backup-results" role="region" aria-label="备份会话搜索结果"></div>
          <label class="label">已备份会话<select data-backup-chat><option value="">请先读取远程会话</option></select></label>
          <label class="label">会话内查找<input type="search" maxlength="300" data-backup-message-query placeholder="正文、输入原文或译文；留空显示全部"></label>
          <label class="label">收发方向<select data-backup-direction><option value="all">全部</option><option value="incoming">仅对方</option><option value="outgoing">仅我方</option></select></label>
          <div class="export-actions"><button type="button" class="button primary" data-backup-action="read">查看 / 搜索所选会话</button><button type="button" class="button secondary" data-backup-action="more" hidden>加载更多消息</button><button type="button" class="button secondary" data-backup-action="all">读取全部匹配消息</button></div>
          <p class="hint">导出步骤：搜索客户 → 查看会话（或读取全部匹配消息）→ 展开“导出设置”勾选字段 → 在“提取结果”导出 TXT / JSON。勾选“会话信息”可附带所属登录账号与客户 JID。</p>
          <div data-backup-status role="status" aria-live="polite">尚未进行聊天备份。</div>
        </div>
      </details>
      <details class="settings-card export-section" data-export-section="backup">
        <summary><span class="section-title">备份设置与采集</span><small>Docker 备份与自动采集</small></summary>
        <div class="export-section-body">
          <p class="hint">仅备份已打开会话中已加载、具有稳定消息 ID 的内容。远程读取用于查看、复制和导出，不会向 WhatsApp 重发。</p>
          ${[["enabled","允许聊天备份"],["autoBackup","自动备份已打开会话"],["includeText","包含消息正文"],["includeSender","包含发送人"],["includeTime","包含消息时间"],["includeQuote","包含引用消息"],["includeStatus","包含操作人 / 状态"],["includeOriginal","包含输入原文"],["includeTranslations","包含译文"],["includeAiResults","包含 AI 分析和回复建议"],["includeAttachments","包含附件与压缩图片（不保存原大图）"]].map(([key,label])=>`<label class="setting-row"><span>${label}</span><input type="checkbox" data-backup-field="${key}" ${key === "autoBackup" ? "disabled" : ""}></label>`).join("")}
          <p class="hint">双方图片自动下载后压缩备份，无需逐张打开；最长边 2560 像素，每张最多 600 KiB，服务器按内容去重。失败后自动退避重试，未完成任务按服务 / 账号 / 会话隔离保存，保留七天、每会话最多 100 条（512 KiB）。保持 WhatsApp 在线并停留在该会话即可补采；过期媒体或网页限制会保留待补采状态。</p>
          <p class="hint">备份选择决定后续上传到 Docker 的内容；导出选择决定下载文件的内容。登录账号、客户会话 ID、消息 ID、收发方向和撤回标识用于归属与去重，始终保存。更改选择不批量删除历史备份，未备份的字段无法在导出时补回。</p>
          <label class="label">自动备份间隔（秒，最小 5）<input type="number" min="5" max="3600" data-backup-field="intervalSeconds"></label>
          <label class="label">每批消息数（1–100）<input type="number" min="1" max="100" data-backup-field="batchSize"></label>
          <p class="hint" data-backup-managed>备份与采集由 Docker 统一管理，个人设置不改变采集范围。</p>
          <button type="button" class="button secondary" data-backup-action="save">备份当前会话</button>
        </div>
      </details>
    </div>`;
  }

  function matchingExcerpt(message,query) {
    if(!query)return "";
    const fields=[["正文",message.text],["原文",message.originalText],["译文",message.translationText],...(message.translations || []).map(item=>["译文",item.text]),["语境",message.contextNote],["回复",message.replySuggestion],["引用",message.quote]];
    const found=fields.find(([,value])=>typeof value==="string" && value.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
    if(!found)return "";
    const [label,value]=found,start=Math.max(0,value.toLocaleLowerCase().indexOf(query.toLocaleLowerCase())-35);
    return `匹配${label}：${start?"…":""}${value.slice(start,start+200)}${value.length>start+200?"…":""}`;
  }

  const PANEL_CSS = `
    .chat-export { min-width: 0; }
    .chat-export [hidden] { display: none !important; }
    .chat-export .export-section { display: block; padding: 0; overflow: hidden; }
    .chat-export .export-section > summary { display: flex; align-items: center; gap: 8px; min-height: 44px; padding: 10px 12px; list-style: none; cursor: pointer; color: #21483b; }
    .chat-export .export-section > summary::-webkit-details-marker { display: none; }
    .chat-export .export-section > summary::before { content: "›"; flex: 0 0 auto; color: #168c68; font-size: 20px; line-height: 1; transition: transform 150ms ease-out; }
    .chat-export .export-section[open] > summary::before { transform: rotate(90deg); }
    .chat-export .export-section > summary .section-title { min-width: 0; }
    .chat-export .export-section > summary small { margin-inline-start: auto; max-width: 52%; color: #526b60; font-size: 11px; font-weight: 400; line-height: 1.4; text-align: end; overflow-wrap: anywhere; }
    .chat-export .export-section-body { display: grid; gap: 10px; min-width: 0; padding: 0 12px 12px; }
    .chat-export .export-section:not([open]) > .export-section-body { display: none; }
    .chat-export .export-section > summary:focus-visible { outline: 2px solid #168c68; outline-offset: -2px; }
    .chat-export .status { overflow-wrap: anywhere; line-height: 1.5; }
    .chat-export .status[data-state="error"] { color: #b43e38; }
    .chat-export .setting-row { gap: 8px; }
    .chat-export .setting-row small { display: block; margin-top: 4px; line-height: 1.5; font-weight: 400; }
    .export-fieldset { min-width: 0; margin: 0; padding: 10px 0 0; border: 0; border-top: 1px solid #dfebe6; }
    .export-fieldset legend { padding: 0 5px 0 0; color: #53736a; font-size: 11px; font-weight: 700; }
    .export-fields, .export-actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
    .export-check { display: flex; align-items: center; gap: 6px; min-height: 32px; color: #21483b; font-size: 11px; cursor: pointer; }
    .export-check input[type="checkbox"] { flex: 0 0 16px; width: 16px; height: 16px; min-height: 16px; margin: 0; padding: 0; accent-color: #168c68; }
    .export-summary { display: flex; justify-content: space-between; align-items: center; gap: 8px; overflow-wrap: anywhere; }
    .export-summary > div { min-width: 0; }
    .export-summary > strong { flex-shrink: 0; color: #168c68; font-size: 12px; }
    .export-preview { max-height: min(340px, 40vh); min-height: 90px; overflow: auto; overscroll-behavior: contain; border-radius: 9px; padding: 2px; }
    .export-preview:focus-visible { outline: 2px solid #35b789; outline-offset: 2px; }
    .export-message { margin-bottom: 8px; padding: 9px; border: 1px solid #dfebe6; border-inline-start: 3px solid #afc6bb; border-radius: 9px; background: #fff; }
    .export-message.incoming { border-inline-start-color: #4f7ecb; background: #f5f8ff; }
    .export-message.outgoing { border-inline-start-color: #168c68; background: #f3fbf6; }
    .export-message pre { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; color: #21483b; font-size: 12px; line-height: 1.6; font-family: inherit; }
    .export-match { padding: 7px; margin-block-end: 8px; border-radius: 6px; background: #fff4d5; color: #62481b; overflow-wrap: anywhere; line-height: 1.5; }
    .export-actions .button { min-width: 0; line-height: 1.3; }
    .export-empty { padding: 18px; border: 1px dashed #cfe5dc; border-radius: 12px; text-align: center; color: #78948b; font-size: 12px; }
    .chat-export .hint { line-height: 1.6; }
    .backup-results { max-height: 280px; overflow-y: auto; display: grid; gap: 8px; }
    .backup-chat-result { min-width: 0; padding: 10px; text-align: start; border: 1px solid #cbded5; border-radius: 10px; background: #f4faf7; color: #21483b; cursor: pointer; }
    .backup-chat-result strong,.backup-chat-result small,.backup-chat-result span { display: block; overflow-wrap: anywhere; white-space: normal; line-height: 1.6; }
    .backup-chat-result small { color: #526b60; }
    .backup-chat-result span { font-weight: 400; margin-top: 5px; }
    .chat-export :is(button,input,select):focus-visible { outline: 2px solid #168c68; outline-offset: 2px; }
    .chat-export button:disabled { opacity: .5; cursor: default; }
    @media (prefers-reduced-motion: reduce) {
      .chat-export .export-section > summary::before { transition: none; }
    }
  `;

  function create({ shadow, ...adapter }) {
    const style = document.createElement("style");
    style.textContent = PANEL_CSS;
    shadow.append(style);
    let root = null;
    let snapshot = null;
    let snapshotVersion = 0;
    let conversationKey = "";
    let renderGeneration = 0;
    let sessionConfig={floatingEnabled:true,floatingIncludeSessionInfo:false,...defaultOptions()};
    let backupConfig={...BACKUP_DEFAULTS}, managed={}, settingsVersion=0;
    let personalSession={};
    const personalSessionReady=chrome.storage.local.get({"niuniu.personal.session.v1":null,[SETTINGS_KEY]:null}).then(values=>{personalSession=values["niuniu.personal.session.v1"] || values[SETTINGS_KEY]?.session || {};sessionConfig={...sessionConfig,...personalSession,fields:{...sessionConfig.fields,...personalSession.fields}};paintSettings();}).catch(()=>{});

    let backupMessage="尚未进行聊天备份。", backupBusy=false, lastAuto=0;
    let remoteSnapshot=false, backupCursor=0, loadedChat="", chatCursor="";
    let remoteOwner="";
    let chatQuery="", messageQuery="", messageDirection="all";
    const settings = () => ({session:sessionConfig,backup:backupConfig});
    function paintSettings() {
      if (!root) return;
      for (const input of root.querySelectorAll("[data-backup-field]")) {
        const key=input.dataset.backupField;

        if (input.type==="checkbox") input.checked=backupConfig[key]===true;else input.value=backupConfig[key];
        input.disabled=true;
        input.title=input.disabled?"此项由 Docker 热配置管理":"";
      }
      for (const [selector,key] of [["[data-export-floating]","floatingEnabled"],["[data-export-floating-info]","floatingIncludeSessionInfo"]]) {
        const input=root.querySelector(selector);input.checked=!!sessionConfig[key];input.disabled=false;
      }
      root.querySelector("[data-export-direction]").value=sessionConfig.direction;
      root.querySelector("[data-export-revoked]").checked=sessionConfig.includeRevoked;
      root.querySelectorAll("[data-export-field]").forEach(input=>{input.checked=sessionConfig.fields[input.dataset.exportField]===true;input.disabled=false;});
      root.querySelector("[data-export-direction]").disabled=false;
      root.querySelector("[data-export-revoked]").disabled=false;
      root.querySelector("[data-backup-status]").textContent=backupMessage;
      root.querySelector("[data-backup-owner]").textContent=`所属登录账号：${identityLabel(adapter.remoteAccount?.() || "")}；当前列表按此账号隔离。`;
      root.querySelector("[data-backup-managed]").textContent="备份、采集和上传字段统一由 Docker 管理；个人界面设置不会改变采集范围。";
    }
    function applySettings(value = {}, remoteManaged = {}) {
      settingsVersion++;
      const nextSession={floatingEnabled:true,floatingIncludeSessionInfo:false,...defaultOptions(),...value.session,...personalSession,fields:{...defaultOptions().fields,...value.session?.fields,...personalSession.fields}};
      const nextBackup={...BACKUP_DEFAULTS,...value.backup};
      const signature=JSON.stringify([nextSession,nextBackup,remoteManaged]);
      if (applySettings.signature===signature && JSON.stringify([sessionConfig,backupConfig,managed])===signature) return;
      applySettings.signature=signature;
      sessionConfig=nextSession;backupConfig=nextBackup;managed=remoteManaged;
      // Also update the legacy floating widget keys; storage events update its existing UI.
      chrome.storage.local.set({[SETTINGS_KEY]:settings(),floatingEnabled:sessionConfig.floatingEnabled,floatingIncludeSessionInfo:sessionConfig.floatingIncludeSessionInfo}).catch(()=>{
        if(applySettings.signature===signature)applySettings.signature="";
        backupStatus({error:"热配置本地缓存写入失败"});
      });
      paintSettings();if(snapshot)updatePreview();
    }
    function backupStatus(value) {
      if (!value) return;
      backupMessage=value.error ? `备份未完成：${value.error}；待上传 ${value.pending ?? "未知"} 条。` : `${value.paused?"备份暂停":"备份队列"} · 待上传 ${value.pending || 0} 条${value.uploaded?` · 本次确认 ${value.uploaded} 条`:""}`;
      const target=root?.querySelector("[data-backup-status]");if(target && target.textContent!==backupMessage)target.textContent=backupMessage;
    }
    async function checkedRemoteIdentity(owner = remoteOwner) {
      const identity=await adapter.remoteIdentity?.();
      if (!identity?.accountId) throw new Error("请先连接 Docker 并识别登录账号。");
      if(root)root.querySelector("[data-backup-owner]").textContent=`所属登录账号：${identityLabel(identity.accountId)}；当前列表按此账号隔离。`;
      if(owner && identity.accountId!==owner) {
        if(root)render(root,true);
        throw new Error("登录账号已切换，已清除旧账号查询结果，请重新搜索。");
      }
      return identity;
    }
    async function remoteCall(type,body = {}) {
      const identity=await checkedRemoteIdentity();
      const result=await adapter.remoteRequest({type,...body,accountId:identity.accountId},90000);
      await checkedRemoteIdentity(identity.accountId);
      if (!result.ok || result.enabled===false) throw new Error(result.error || "远程同步未启用。");
      return {...result,ownerAccountId:identity.accountId};
    }
    async function backupCurrent() {
      if (!backupConfig.enabled) throw new Error("聊天备份已关闭，请先启用备份。");
      if (!adapter.remoteReady?.()) throw new Error("请先连接 Docker 并完成同步。");
      const identity=await adapter.remoteIdentity();
      if (!identity.chatId) throw new Error("未识别稳定会话 ID，请打开客户会话后重试。");
      const serviceScope=adapter.imageBackupScope?.() || "";
      const retryKey="niuniu.imageBackup.retries.v1:"+JSON.stringify([serviceScope,identity.accountId,identity.chatId]);
      const values=await chrome.storage.local.get({[retryKey]:[]});
      const savedRetries=Array.isArray(values[retryKey])?values[retryKey]:[];
      const retries=new Map(savedRetries.filter(item=>item?.message?.id && Number(item.at)>Date.now()-7*86400000)
        .map(item=>[item.message.id,item]));
      let data;
      try {data=extract();}
      catch(error) {
        if(!retries.size)throw error;
        data={messages:[]};
      }
      if (adapter.currentConversation().key!=="wa:"+identity.chatId) throw new Error("会话已切换，请重试备份。");
      const messages=data.messages.filter(item=>item.id);
      if(backupConfig.includeAttachments){
        const loaded=new Set(messages.map(item=>item.id));
        for(const {message} of retries.values())if(!loaded.has(message.id))messages.push(message);
      }
      if (!messages.length) throw new Error("没有可识别原生消息 ID 的消息，未备份。");
      const capturedAt=Date.now();
      let pendingImages=0;
      // Bound batches by encoded bytes as well as count; keep the durable outbox below its limit.
      for(let offset=0;offset<messages.length;){
        const current=await adapter.remoteIdentity();
        if(current.accountId!==identity.accountId || current.chatId!==identity.chatId || (adapter.imageBackupScope?.() || "")!==serviceScope)throw new Error("账号、会话或服务已切换，未将旧会话消息写入新客户；已入队的数据保留。");
        const batch=[];let bytes=0;
        const retryChanges=[];
        while(offset<messages.length && batch.length<100 && bytes<2*1024*1024) {
          const message=JSON.parse(JSON.stringify(messages[offset++]));
          let incomplete=false;
          if(backupConfig.includeAttachments)for(const attachment of message.attachments || [])if(attachment.type==="image"){
            try {Object.assign(attachment,await captureImage(message.id,attachment));}
            catch(error) {attachment.imageStatus="pending";attachment.imageError=String(error.message || "自动下载暂未完成").slice(0,160);}
            if(attachment.imageStatus==="pending" || attachment.imageStatus==="preview"){
              incomplete=true;pendingImages++;
            }
          }
          retryChanges.push({message,incomplete});
          bytes+=JSON.stringify(message).length;batch.push(message);
        }
        const checked=await adapter.remoteIdentity();
        if(checked.accountId!==identity.accountId || checked.chatId!==identity.chatId || (adapter.imageBackupScope?.() || "")!==serviceScope)throw new Error("图片处理期间账号或会话已切换，或服务已切换，未上传到其他客户。");
        const staged=await adapter.remoteRequest({type:"shardx-backup-stage",...identity,capturedAt,messages:batch},90000);
        if (!staged.ok || staged.enabled===false) throw new Error(staged.error || "备份队列写入失败");
        if(backupConfig.includeAttachments){
          for(const {message,incomplete} of retryChanges){
            if(!incomplete){retries.delete(message.id);continue;}
            const retry=JSON.parse(JSON.stringify(message));
            for(const attachment of retry.attachments || [])delete attachment.imageBase64;
            retries.set(message.id,{at:retries.get(message.id)?.at || Date.now(),message:retry});
          }
          const retained=[];let retryBytes=0;
          for(const item of [...retries.values()].reverse()){
            const size=JSON.stringify(item).length;
            if(retained.length>=100 || retryBytes+size>256*1024)continue;
            retained.unshift(item);retryBytes+=size;
          }
          await chrome.storage.local.set({[retryKey]:retained});
        }
        backupStatus(staged);
        await checkedRemoteIdentity(identity.accountId);
        const flushed=await remoteCall("shardx-backup-flush");backupStatus(flushed);
        if(flushed.error || flushed.paused)throw new Error(flushed.error || "备份已暂停；已采集消息保留在待上传队列。");
      }
      const skipped=data.messages.filter(item=>!item.id).length;
      if (skipped) {
        backupMessage+=` · 跳过 ${skipped} 条无稳定 ID 的消息`;paintSettings();
      }
      if(pendingImages){backupMessage+=` · ${pendingImages} 张图片正在自动下载 / 等待补采，无需逐张打开`;paintSettings();}
    }
    async function captureImage(id,attachment) {
      const result=adapter.captureChatImage?await adapter.captureChatImage(id,attachment):await globalThis.ShardXChatImages.capture(document,id,attachment);
      const preview=result.captureSource!=="message-file" && Math.max(Number(result.sourceWidth),Number(result.sourceHeight))<800;
      return {...result,imageError:result.imageError || "",imageStatus:preview?"preview":"stored"};
    }
    async function imageExport(data,options) {
      const output=JSON.parse(JSON.stringify(data));let bytes=0;
      for(const message of visibleMessages(output,options))for(const attachment of options.fields.attachments?message.attachments || []:[]) {
        if(attachment.type!=="image")continue;
        let image;
        if(remoteSnapshot && attachment.mediaId) {
          const result=await remoteCall("shardx-backup-image",{chatId:loadedChat,messageId:message.id,mediaId:attachment.mediaId});
          image=result.image;
        } else if(!remoteSnapshot) {
          const captured=await captureImage(message.id,attachment);
          image={base64:captured.imageBase64,mimeType:captured.mimeType};
        } else continue;
        bytes+=image.base64.length;
        if(bytes>64*1024*1024)throw Error("图片导出超过 64 MiB，请缩小消息范围后分批导出。");
        attachment.imageData=`data:${image.mimeType};base64,${image.base64}`;
      }
      return output;
    }
    async function autoBackup() {
      if (!backupConfig.enabled || !backupConfig.autoBackup || !adapter.remoteReady?.() || backupBusy || Date.now()-lastAuto<backupConfig.intervalSeconds*1000) return;
      backupBusy=true;lastAuto=Date.now();
      try {await backupCurrent();} finally {backupBusy=false;}
    }
    async function runBackupAction(action) {
      if (backupBusy) return;
      backupBusy=true;const generation=renderGeneration;
      const status=root.querySelector("[data-backup-status]");status.textContent="正在处理…";
      root.setAttribute("aria-busy","true");
      try {
        if (action==="save") {await backupCurrent();return;}
        if (action==="list" || action==="more-chats") {
          const query=action==="list"?root.querySelector("[data-backup-query]").value.trim():chatQuery;
          const result=await remoteCall("shardx-backup-list",{after:action==="more-chats"?chatCursor:"",query});
          if (generation!==renderGeneration) return;
          chatQuery=query;remoteOwner=result.ownerAccountId;
          const select=root.querySelector("[data-backup-chat]");
          const results=root.querySelector("[data-backup-results]");
          if(action==="list") {select.replaceChildren();results.replaceChildren();root.querySelector('[data-backup-action="more"]').hidden=true;if(remoteSnapshot){snapshot=null;loadedChat="";backupCursor=0;root.querySelector("[data-export-result]").hidden=true;root.querySelector("[data-export-result]").open=false;root.querySelector("[data-export-empty]").hidden=false;}}
          for(const chat of result.chats) {
            const option=document.createElement("option");option.value=chat.chatId;option.dataset.name=chat.name;option.textContent=`${chat.name} · ${identityLabel(chat.chatId)} · ${chat.messageCount} 条`;select.append(option);
            const button=document.createElement("button");button.type="button";button.className="backup-chat-result";
            for(const [tag,value] of [["strong",chat.name],["small",`${identityLabel(chat.chatId)} · ${chat.messageCount} 条`],["span",chat.preview || "暂无正文摘要"]]) {
              const element=document.createElement(tag);element.textContent=value;button.append(element);
            }
            button.addEventListener("click",()=>{select.value=chat.chatId;root.querySelector("[data-backup-message-query]").value="";runBackupAction("read");});
            results.append(button);
          }
          chatCursor=result.cursor;root.querySelector('[data-backup-action="more-chats"]').hidden=!result.hasMore;
          backupMessage=result.chats.length?`已显示 ${select.options.length} 个会话${Number.isInteger(result.total)?` / 共 ${result.total} 个`:""}；点击结果查看，或在下方搜索会话内消息。`:"未找到匹配备份，请更换关键词或先备份会话。";
          status.textContent=backupMessage;return;
        }
        const chatId=action==="more"?loadedChat:root.querySelector("[data-backup-chat]").value;
        if (!chatId) throw new Error("请先选择已备份会话。");
        if(action==="more" && (!remoteSnapshot || snapshot?.scope!=="remote-backup" || snapshot.contact.account!==chatId))throw new Error("读取范围已改变，请重新读取远程会话首页。");
        const version=snapshotVersion;
        const selected=root.querySelector("[data-backup-chat]").selectedOptions[0];
        const name=selected?.dataset.name || selected?.textContent || chatId;
        const query=action==="more"?messageQuery:root.querySelector("[data-backup-message-query]").value.trim();
        const direction=action==="more"?messageDirection:root.querySelector("[data-backup-direction]").value;
        let result=await remoteCall("shardx-backup-read",{chatId,after:action==="more"?backupCursor:0,query,direction});
        if(generation!==renderGeneration || version!==snapshotVersion)return;
        messageQuery=query;messageDirection=direction;remoteOwner=result.ownerAccountId;
        const nextSnapshot=action!=="more"?{schemaVersion:1,platform:"WhatsApp Web",ownerAccountId:result.ownerAccountId,contact:{name,account:chatId},sourceUrl:"https://web.whatsapp.com/",exportedAt:new Date().toISOString(),scope:"remote-backup",scopeNote:"Docker 已备份消息，不代表完整历史；只查看，不会重新发送。",messages:[]}:snapshot;
        const byId=new Map(nextSnapshot.messages.map(item=>[item.id,item]));
        for(const item of result.messages)byId.set(item.id,{attachments:[],translations:[],...item});
        if(action==="all") while(result.hasMore && byId.size<50000) {
          status.textContent=`正在读取 ${identityLabel(chatId)}：已读取 ${byId.size} / ${result.total ?? "未知"} 条…`;
          const previousCursor=result.cursor;
          result=await remoteCall("shardx-backup-read",{chatId,after:previousCursor,query,direction});
          if(generation!==renderGeneration || version!==snapshotVersion)return;
          if(result.hasMore && result.cursor<=previousCursor)throw new Error("远程分页游标未推进，请重试读取。");
          for(const item of result.messages)byId.set(item.id,{attachments:[],translations:[],...item});
        }
        snapshot=nextSnapshot;
        snapshot.messages=[...byId.values()].map((item,index)=>({...item,index:index+1}));snapshot.messageCount=snapshot.messages.length;
        remoteSnapshot=true;loadedChat=chatId;backupCursor=result.cursor;
        root.querySelector('[data-backup-action="more"]').hidden=!result.hasMore;
        snapshot.scopeNote=`Docker 已备份消息${messageQuery?`；关键词：${messageQuery}`:""}；方向：${messageDirection}；已读取 ${snapshot.messageCount}${Number.isInteger(result.total)?` / 共 ${result.total}`:""} 条。${result.hasMore?"仍有未读取消息，可继续加载；单次全部读取最多 50,000 条。":"已读完本次匹配结果。"}仅当前已读取结果可导出，不代表完整 WhatsApp 历史。`;
        updatePreview();backupMessage=snapshot.scopeNote;status.textContent=backupMessage;
        root.querySelector("[data-export-result]").scrollIntoView?.({block:"nearest"});
      } catch(error) {backupStatus({error:error.message});}
      finally {backupBusy=false;root?.removeAttribute("aria-busy");}
    }
    const conversation = () => {
      const { key, name } = adapter.currentConversation();
      return `${adapter.remoteAccount?.() || ""}|${key}|${name}`;
    };
    const setStatus = (message, state = "") => {
      root?.querySelectorAll("[data-export-status]").forEach((target) => {
        target.textContent = message; target.dataset.state = state;
      });
    };
    const readOptions = () => ({
      direction: root.querySelector("[data-export-direction]").value,
      includeRevoked: root.querySelector("[data-export-revoked]").checked,
      fields: Object.fromEntries([...root.querySelectorAll("[data-export-field]")].map((input) => [input.dataset.exportField, input.checked])),
    });
    const extract = () => extractWhatsApp(document, adapter);
    function reset() {
      snapshot = null;
      conversationKey = conversation();
      if (root) render(root, true);
    }
    function updatePreview() {
      if (!snapshot) return;
      const options = readOptions();
      const data = buildExport(snapshot, options);
      const hasFields = Object.values(options.fields).some(Boolean);
      root.querySelector("[data-export-contact]").textContent = snapshot.contact.name;
      root.querySelector("[data-export-account]").textContent = `${snapshot.ownerAccountId?`所属登录账号：${identityLabel(snapshot.ownerAccountId)} · `:""}客户会话：${identityLabel(snapshot.contact.account)}`;
      root.querySelector("[data-export-count]").textContent = `${data.messageCount} / ${snapshot.messageCount} 条`;
      const list = root.querySelector("[data-export-preview]");
      list.replaceChildren();
      // Bound the rendered preview, but keep the complete snapshot for copy/download.
      const limit = 60000;
      let used = 0;
      let truncated = false;
      if (hasFields) for (const message of data.messages) {
        const value = toText({ messages: [message] });
        if (used >= limit) { truncated = true; break; }
        const article = document.createElement("article");
        const raw = snapshot.messages[message.index - 1];
        article.className = `export-message ${raw?.direction || "unknown"}`;
        const excerpt=remoteSnapshot?matchingExcerpt(raw || {},messageQuery):"";
        if(excerpt) {const match=document.createElement("div");match.className="export-match";match.textContent=excerpt;article.append(match);}
        const text = document.createElement("pre");
        text.dir = "auto";
        text.textContent = value.slice(0, limit - used);
        if (value.length > limit - used) truncated = true;
        used += value.length;
        article.append(text);
        list.append(article);
      }
      root.querySelector("[data-export-note]").textContent = !hasFields ? "请至少勾选一项导出内容。" : !data.messageCount ? "当前范围内没有消息，请调整消息范围。" : truncated ? "预览展示前 60,000 字符，复制和导出包含全部筛选内容。" : "预览与 TXT 内容一致；JSON 也只包含勾选字段。";
      if(remoteSnapshot)root.querySelector("[data-export-note]").textContent+=" "+snapshot.scopeNote+" 搜索匹配提示不进入导出；需译文等内容请在导出设置勾选。";
      root.querySelectorAll('[data-export-action]:not([data-export-action="extract"])').forEach((button) => { button.disabled = !hasFields || !data.messageCount; });
      root.querySelector("[data-export-result]").hidden = false;
      root.querySelector("[data-export-result]").open = true;
      root.querySelector("[data-export-result-summary]").textContent = data.messageCount + " 条消息 · 可复制或导出";
      root.querySelector("[data-export-empty]").hidden = true;
    }
    async function runAction(action) {
      try {
        if(remoteSnapshot)await checkedRemoteIdentity();
        if (snapshot && !remoteSnapshot && conversationKey !== conversation()) { reset(); throw new Error("聊天已切换，请重新提取当前会话。"); }
        if (action === "extract") {
          snapshotVersion++;
          snapshot = null;
          remoteSnapshot=false;loadedChat="";backupCursor=0;messageQuery="";messageDirection="all";
          root.querySelector('[data-backup-action="more"]').hidden=true;
          root.querySelector("[data-export-result]").hidden = true;
          root.querySelector("[data-export-result]").open = false;
          root.querySelector("[data-export-empty]").hidden = false;
          snapshot = extract();
          remoteSnapshot=false;
          conversationKey = conversation();
          updatePreview();
          setStatus(`已提取 ${snapshot.messageCount} 条消息，仅包含当前网页已加载部分。`);
          root.querySelector('[data-export-action="extract"]').textContent = "重新提取当前会话 ↗";
          root.querySelector("[data-export-result]").scrollIntoView?.({ block: "nearest" });
          return;
        }
        if (!snapshot) throw new Error("请先提取当前会话。");
        const options = readOptions();
        if (!Object.values(options.fields).some(Boolean)) throw new Error("请至少勾选一项导出内容。");
        const data = buildExport(snapshot, options);
        if (!data.messageCount) throw new Error("当前范围内没有消息，请调整消息范围。");
        if (action === "copy") {
          await copyText(toText(data));
          setStatus(`已复制 ${data.messageCount} 条消息。`);
        } else {
          const version=snapshotVersion, data=action==="json"?await imageExport(snapshot,options):snapshot;
          if(version!==snapshotVersion || (!remoteSnapshot && conversationKey!==conversation()))throw Error("会话已切换，请重新导出。");
          downloadExport(data, options, action);
          setStatus(`已请求下载 ${action.toUpperCase()}，共 ${data.messageCount} 条消息，请查看浏览器下载列表。`);
        }
      } catch (error) { setStatus(error.message || "操作失败，请重试。", "error"); }
    }
    async function loadSettings(generation) {
      try {
        const version=settingsVersion;
        const values = await chrome.storage.local.get({ floatingEnabled: true, floatingIncludeSessionInfo: false,[SETTINGS_KEY]:null });
        if (generation !== renderGeneration || !root) return;
        if (version===settingsVersion && !adapter.remoteReady?.()) {
          const saved=values[SETTINGS_KEY];sessionConfig={...sessionConfig,...saved?.session,floatingEnabled:values.floatingEnabled!==false,floatingIncludeSessionInfo:values.floatingIncludeSessionInfo===true};backupConfig={...BACKUP_DEFAULTS};
          chrome.storage.local.set({[SETTINGS_KEY]:settings()}).catch(()=>{});
        }
        await personalSessionReady;sessionConfig={...sessionConfig,...personalSession,fields:{...sessionConfig.fields,...personalSession.fields}};
        paintSettings();
      } catch (_) { setStatus("悬浮工具设置读取失败，请重新打开插件。", "error"); }
    }
    function render(target, force = false) {
      if (!force && root === target && target.querySelector(".chat-export") && conversationKey === conversation()) return;
      root = target;
      snapshotVersion++;
      snapshot = null;
      conversationKey = conversation();
      root.innerHTML = panelMarkup();
      remoteSnapshot=false;remoteOwner="";loadedChat="";backupCursor=0;
      chatCursor="";chatQuery="";messageQuery="";messageDirection="all";
      root.querySelectorAll("[data-backup-action]").forEach(button=>button.addEventListener("click",()=>runBackupAction(button.dataset.backupAction)));
      for(const [selector,action] of [["[data-backup-query]","list"],["[data-backup-message-query]","read"]]) root.querySelector(selector).addEventListener("keydown",event=>{if(event.key==="Enter" && !event.isComposing){event.preventDefault();runBackupAction(action);}});
      root.querySelectorAll("[data-backup-field]").forEach(input=>input.addEventListener("change",paintSettings));
      root.querySelectorAll("[data-export-action]").forEach((button) => button.addEventListener("click", () => runAction(button.dataset.exportAction)));
      root.querySelectorAll("[data-export-field], [data-export-direction], [data-export-revoked]").forEach((input) => input.addEventListener("change", async()=>{
        sessionConfig={...sessionConfig,...readOptions()};updatePreview();
        try {personalSession={...sessionConfig,fields:{...sessionConfig.fields}};await chrome.storage.local.set({[SETTINGS_KEY]:settings(),["niuniu.personal.session.v1"]:personalSession});adapter.settingsChanged?.("session");}catch(error){setStatus(error.message,"error");}
      }));
      for (const [selector, key] of [["[data-export-floating]", "floatingEnabled"], ["[data-export-floating-info]", "floatingIncludeSessionInfo"]]) {
        root.querySelector(selector).addEventListener("change", async (event) => {
          const input = event.target;
          const value = input.checked;
          input.disabled = true;
          try {
            await chrome.storage.local.set({ [key]: value });
            sessionConfig[key]=value;personalSession={...sessionConfig,fields:{...sessionConfig.fields}};await chrome.storage.local.set({[SETTINGS_KEY]:settings(),["niuniu.personal.session.v1"]:personalSession});adapter.settingsChanged?.("session");
            setStatus(key === "floatingEnabled" ? `网页悬浮工具已${value ? "开启" : "关闭"}。` : `悬浮工具${value ? "将包含" : "不附带"}会话信息。`);
          } catch (_) { input.checked = !value; setStatus("设置保存失败，请重试。", "error"); }
          finally { input.disabled = false; }
        });
      }
      paintSettings();
      loadSettings(++renderGeneration);
    }
    async function floatingRequest(type) {
      try {
        if (!["REQUEST_PREVIEW_DATA", "REQUEST_COPY_TEXT", "REQUEST_EXPORT_TEXT", "REQUEST_EXPORT"].includes(type)) throw new Error("不支持的快捷操作。");
        const data = extract();
        const { floatingIncludeSessionInfo = false } = await chrome.storage.local.get({ floatingIncludeSessionInfo: false });
        const options = defaultOptions(floatingIncludeSessionInfo);
        const output = buildExport(data, options);
        if (!output.messageCount) throw new Error("当前聊天没有可导出的消息（默认排除已撤回消息）。");
        if (type === "REQUEST_PREVIEW_DATA") return { ok: true, data, includeSessionInfo: floatingIncludeSessionInfo };
        if (type === "REQUEST_COPY_TEXT") return { ok: true, text: toText(output), count: output.messageCount };
        const format = type === "REQUEST_EXPORT_TEXT" ? "txt" : "json";
        downloadExport(data, options, format);
        return { ok: true, count: output.messageCount, format };
      } catch (error) { return { ok: false, error: error.message || "提取失败，请重新打开聊天。" }; }
    }
    return { render, reset, floatingRequest, settings, applySettings, backupStatus, autoBackup };
  }

  globalThis.ShardXChatExporter = { create, extractWhatsApp, buildExport, toText, defaultOptions, exportFilename, copyText, downloadExport };
})();
