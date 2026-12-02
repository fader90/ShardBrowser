// Run in the bound page, so DNS, TLS and proxy routing belong to its profile.
// No host-side request, debugger clock or IPC round trip is used as latency.
(async () => {
  const url = location.href;
  const timeOrigin = performance.timeOrigin;
  if (!["http:", "https:"].includes(location.protocol)) return { url, status: "unavailable" };
  if (document.visibilityState !== "visible") return { url, status: "paused" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  const start = performance.now();
  try {
    const response = await fetch(new URL("/", url).href, {
      method: "HEAD", cache: "no-store", redirect: "error", credentials: "omit", signal: controller.signal,
    });
    const ms = Math.max(1, Math.round(performance.now() - start));
    if (location.href !== url || performance.timeOrigin !== timeOrigin) return { url, status: "stale" };
    return { url, status: "ok", ms, httpStatus: response.status, measuredAt: Date.now() };
  } catch {
    return { url, status: controller.signal.aborted ? "timeout" : "unavailable" };
  } finally {
    clearTimeout(timer);
  }
})()
