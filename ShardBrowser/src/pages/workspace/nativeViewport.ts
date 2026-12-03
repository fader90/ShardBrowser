type NativeViewportTimer = ReturnType<typeof setTimeout>;

/** Coalesce native geometry without treating an unacknowledged frame as applied. */
export function createNativeViewportQueue<T>({ send, onError, onRecovered,
  setTimer = (callback, delay) => setTimeout(callback, delay),
  clearTimer = timer => clearTimeout(timer),
}: {
  send: (frame: T) => Promise<unknown>;
  onError: (error: unknown) => void;
  onRecovered: () => void;
  setTimer?: (callback: () => void, delay: number) => NativeViewportTimer;
  clearTimer?: (timer: NativeViewportTimer) => void;
}) {
  let pending: { frame: T; key: string } | null = null;
  let inFlight: { frame: T; key: string } | null = null;
  let applied = "";
  let retries = 0;
  let timer: NativeViewportTimer | undefined;
  let disposed = false;
  const cancelRetry = () => { if (timer !== undefined) clearTimer(timer); timer = undefined; };
  const flush = async () => {
    if (disposed || inFlight || !pending) return;
    const next = pending;
    pending = null;
    inFlight = next;
    try {
      await send(next.frame);
      if (disposed) return;
      applied = next.key;
      retries = 0;
      onRecovered();
    } catch (error) {
      if (disposed) return;
      onError(error);
      // A newer show/hide frame supersedes a failed one; never resurrect it.
      if (!pending) pending = next;
      if (pending.key === next.key) {
        if (retries < 4) {
          const delay = 150 * (2 ** retries++);
          timer = setTimer(() => { timer = undefined; void flush(); }, delay);
        } else {
          pending = null;
          // A later resize/focus event may retry this exact frame explicitly.
          applied = "";
        }
      }
    } finally {
      inFlight = null;
      if (!disposed && pending && timer === undefined) void flush();
    }
  };
  return {
    submit(frame: T) {
      if (disposed) return;
      const key = JSON.stringify(frame);
      if (key === pending?.key || (!pending && key === inFlight?.key)
        || (!pending && !inFlight && key === applied)) return;
      cancelRetry();
      retries = 0;
      pending = { frame, key };
      void flush();
    },
    dispose() { disposed = true; pending = null; cancelRetry(); },
  };
}
