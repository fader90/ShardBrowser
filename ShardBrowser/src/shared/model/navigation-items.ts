import type { Section } from "../types";

/** The shell and its navigation always describe the same set of pages. */
export const navigationGroups = [
  {
    labelKey: "sidebar.groupWorkspace",
    items: [
      { id: "workspace", labelKey: "workspace.title" },
      { id: "browsers", labelKey: "sidebar.navBrowsers" },
      { id: "proxies", labelKey: "sidebar.navProxies" },
    ],
  },
  {
    labelKey: "sidebar.groupLibrary",
    items: [
      { id: "fingerprints", labelKey: "sidebar.navFingerprints" },
      { id: "extensions", labelKey: "sidebar.navExtensions" },
      { id: "bookmarks", labelKey: "sidebar.navBookmarks" },
    ],
  },
  {
    labelKey: "sidebar.groupSystem",
    items: [
      { id: "patchlog", labelKey: "sidebar.navPatchLog" },
      { id: "trash", labelKey: "sidebar.navTrash" },
      { id: "settings", labelKey: "sidebar.navSettings" },
    ],
  },
] as const satisfies readonly { labelKey: string; items: readonly { id: Section; labelKey: string }[] }[];

export function navigationLocation(section: Section) {
  for (const group of navigationGroups) {
    const item = group.items.find((entry) => entry.id === section);
    if (item) return { groupKey: group.labelKey, labelKey: item.labelKey };
  }
  return { groupKey: navigationGroups[0].labelKey, labelKey: navigationGroups[0].items[0].labelKey };
}
