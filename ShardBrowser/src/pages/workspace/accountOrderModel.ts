export const ACCOUNT_ORDER_KEY = "niuniu.workspace.account-order.v1";
type Account = { id: string; created_at?: string | null; pinned: boolean };

export function parseAccountOrder(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === "string" && id.length > 0))] : [];
}

/** Existing positions survive reloads; newly discovered profiles always append. */
export function reconcileAccountOrder(profiles: Account[], saved: string[]): string[] {
  const live = new Set(profiles.map(profile => profile.id));
  const result = parseAccountOrder(saved).filter(id => live.has(id));
  const seen = new Set(result);
  const created = (profile: Account) => {
    const value = profile.created_at || "";
    return value.startsWith("@") ? Number(value.slice(1)) || 0 : Date.parse(value) || 0;
  };
  const added = profiles.filter(profile => !seen.has(profile.id))
    .sort((a, b) => created(a) - created(b) || a.id.localeCompare(b.id));
  return [...result, ...added.map(profile => profile.id)];
}

/** A filtered drop replaces only visible slots, never discarding hidden accounts. */
export function mergeAccountOrder(all: string[], visible: string[]): string[] {
  const next = parseAccountOrder(visible), included = new Set(next);
  let cursor = 0;
  return all.map(id => included.has(id) ? next[cursor++] : id);
}

export function orderedAccounts<T extends Account>(profiles: T[], saved: string[]): T[] {
  const order = new Map(reconcileAccountOrder(profiles, saved).map((id, index) => [id, index]));
  return [...profiles].sort((a, b) => Number(b.pinned) - Number(a.pinned) || order.get(a.id)! - order.get(b.id)!);
}
