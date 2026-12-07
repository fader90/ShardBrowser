(function () {
  "use strict";
  if (globalThis.ShardXInputMethodGuard) return;

  const composing = new WeakSet();
  const watched = new WeakSet();
  const scopes = new WeakMap();
  const pending = new Map();
  let timer = 0;

  function editor(node) {
    return node?.closest?.('input, textarea, [contenteditable="true"], [contenteditable=""]') || null;
  }

  function activeEditor(container) {
    let active = container.getRootNode()?.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    // Keep pointer-down -> pointer-up -> click intact when focus moves from an
    // editor to Save or a select. Replacing that control on blur loses the click.
    return active && container.contains(active)
      ? active.closest?.('input, textarea, select, button, [role="button"], [contenteditable="true"], [contenteditable=""]')
      : null;
  }

  function busy(container) {
    if (activeEditor(container)) return true;
    return [...container.querySelectorAll('input, textarea, [contenteditable="true"], [contenteditable=""]')]
      .some(node => composing.has(node));
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = 0;
      for (const [container, request] of pending) {
        if (!container.isConnected || scopes.get(container) !== request.scope) {
          pending.delete(container);
        } else if (!busy(container)) {
          pending.delete(container);
          request.refresh();
        }
      }
    }, 0);
  }

  function watchRoot(root) {
    if (!root || watched.has(root)) return;
    watched.add(root);
    root.addEventListener("compositionstart", event => {
      const target = editor(event.composedPath?.()[0] || event.target);
      if (target) composing.add(target);
    }, true);
    root.addEventListener("compositionend", event => {
      const target = editor(event.composedPath?.()[0] || event.target);
      if (target) composing.delete(target);
      // Let the final native input event finish before any deferred DOM replacement.
      schedule();
    }, true);
    root.addEventListener("focusout", event => {
      const target = editor(event.composedPath?.()[0] || event.target);
      if (target) composing.delete(target);
      schedule();
    }, true);
  }

  function isComposing(event) {
    const target = editor(event?.composedPath?.()[0] || event?.target);
    return !!(event?.isComposing || event?.keyCode === 229 || target && composing.has(target));
  }

  function deferRefresh(container, scope, refresh) {
    if (!container) return false;
    watchRoot(container.getRootNode());
    const previous = scopes.get(container);
    scopes.set(container, scope);
    // Identity changes must never retain an editor bound to the previous account.
    if (previous !== undefined && previous !== scope) {
      pending.delete(container);
      return false;
    }
    if (!busy(container)) {
      pending.delete(container);
      return false;
    }
    pending.set(container, { scope, refresh });
    return true;
  }

  globalThis.ShardXInputMethodGuard = Object.freeze({ watchRoot, isComposing, deferRefresh });
})();
