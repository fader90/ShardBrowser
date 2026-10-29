import { isTauri } from "@tauri-apps/api/core";
import { UserAttentionType, getCurrentWindow } from "@tauri-apps/api/window";

export const UNREAD_NEWS_COUNT_KEY = "shardx-patchlog-unread-count";

function platform(): "windows" | "macos" | null {
  const value = `${navigator.platform} ${navigator.userAgent}`.toLowerCase();
  if (value.includes("win")) return "windows";
  if (value.includes("mac")) return "macos";
  return null;
}

async function renderWindowsBadge(count: number): Promise<Uint8Array | null> {
  const canvas = document.createElement("canvas");
  canvas.width = 32;
  canvas.height = 32;
  const context = canvas.getContext("2d");
  if (!context) return null;

  const label = count > 99 ? "99+" : String(count);
  context.beginPath();
  context.arc(16, 16, 15, 0, Math.PI * 2);
  context.fillStyle = "#d92d20";
  context.fill();
  context.fillStyle = "#ffffff";
  context.font = `700 ${label.length > 2 ? 9 : label.length > 1 ? 13 : 18}px -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(label, 16, 16);

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/png"),
  );
  return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
}

export async function setLatestNewsBadge(count: number, flash = false): Promise<void> {
  if (!isTauri()) return;

  const window = getCurrentWindow();
  try {
    const target = platform();
    if (target === "macos") {
      await window.setBadgeCount(count > 0 ? count : undefined);
    } else if (target === "windows") {
      const icon = count > 0 ? await renderWindowsBadge(count) : null;
      await window.setOverlayIcon(icon ?? undefined);
    }
    if (flash && count > 0) {
      await window.requestUserAttention(UserAttentionType.Informational);
    }
  } catch (error) {
    console.warn("Could not update the latest-news app badge", error);
  }
}
