// Floating tools migrated from fangyi/web-chat-exporter/floating.js.
globalThis.ShardXChatExporter.startFloating = (request) => {
  globalThis.ShardXChatExporter.floatingController?.destroy();
  const rootId = "shardx-chat-exporter-float";
  let floatingEnabled = true;
  let floatingPosition = null;
  let positionMoved = false;
  let suppressToggleClick = false;
  let destroyed = false;
  let busy = false;
  const targetPage = () => location.hostname === "web.whatsapp.com" && Boolean(document.querySelector("#main [data-testid=msg-container]"));

  const setToast = (message, state = "") => {
    const status = document.querySelector(`#${rootId}-dialog [role="status"]`);
    if (status) { status.textContent = message; status.dataset.state = state; }
    const toast = document.getElementById(`${rootId}-toast`);
    if (!toast) return;
    toast.textContent = message;
    toast.dataset.state = state;
    toast.hidden = false;
    clearTimeout(setToast.timer);
    setToast.timer = setTimeout(() => { toast.hidden = true; }, 3200);
  };

  async function runOperation(operation) {
    if (busy || destroyed) return;
    busy = true;
    const root = document.getElementById(rootId);
    const buttons = [...document.querySelectorAll(`#${rootId} button:not([data-action="toggle"]), #${rootId}-dialog footer button[data-operation]`)];
    buttons.forEach((button) => { button.disabled = true; });
    root?.setAttribute("aria-busy", "true");
    try { await operation(); }
    catch (error) { if (!destroyed) setToast(error.message || "操作失败，请重试。", "error"); }
    finally {
      busy = false;
      buttons.forEach((button) => { button.disabled = false; });
      root?.removeAttribute("aria-busy");
    }
  }

  const createButton = (action, label, title) => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.action = action;
    button.textContent = label;
    button.title = title;
    button.setAttribute("aria-label", title);
    return button;
  };

  function setRootPosition(root, left, top) {
    const margin = 8;
    const maxLeft = Math.max(margin, window.innerWidth - root.offsetWidth - margin);
    const maxTop = Math.max(margin, window.innerHeight - root.offsetHeight - margin);
    root.style.right = "auto";
    root.style.bottom = "auto";
    root.style.left = `${Math.min(Math.max(margin, left), maxLeft)}px`;
    root.style.top = `${Math.min(Math.max(margin, top), maxTop)}px`;
  }

  function applySavedPosition(root) {
    if (root.hidden || !floatingPosition || !Number.isFinite(floatingPosition.left) || !Number.isFinite(floatingPosition.top)) return;
    requestAnimationFrame(() => {
      if (destroyed || !root.isConnected || root.hidden) return;
      const rootRect = root.getBoundingClientRect();
      const toggleRect = root.querySelector('[data-action="toggle"]').getBoundingClientRect();
      setRootPosition(
        root,
        rootRect.left + floatingPosition.left - toggleRect.left,
        rootRect.top + floatingPosition.top - toggleRect.top
      );
    });
  }

  function keepInViewport(root) {
    if (!root.style.left || !root.style.top) return;
    setRootPosition(root, Number.parseFloat(root.style.left), Number.parseFloat(root.style.top));
  }

  function installDrag(root, toggle) {
    let drag = null;
    toggle.addEventListener("pointerdown", (event) => {
      if (!event.isPrimary || event.button !== 0) return;
      const rect = root.getBoundingClientRect();
      drag = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, left: rect.left, top: rect.top, moved: false };
      root.dataset.dragging = "true";
      toggle.setPointerCapture?.(event.pointerId);
    });
    toggle.addEventListener("pointermove", (event) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const deltaX = event.clientX - drag.startX;
      const deltaY = event.clientY - drag.startY;
      if (!drag.moved && Math.hypot(deltaX, deltaY) < 4) return;
      drag.moved = true;
      event.preventDefault();
      setRootPosition(root, drag.left + deltaX, drag.top + deltaY);
    });
    const finishDrag = (event) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (drag.moved) {
        suppressToggleClick = true;
        setTimeout(() => { suppressToggleClick = false; }, 0);
        if(event.type!=="pointercancel") {
          positionMoved=true;
          const toggleRect = toggle.getBoundingClientRect();
          floatingPosition = { left: toggleRect.left, top: toggleRect.top };
          chrome.storage.local.set({ floatingPosition }).catch(() => setToast("位置保存失败，请重试拖动。", "error"));
        }
      }
      delete root.dataset.dragging;
      toggle.releasePointerCapture?.(event.pointerId);
      drag = null;
    };
    toggle.addEventListener("pointerup", finishDrag);
    toggle.addEventListener("pointercancel", finishDrag);
  }

  async function copyAll() {
    const response = await request("REQUEST_COPY_TEXT");
    if (!response.ok) {
      setToast(response.error, "error");
      return false;
    }
    try {
      await globalThis.ShardXChatExporter.copyText(response.text);
      setToast(`已复制 ${response.count} 条消息`, "success");
      return true;
    } catch {
      setToast("复制失败，请在聊天数据页重试。", "error");
      return false;
    }
  }

  function closePreview() {
    const dialog = document.getElementById(`${rootId}-dialog`);
    if (dialog?.open) dialog.close();
    dialog?.remove();
  }

  function openPreview(data, includeSessionInfo = false) {
    closePreview();
    const api = globalThis.ShardXChatExporter;
    const options = api.defaultOptions(includeSessionInfo);
    const output = api.buildExport(data, options);
    const dialog = document.createElement("dialog");
    dialog.id = `${rootId}-dialog`;
    dialog.className = "web-chat-exporter-dialog shardx-chat-export-preview";
    dialog.setAttribute("aria-labelledby", `${rootId}-dialog-title`);
    const header = document.createElement("header");
    const heading = document.createElement("div");
    const title = document.createElement("h2");
    title.id = `${rootId}-dialog-title`;
    title.textContent = includeSessionInfo ? (data.contact?.name || "当前会话") : "会话预览";
    const account = document.createElement("p");
    account.textContent = data.contact?.account || "账号未显示";
    heading.append(title);
    if (includeSessionInfo) heading.append(account);
    const count = document.createElement("strong");
    count.textContent = `${output.messageCount} 条消息`;
    header.append(heading);
    header.append(count);
    const note = document.createElement("p");
    note.className = "web-chat-exporter-dialog-note";
    note.textContent = "仅含已加载消息，默认排除撤回、翻译和附件链接。复制与导出使用本次预览内容。";
    const list = document.createElement("div");
    list.className = "web-chat-exporter-dialog-list";
    for (const message of output.messages) {
      const item = document.createElement("article");
      const meta = document.createElement("div");
      meta.className = "web-chat-exporter-dialog-meta";
      meta.textContent = `${message.direction === "incoming" ? "对方" : message.direction === "outgoing" ? "我方" : "未知方向"} · ${message.sender || "发送人未显示"} · ${message.time || "时间未显示"}`;
      const body = document.createElement("div");
      body.className = "web-chat-exporter-dialog-body";
      body.textContent = message.text;
      item.append(meta, body);
      list.append(item);
    }
    const actions = document.createElement("footer");
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "关闭";
    close.addEventListener("click", closePreview);
    const copy = document.createElement("button");
    copy.type = "button";
    copy.dataset.operation = "copy";
    copy.textContent = "复制全部";
    copy.addEventListener("click", () => runOperation(async () => {
      await api.copyText(api.toText(output));
      setToast(`已复制 ${output.messageCount} 条消息`, "success");
    }));
    const exportText = document.createElement("button");
    exportText.type = "button";
    exportText.className = "primary";
    exportText.dataset.operation = "txt";
    exportText.textContent = "一键导出文本";
    exportText.addEventListener("click", () => runOperation(() => {
      api.downloadExport(data, options, "txt");
      setToast(`已请求下载 TXT，共 ${output.messageCount} 条消息，请查看浏览器下载列表。`, "success");
    }));
    const status = document.createElement("div");
    status.className = "web-chat-exporter-dialog-status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    actions.append(close, copy, exportText);
    dialog.append(header, note, list, status, actions);
    dialog.addEventListener("click", (event) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) closePreview();
    });
    dialog.addEventListener("close", () => {
      dialog.remove();
      document.querySelector(`#${rootId} [data-action="preview"]`)?.focus();
    });
    document.body.append(dialog);
    dialog.showModal();
  }

  async function handle(action) {
    if (action === "toggle") {
      const root = document.getElementById(rootId);
      const toggle = root?.querySelector('[data-action="toggle"]');
      const anchor = toggle?.getBoundingClientRect();
      const expanded = root?.dataset.expanded !== "true";
      if (root) root.dataset.expanded = String(expanded);
      toggle?.setAttribute("aria-expanded", String(expanded));
      toggle?.setAttribute("aria-label", expanded ? "收起会话快捷工具" : "展开会话快捷工具");
      if (root) requestAnimationFrame(() => {
        if (anchor) {
          const rootRect = root.getBoundingClientRect();
          const next = toggle.getBoundingClientRect();
          setRootPosition(root, rootRect.left + anchor.left - next.left, rootRect.top + anchor.top - next.top);
        } else keepInViewport(root);
      });
      return;
    }
    if (action === "copy") {
      await copyAll();
      return;
    }
    if (action === "preview") {
      const response = await request("REQUEST_PREVIEW_DATA");
      if (response.ok) openPreview(response.data, response.includeSessionInfo);
      else setToast(response.error, "error");
      return;
    }
    const response = await request(action === "text" ? "REQUEST_EXPORT_TEXT" : "REQUEST_EXPORT");
    if (!response.ok) setToast(response.error, "error");
    else setToast(`已请求下载 ${response.format.toUpperCase()}，共 ${response.count} 条消息，请查看浏览器下载列表。`, "success");
  }

  function ensureRoot() {
    let root = document.getElementById(rootId);
    if (root) return root;
    root = document.createElement("div");
    root.id = rootId;
    root.className = "shardx-chat-export-tools";
    root.dataset.expanded = "false";
    root.setAttribute("role", "toolbar");
    root.setAttribute("aria-label", "会话导出工具");
    const toggle = createButton("toggle", "", "展开会话快捷工具；按住可拖动位置");
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("aria-hidden", "true");
    icon.setAttribute("focusable", "false");
    icon.setAttribute("fill", "none");
    icon.setAttribute("stroke", "currentColor");
    icon.setAttribute("stroke-width", "1.8");
    icon.setAttribute("stroke-linecap", "round");
    icon.setAttribute("stroke-linejoin", "round");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "M20 11V5a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v12l4-3h3M16 13v8m-3-3 3 3 3-3M8 7h8M8 10h4");
    icon.append(path);
    toggle.append(icon);
    toggle.setAttribute("aria-expanded", "false");
    root.append(
      createButton("copy", "复制", "提取并复制当前会话已加载文本"),
      createButton("preview", "预览", "提取并预览当前会话已加载消息"),
      createButton("text", "TXT", "提取并导出当前会话已加载文本 TXT"),
      createButton("export", "JSON", "提取并导出当前会话已加载消息 JSON"),
      toggle
    );
    const toast = document.createElement("div");
    toast.id = `${rootId}-toast`;
    toast.hidden = true;
    toast.setAttribute("role", "status");
    toast.setAttribute("aria-live", "polite");
    root.append(toast);
    installDrag(root, toggle);
    root.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-action]");
      if (button?.dataset.action === "toggle" && suppressToggleClick) {
        event.preventDefault();
        return;
      }
      if (button && !button.disabled) {
        if (button.dataset.action === "toggle") handle("toggle");
        else runOperation(() => handle(button.dataset.action));
      }
    });
    document.body.append(root);
    applySavedPosition(root);
    return root;
  }

  function syncVisibility() {
    if (destroyed) return;
    const root = ensureRoot();
    const visible = targetPage() && floatingEnabled;
    const becameVisible=root.hidden && visible;
    if (root.hidden !== !visible) root.hidden = !visible;
    if(becameVisible)applySavedPosition(root);
    if (!visible) closePreview();
  }

  let visibilityFrame = 0;
  const visibilityObserver = new MutationObserver((records) => {
    const owned = ".shardx-chat-export-tools, .shardx-chat-export-preview, #shardx-web-assistant, #shardx-customer-search, #shardx-quick-scroll-controls, [data-shardx-contact-meta], [data-shardx-contact-avatar-meta], .shardx-translation, .shardx-ai-result, .shardx-voice-result, .shardx-voice-actions";
    if (visibilityFrame || !records.some(record => {
      const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
      if (target?.closest(owned)) return false;
      const changed = [...record.addedNodes, ...record.removedNodes];
      return !changed.length || !changed.every(node => node.nodeType === 1 && node.matches(owned) && node.id !== rootId);
    })) return;
    visibilityFrame = requestAnimationFrame(() => {
      visibilityFrame = 0;
      syncVisibility();
    });
  });
  visibilityObserver.observe(document.body, { childList: true, subtree: true });
  window.addEventListener("hashchange", syncVisibility);
  const onResize = () => { const root=ensureRoot();if(!root.hidden)keepInViewport(root); };
  window.addEventListener("resize", onResize);
  const onStorageChanged = (changes, areaName) => {
    if (areaName !== "local") return;
    if (changes.floatingEnabled) {
      floatingEnabled = changes.floatingEnabled.newValue !== false;
      syncVisibility();
    }
    if (changes.floatingPosition) {
      floatingPosition = changes.floatingPosition.newValue || null;
      applySavedPosition(ensureRoot());
    }
  };
  chrome.storage.onChanged.addListener(onStorageChanged);
  chrome.storage.local.get({ floatingEnabled: true, floatingPosition: null }).then((settings) => {
    if (destroyed) return;
    floatingEnabled = settings.floatingEnabled !== false;
    if(!positionMoved)floatingPosition = settings.floatingPosition;
    syncVisibility();
    applySavedPosition(ensureRoot());
  }).catch(syncVisibility);
  const controller = { destroy() {
    destroyed = true;
    visibilityObserver.disconnect();
    cancelAnimationFrame(visibilityFrame);
    window.removeEventListener("hashchange", syncVisibility);
    window.removeEventListener("resize", onResize);
    chrome.storage.onChanged.removeListener(onStorageChanged);
    clearTimeout(setToast.timer);
    closePreview();
    document.getElementById(rootId)?.remove();
  } };
  globalThis.ShardXChatExporter.floatingController = controller;
  return controller;
};
