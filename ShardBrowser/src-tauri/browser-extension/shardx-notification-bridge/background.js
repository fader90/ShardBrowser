"use strict";
importScripts("settings.js");

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "shardx-whatsapp-unread") return false;
  if (!sender.url?.startsWith("https://web.whatsapp.com/")) {
    sendResponse({ ok: false });
    return false;
  }

  const settings = globalThis.SHARDX_NOTIFICATION_SETTINGS;
  const unread = Number(message.unread);
  if (!settings?.enabled || !Number.isInteger(unread) || unread < 0 || unread > 9999) {
    sendResponse({ ok: false });
    return false;
  }

  fetch(`http://127.0.0.1:${settings.port}/notification/unread`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      profile_id: settings.profileId,
      token: settings.token,
      unread,
    }),
  }).then(response => sendResponse({ ok: response.ok }))
    .catch(() => sendResponse({ ok: false }));
  return true;
});
