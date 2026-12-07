/** Count running accounts only; stale notifications must not survive a stop. */
export function totalUnread(
  profiles: readonly { id: string }[],
  running: Record<string, number>,
  counts: Record<string, number>,
): number {
  return profiles.reduce((sum, profile) => {
    const count = counts[profile.id];
    return running[profile.id] && Number.isInteger(count) && count > 0
      ? sum + Math.min(count, 9999) : sum;
  }, 0);
}
