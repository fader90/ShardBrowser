import { useEffect } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { clearLatestNewsBadge } from "../../shared/lib/latestNewsBadge";

const SEEN_KEY = "shardx-patchlog-seen-version";

/** Migrate old release-note reminders without interrupting the workspace. */
export function WhatsNewGate() {
  useEffect(() => {
    let cancelled = false;
    void clearLatestNewsBadge();
    (async () => {
      let version: string;
      try {
        version = await getVersion();
      } catch {
        return;
      }
      if (cancelled) return;
      localStorage.setItem(SEEN_KEY, version);
    })();
    return () => { cancelled = true; };
  }, []);

  return null;
}
