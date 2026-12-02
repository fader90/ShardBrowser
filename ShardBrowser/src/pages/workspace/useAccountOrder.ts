import { useEffect, useMemo, useState } from "react";
import type { ProfileMeta } from "../../entities/profile";
import { ACCOUNT_ORDER_KEY, mergeAccountOrder, orderedAccounts, parseAccountOrder, reconcileAccountOrder } from "./accountOrderModel";

function load() {
  try { return parseAccountOrder(JSON.parse(localStorage.getItem(ACCOUNT_ORDER_KEY) || "null")); }
  catch { return []; }
}

export function useAccountOrder(profiles: ProfileMeta[], loaded: boolean) {
  const [saved, setSaved] = useState(load);
  const ids = useMemo(() => reconcileAccountOrder(profiles, saved), [profiles, saved]);
  const signature = JSON.stringify(ids);
  useEffect(() => {
    // An initially empty/loading store must not erase the persisted account order.
    if (!loaded) return;
    try { localStorage.setItem(ACCOUNT_ORDER_KEY, signature); } catch { /* In-memory sorting remains available. */ }
    if (JSON.stringify(saved) !== signature) setSaved(ids);
  }, [loaded, signature, saved, ids]);
  return {
    profiles: useMemo(() => orderedAccounts(profiles, ids), [profiles, ids]),
    reorder: (visible: string[]) => setSaved(mergeAccountOrder(ids, visible)),
  };
}
