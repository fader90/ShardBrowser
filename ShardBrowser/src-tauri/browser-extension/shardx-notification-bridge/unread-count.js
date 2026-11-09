"use strict";

function parseUnreadLabel(label) {
  const text = String(label || "");
  const match = text.match(/\d[\d,.]*/);
  if (!match) return 1;
  const suffix = text.slice(match.index + match[0].length).trim().match(/^[km]/i)?.[0]?.toLowerCase();
  if (suffix) {
    const value = Number(match[0].replace(",", "."));
    return Number.isFinite(value) ? Math.ceil(value * (suffix === "k" ? 1000 : 1000000)) : 1;
  }
  const value = Number(match[0].replace(/\D/g, ""));
  return Number.isFinite(value) ? value : 1;
}

function countUnreadMarkers(markers) {
  const countsByRow = new Map();
  for (const marker of markers) {
    if (!marker.visible) continue;
    const row = marker.row || marker;
    const count = parseUnreadLabel(marker.label);
    countsByRow.set(row, Math.max(countsByRow.get(row) || 0, count));
  }
  return Math.min(9999, [...countsByRow.values()].reduce((sum, count) => sum + count, 0));
}

function titleUnreadCount(title) {
  const match = String(title || "").match(/^\s*\((\d[\d,.]*)\)\s*WhatsApp\b/i);
  return match ? Math.min(9999, Number(match[1].replace(/\D/g, "")) || 0) : 0;
}

globalThis.ShardXUnreadCount = Object.freeze({ parseUnreadLabel, countUnreadMarkers, titleUnreadCount });
