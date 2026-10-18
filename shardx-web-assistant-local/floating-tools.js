(function () {
  "use strict";
  const SIZE = 46, GAP = 18, TOP = 76, RIGHT = 18;
  const slots = { translation: 0, export: 1, customer: 2, voice: 3 };
  const defaultPosition = kind => ({ left: Math.max(8, innerWidth - RIGHT - SIZE), top: Math.max(8, Math.min(TOP + (slots[kind] || 0) * (SIZE + GAP), innerHeight - SIZE - 8)) });

  function installDrag({ element, handle = element, key, storage = globalThis.chrome?.storage?.local, onMove = () => {}, onError = () => {} }) {
    let drag = null, moved = false, suppressClick = false, destroyed = false, positioned = false;
    let clickTimer;
    function place(left, top) {
      const rect = element.getBoundingClientRect();
      const x = Math.max(8, Math.min(left, Math.max(8, innerWidth - rect.width - 8)));
      const y = Math.max(8, Math.min(top, Math.max(8, innerHeight - rect.height - 8)));
      element.style.inset = "auto";
      element.style.left = `${x}px`;
      element.style.top = `${y}px`;
      positioned = true;
      onMove();
    }
    const save = () => {
      const rect = element.getBoundingClientRect();
      Promise.resolve(storage?.set({ [key]: { left: rect.left, top: rect.top } })).catch(onError);
    };
    const down = event => {
      if (!event.isPrimary || event.button !== 0 || (event.target !== handle && event.target.closest("button,input,textarea,select,a"))) return;
      const rect = element.getBoundingClientRect();
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, moved: false };
      handle.setPointerCapture?.(event.pointerId);
    };
    const move = event => {
      if (!drag || event.pointerId !== drag.id) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      element.dataset.dragging = "true";
      event.preventDefault();
      place(drag.left + dx, drag.top + dy);
    };
    const finish = event => {
      if (!drag || event.pointerId !== drag.id) return;
      if (drag.moved) {
        moved = true;
        suppressClick = true;
        clearTimeout(clickTimer);
        clickTimer = setTimeout(() => { suppressClick = false; }, 0);
        if (event.type !== "pointercancel") save();
      }
      drag = null;
      delete element.dataset.dragging;
      handle.releasePointerCapture?.(event.pointerId);
    };
    const lost = () => { drag = null; delete element.dataset.dragging; };
    const keepInViewport = () => {
      if (positioned && !element.hidden && !element.classList.contains("hidden")) {
        const rect = element.getBoundingClientRect();
        place(rect.left, rect.top);
      }
    };
    const keyboard = event => {
      if (event.target !== handle || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      const rect = element.getBoundingClientRect(), step = event.shiftKey ? 32 : 8;
      moved = true;
      place(rect.left + (event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0), rect.top + (event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0));
      save();
    };
    handle.addEventListener("pointerdown", down);
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", finish);
    handle.addEventListener("pointercancel", finish);
    handle.addEventListener("lostpointercapture", lost);
    handle.addEventListener("keydown", keyboard);
    window.addEventListener("resize", keepInViewport);
    const ready = Promise.resolve(storage?.get({ [key]: null })).then(values => {
      if (destroyed || moved || drag) return;
      const point = values?.[key];
      if (Number.isFinite(point?.left) && Number.isFinite(point?.top)) place(point.left, point.top);
    }).catch(onError);
    return { ready, place, keepInViewport, get suppressClick() { return suppressClick; }, destroy() {
      destroyed = true;
      clearTimeout(clickTimer);
      for (const [name, fn] of [["pointerdown", down], ["pointermove", move], ["pointerup", finish], ["pointercancel", finish], ["lostpointercapture", lost], ["keydown", keyboard]]) handle.removeEventListener(name, fn);
      window.removeEventListener("resize", keepInViewport);
    } };
  }
  globalThis.ShardXFloatingTools = { SIZE, GAP, TOP, RIGHT, defaultPosition, installDrag };
})();
