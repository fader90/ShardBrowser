/** Bounded work: fast independent launches without flooding the engine or disk. */
export function launchConcurrency(cores: number, memoryGiB: number | null): number {
  if (!Number.isFinite(cores) || cores <= 4 || memoryGiB === null || memoryGiB <= 8) return 1;
  return memoryGiB >= 16 && cores >= 8 ? 2 : 1;
}

export async function runProfileBatch<T>(items: T[], concurrency: number, work: (item: T) => Promise<void>) {
  const failures: { item: T; error: unknown }[] = [];
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, async () => {
    while (cursor < items.length) {
      const item = items[cursor++];
      try { await work(item); }
      catch (error) { failures.push({ item, error }); }
    }
  }));
  return failures;
}
