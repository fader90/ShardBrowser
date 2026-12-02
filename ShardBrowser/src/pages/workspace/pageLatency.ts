export type PageLatency = {
  url: string;
  status: "ok" | "timeout" | "unavailable" | "paused" | "stale";
  ms?: number;
  httpStatus?: number;
  measuredAt?: number;
};

/** Fast requests stay green; 500–2500 ms progresses from amber to red. */
export function pageLatencyHue(sample: PageLatency | null): number | null {
  if (sample?.status === "timeout") return 0;
  const ms = sample?.ms;
  if (sample?.status !== "ok" || typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null;
  if (ms < 500) return 142;
  return Math.max(0, 48 * (1 - (ms - 500) / 2000));
}
