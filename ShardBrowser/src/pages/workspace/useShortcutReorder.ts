import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type KeyboardEvent } from "react";

/** Pointer movement only previews order. One successful drop writes storage once. */
export function useShortcutReorder(ids: string[], commit: (ids: string[]) => void, disabled: boolean, {
  containerSelector = ".ws-site-scroll", itemAttribute = "data-shortcut-id",
  canMove = (_from: string, _to: string) => true,
}: { containerSelector?: string; itemAttribute?: string; canMove?: (from: string, to: string) => boolean } = {}) {
  const [preview, setPreview] = useState<string[] | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const session = useRef<{ id: string; pointer: number; x: number; y: number; active: boolean; order: string[]; target: HTMLElement; timer: ReturnType<typeof setTimeout>; frame: number } | null>(null);
  const suppressClick = useRef(0);
  const commitRef = useRef(commit); commitRef.current = commit;
  const canMoveRef = useRef(canMove); canMoveRef.current = canMove;
  const finish = useRef<(save: boolean) => void>(() => {});
  const startFrame = useRef<() => void>(() => {});
  useEffect(() => {
    const end = (save: boolean) => {
      const current = session.current;
      if (!current) return;
      session.current = null;
      clearTimeout(current.timer); cancelAnimationFrame(current.frame);
      if (current.target.hasPointerCapture?.(current.pointer)) current.target.releasePointerCapture(current.pointer);
      if (current.active) {
        suppressClick.current = performance.now() + 500;
        if (save) commitRef.current(current.order);
      }
      setPreview(null); setDragging(null);
    };
    finish.current = end;
    const moveOver = () => {
      const current = session.current;
      if (!current?.active) return;
      const nav = current.target.closest<HTMLElement>(containerSelector);
      if (!nav) return;
      const bounds = nav.getBoundingClientRect();
      if (current.x < bounds.left - 24 || current.x > bounds.right + 24) return;
      const edge = 28;
      if (current.y < bounds.top + edge) nav.scrollTop -= 7;
      else if (current.y > bounds.bottom - edge) nav.scrollTop += 7;
      const buttons = [...nav.querySelectorAll<HTMLElement>(`[${itemAttribute}]`)];
      const over = buttons.find(button => {
        const box = button.getBoundingClientRect();
        return current.y >= Math.max(box.top, bounds.top) && current.y <= Math.min(box.bottom, bounds.bottom);
      });
      const target = over?.getAttribute(itemAttribute);
      if (!target || target === current.id || !canMoveRef.current(current.id, target)) return;
      const from = current.order.indexOf(current.id), to = current.order.indexOf(target);
      if (from < 0 || to < 0) return;
      // Require crossing the target's midpoint to avoid stationary layout oscillation.
      const box = over!.getBoundingClientRect(), middle = box.top + box.height / 2;
      if (from < to ? current.y < middle : current.y > middle) return;
      const next = [...current.order]; next.splice(from, 1); next.splice(to, 0, current.id);
      current.order = next; setPreview(next);
    };
    const move = (event: PointerEvent) => {
      const current = session.current;
      if (!current || current.pointer !== event.pointerId) return;
      if (!current.active && Math.hypot(event.clientX - current.x, event.clientY - current.y) > 8) { suppressClick.current = performance.now() + 500; end(false); return; }
      if (!current.active) return;
      event.preventDefault(); current.x = event.clientX; current.y = event.clientY; moveOver();
    };
    const up = (event: PointerEvent) => { if (event.pointerId === session.current?.pointer) end(true); };
    const cancel = (event: PointerEvent) => { if (event.pointerId === session.current?.pointer) end(false); };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && session.current) { event.preventDefault(); event.stopImmediatePropagation(); end(false); }
    };
    const blur = () => end(false);
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", up); window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", escape, true); window.addEventListener("blur", blur);
    // Edge scrolling only runs while a long press is active.
    const frame = () => { if (session.current?.active) { moveOver(); session.current.frame = requestAnimationFrame(frame); } };
    startFrame.current = frame;
    return () => {
      end(false); window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel); window.removeEventListener("keydown", escape, true); window.removeEventListener("blur", blur);
    };
  }, [containerSelector, itemAttribute]);
  const idKey = ids.join("\n");
  useEffect(() => { finish.current(false); }, [disabled, idKey]);
  const pointerDown = (event: ReactPointerEvent<HTMLElement>, id: string) => {
    if (disabled || event.button !== 0 || !event.isPrimary) return;
    finish.current(false); suppressClick.current = 0;
    const target = event.currentTarget;
    const current = { id, pointer: event.pointerId, x: event.clientX, y: event.clientY, active: false, order: [...ids], target, timer: 0 as unknown as ReturnType<typeof setTimeout>, frame: 0 };
    current.timer = setTimeout(() => {
      if (session.current !== current || !target.isConnected) return;
      current.active = true; target.setPointerCapture?.(current.pointer);
      setDragging(id); setPreview(current.order);
      startFrame.current();
    }, 350);
    session.current = current;
  };
  const keyDown = (event: KeyboardEvent<HTMLElement>, id: string) => {
    if (disabled || !event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault(); finish.current(false);
    const from = ids.indexOf(id), to = from + (event.key === "ArrowUp" ? -1 : 1);
    if (from < 0 || to < 0 || to >= ids.length || !canMoveRef.current(id, ids[to])) return;
    const next = [...ids]; next.splice(from, 1); next.splice(to, 0, id); commitRef.current(next);
  };
  return { preview, dragging, pointerDown, keyDown, shouldOpen: () => !session.current?.active && performance.now() >= suppressClick.current };
}
