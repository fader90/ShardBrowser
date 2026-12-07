(function () {
  "use strict";

  if (globalThis.ShardXComposerSendGuard) return;
  let handler = null;
  globalThis.ShardXInputMethodGuard?.watchRoot(document);

  function retainUnverifiedDraft(event) {
    const composer = [...document.querySelectorAll(
      '#main [data-testid="conversation-compose-box-input"], #main footer [contenteditable="true"][role="textbox"], #main footer textarea'
    )].pop();
    if (!composer) return;
    const text = String(composer.value ?? composer.innerText ?? composer.textContent ?? "");
    if (!text.trim()) return;
    const target = event.target?.nodeType === 3 ? event.target.parentElement : event.target;
    const button = target?.closest?.("button, [role='button'], [data-testid='send'], [data-icon='send']");
    const footer = composer.closest("footer") || composer.closest("#main");
    const sendButton = button && footer?.contains(button) && !button.disabled
      && button.getAttribute("aria-disabled") !== "true"
      && (button.matches('[data-testid="send"], [data-testid="compose-btn-send"], [data-icon="send"]')
        || button.querySelector('[data-icon="send"], [data-icon="send-filled"], [data-icon="wds-ic-send-filled"]')
        || [...button.querySelectorAll("svg title")].some(title => /^(?:ic-send-filled|wds-ic-send-filled|send)$/.test(title.textContent.trim()))
        || /^(?:Send(?: message)?|发送(?:消息)?|傳送(?:訊息)?|Enviar(?: mensaje| mensagem)?|Envoyer|Senden|Invia|送信|보내기|Отправить|إرسال)$/i.test(button.getAttribute("aria-label") || ""));
    const keyboard = event.type === "keydown" || event.type === "keypress" || event.type === "keyup";
    if (keyboard) {
      if (event.shiftKey) return;
      if (!(event.key === "Enter" && (target === composer || composer.contains(target) || sendButton)
        || event.key === " " && sendButton)) return;
      if (event.isComposing || event.keyCode === 229 || globalThis.ShardXInputMethodGuard?.isComposing(event)) {
        event.stopImmediatePropagation();
        return;
      }
    } else if (!sendButton || event.button > 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!keyboard && event.type !== "click") return;
    let status = composer.parentElement?.querySelector(".shardx-composer-status");
    if (!status && composer.parentElement) {
      status = document.createElement("div");
      status.className = "shardx-composer-status";
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      composer.parentElement.append(status);
    }
    if (status) status.textContent = "翻译发送保护正在初始化，请稍后重试；原文未发送。";
  }

  function capture(event) {
    try {
      if (!handler || handler(event) !== true && !event.defaultPrevented) retainUnverifiedDraft(event);
    } catch (_) {
      // A broken/invalidated content script must not open an unverified send path.
      retainUnverifiedDraft(event);
    }
  }

  // Register before WhatsApp's own window/root handlers, not at document_idle.
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "keydown", "keypress", "keyup"]) {
    window.addEventListener(type, capture, { capture: true, passive: false });
  }
  globalThis.ShardXComposerSendGuard = Object.freeze({
    version: "1.8.13",
    connect(next) {
      if (typeof next !== "function") throw new TypeError("A composer send handler is required");
      handler = next;
    },
  });
})();
