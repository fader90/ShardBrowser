// Move existing WebContents; preserve opener, page state and navigation history.
// Each profile has its own extension worker and its own primary window.
let running = false;
let pending = false;
let primaryId;

// Called only by the native host through this profile's private worker target.
// The host first brings its bound target to front. Resolve Chrome's numeric tab
// ID here, rather than confusing it with the unrelated CDP target ID.
globalThis.workspaceTools = async function (action, value) {
  if (action === "network") {
    const errors = [];
    for (const url of ["https://ipapi.co/json/", "https://ipwho.is/"]) {
      try {
        const response = await fetch(url, { credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(4500) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (data.error || data.success === false || typeof data.ip !== "string" || !/^[\da-f:.]+$/i.test(data.ip)) throw new Error("Provider returned no valid IP");
        return { ip: data.ip, country: data.country_name ?? data.country, region: data.region, city: data.city,
          timezone: typeof data.timezone === "string" ? data.timezone : data.timezone?.id,
          organization: data.org ?? data.connection?.isp ?? "", source: new URL(url).hostname, measuredAt: Date.now() };
      } catch (error) { errors.push(`${new URL(url).hostname}: ${error.message}`); }
    }
    throw new Error(errors.join("; "));
  }
  const windows = await chrome.windows.getAll({ windowTypes: ["normal"] });
  const primary = windows.find(window => window.id === primaryId) ?? windows.sort((a, b) => a.id - b.id)[0];
  if (action === "newTab" || action === "newBackgroundTab") {
    if (!primary) throw new Error("Browser window closed");
    return await chrome.tabs.create({ windowId: primary.id, url: value, active: action === "newTab" });
  }
  const [tab] = primary ? await chrome.tabs.query({ windowId: primary.id, active: true }) : [];
  if (!tab) throw new Error("Browser tab closed");
  if (action === "bookmark") {
    const matches = await chrome.bookmarks.search({ url: tab.url });
    if (matches.length) await chrome.bookmarks.remove(matches[0].id);
    else {
      const [root] = await chrome.bookmarks.getTree();
      const folder = root.children.find(node => node.folderType === "bookmarks-bar") ?? root.children[0];
      await chrome.bookmarks.create({ parentId: folder.id, title: tab.title || tab.url, url: tab.url });
    }
  } else if (action !== "state") {
    throw new Error("Unknown browser tool");
  }
  const [extensions, bookmarks, zoom] = await Promise.all([
    chrome.management.getAll(),
    chrome.bookmarks.search({ url: tab.url }),
    chrome.tabs.getZoom(tab.id),
  ]);
  return {
    extensions: extensions.filter(extension => extension.id !== chrome.runtime.id && extension.type === "extension")
      .map(({ id, name, enabled, optionsUrl, mayDisable }) => ({ id, name, enabled, optionsUrl, mayDisable })),
    bookmarked: bookmarks.length > 0, zoom,
  };
};

async function consolidate() {
  let windows = await chrome.windows.getAll({ populate: true });
  let primary = windows.find(window => window.id === primaryId && window.type === "normal");
  primary ??= windows.filter(window => window.type === "normal")
    .sort((a, b) => a.id - b.id)[0];
  if (!primary) {
    const first = windows.flatMap(window => window.tabs ?? [])[0];
    if (!first) return;
    primary = await chrome.windows.create({ tabId: first.id, type: "normal", focused: false });
    windows = await chrome.windows.getAll({ populate: true });
  }
  primaryId = primary.id;
  for (const window of windows) {
    if (window.id === primaryId) continue;
    for (const tab of window.tabs ?? []) {
      try {
        await chrome.tabs.move(tab.id, { windowId: primaryId, index: -1 });
        if (tab.active) await chrome.tabs.update(tab.id, { active: true });
      } catch (error) {
        // A page may close itself while its window is being consolidated.
        const live = await chrome.tabs.get(tab.id).catch(() => null);
        if (live && live.windowId !== primaryId) console.error("Native workspace tab transfer failed", error);
      }
    }
  }
}

async function schedule() {
  pending = true;
  if (running) return;
  running = true;
  try {
    while (pending) {
      pending = false;
      // Window/tab creation events arrive before native window initialization
      // finishes. Let that transaction settle before closing an emptied window.
      await new Promise(resolve => setTimeout(resolve, 100));
      await consolidate();
    }
  } catch (error) {
    console.error("Native workspace window consolidation failed", error);
  } finally {
    running = false;
  }
}

chrome.windows.onCreated.addListener(schedule);
chrome.windows.onRemoved.addListener(schedule);
chrome.tabs.onCreated.addListener(schedule);
chrome.tabs.onAttached.addListener(schedule);
chrome.runtime.onStartup.addListener(schedule);
chrome.runtime.onInstalled.addListener(schedule);
void schedule();
