import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

export const UNREAD_NEWS_COUNT_KEY = "shardx-patchlog-unread-count";

function platform(): "windows" | "macos" | null {
  const value = `${navigator.platform} ${navigator.userAgent}`.toLowerCase();
  if (/\b(?:windows|win32|win64)\b/.test(value)) return "windows";
  if (value.includes("mac")) return "macos";
  return null;
}

export async function clearLatestNewsBadge(): Promise<void> {
  localStorage.removeItem(UNREAD_NEWS_COUNT_KEY);
  if (!isTauri()) return;

  const window = getCurrentWindow();
  try {
    const target = platform();
    if (target === "macos") {
      await window.setBadgeCount(undefined);
    } else if (target === "windows") {
      await window.setOverlayIcon(undefined);
    }
  } catch (error) {
    console.warn("Could not update the latest-news app badge", error);
  }
}
