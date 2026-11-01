import { useEffect } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { profileList } from "../../entities/profile";
import { useNav } from "../../shared/model/navigation";
import { setLatestNewsBadge, UNREAD_NEWS_COUNT_KEY } from "../../shared/lib/latestNewsBadge";

const SEEN_KEY = "shardx-patchlog-seen-version";

/** Opens the patch log on the first run after an update. Renders nothing. */
export function WhatsNewGate() {
  const setSection = useNav((s) => s.setSection);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let version: string;
      try {
        version = await getVersion();
      } catch {
        // Plain-browser dev: no Tauri IPC, and nothing to announce.
        return;
      }
      if (cancelled) return;
      const seen = localStorage.getItem(SEEN_KEY);
      let shouldAnnounce = Boolean(seen && seen !== version);
      // Older app builds shipped this gate without mounting it. Existing
      // workspaces therefore have no seen-version marker and need one catch-up.
      if (!seen) {
        let hasProfiles: boolean;
        try {
          hasProfiles = (await profileList()).length > 0;
        } catch {
          return;
        }
        if (cancelled) return;
        shouldAnnounce = hasProfiles;
        if (!shouldAnnounce) {
          localStorage.setItem(SEEN_KEY, version);
          const unreadCount = Number(localStorage.getItem(UNREAD_NEWS_COUNT_KEY)) || 0;
          await setLatestNewsBadge(unreadCount);
          return;
        }
      }
      if (shouldAnnounce) {
        localStorage.setItem(UNREAD_NEWS_COUNT_KEY, "1");
        localStorage.setItem(SEEN_KEY, version);
        setSection("patchlog");
        await setLatestNewsBadge(1, true);
      } else {
        if (!seen) localStorage.setItem(SEEN_KEY, version);
        const unreadCount = Number(localStorage.getItem(UNREAD_NEWS_COUNT_KEY)) || 0;
        await setLatestNewsBadge(unreadCount);
      }
    })();
    return () => { cancelled = true; };
  }, [setSection]);

  return null;
}
