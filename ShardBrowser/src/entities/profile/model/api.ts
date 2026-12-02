import { invoke } from "@tauri-apps/api/core";
import type { ProfileMeta } from "./types";

export const profileList = () => invoke<ProfileMeta[]>("profile_list");
export const profileGet = (id: string) => invoke<any>("profile_get", { id });
export const profileSave = (payload: any) => invoke<ProfileMeta>("profile_save", { payload });
export const profileDelete = (id: string) => invoke("profile_delete", { id });
export const profileClone = (id: string) => invoke<ProfileMeta>("profile_clone", { id });
export const profileSetPin = (id: string, pinned: boolean) => invoke("profile_set_pin", { id, pinned });
export const profileSetFolder = (id: string, folder: string) => invoke("profile_set_folder", { id, folder });
export const profileSetTags = (id: string, tags: string[]) => invoke("profile_set_tags", { id, tags });
export const profileBindProxy = (profileId: string, proxyId: string | null) => invoke("profile_bind_proxy", { profileId, proxyId });
export const profileImport = (payloads: any[]) => invoke<number>("profile_import", { payloads });
export const profileCreateFromTemplate = (templateId: string) => invoke<ProfileMeta>("profile_create_from_template", { templateId });
export const processList = () => invoke<{ profile_id: string; pid: number; uptime_ms: number; upstream_proxy: boolean; unread_count?: number }[]>("process_list");
export const processKill = (profileId: string) => invoke<boolean>("process_kill", { profileId });
export const launch = (profileId: string) => invoke<number>("launch", { profileId });
export const singleWindowLaunch = (profileId: string, activate?: boolean) => invoke<number>("launch_single_window", { profileId, ...(activate === undefined ? {} : { activate }) });
export const workspaceInfo = () => invoke<{ single_window?: { available?: boolean }; resources?: { logicalCores: number; memoryGiB: number | null } }>("workspace_info");

/** A group of profiles that mirror each other's input. Returns the group name. */
export const syncLaunch = (profileIds: string[], group?: string) =>
  invoke<string>("sync_launch", { profileIds, group });

export type SyncMember = { profile: string; excluded: boolean; driving: boolean };
export type SyncStatus = { group: string; members: SyncMember[]; paused: boolean };
export type SyncLayout = "row" | "grid" | "cascade";

export const syncStatus = (group: string) => invoke<SyncStatus>("sync_status", { group });
export const syncSetPaused = (group: string, paused: boolean) =>
  invoke<void>("sync_set_paused", { group, paused });
export const syncArrange = (group: string, layout: SyncLayout) =>
  invoke<void>("sync_arrange", { group, layout });
export const syncStop = (group: string) => invoke<void>("sync_stop", { group });
export const syncSetExcluded = (group: string, profile: string, excluded: boolean) =>
  invoke<void>("sync_set_excluded", { group, profile, excluded });
export const syncClosePanel = () => invoke<void>("sync_close_panel");

export type HelperField = { kind: string; select: boolean; x: number; y: number };
export type HelperReport = { fields: HelperField[] } | null;

export const helperProfiles = () => invoke<string[]>("helper_profiles");
export const helperFields = (profile: string) => invoke<HelperReport>("helper_fields", { profile });
/** Returns how many windows were told to fill — the whole group, when in one. */
export const helperFill = (profile: string) => invoke<number>("helper_fill", { profile });
export const helperShow = (profile: string) => invoke<void>("helper_show", { profile });
export const helperClose = () => invoke<void>("helper_close");
/** The operator closed the panel — a refusal about this page only. */
export const helperDismiss = (profile: string) => invoke<void>("helper_dismiss", { profile });
export const folderDelete = (folder: string, deleteProfiles: boolean) => invoke<number>("folder_delete", { folder, deleteProfiles });
export const cookiesExportToFile = (profileId: string, path: string) => invoke<number>("cookies_export_to_file", { profileId, path });
export const cookiesImport = (profileId: string, cookies: any[]) => invoke<number>("cookies_import", { profileId, cookies });
export const enrichPicksForPreset = (presetId: string) => invoke<{ hardware_concurrency?: number; device_memory?: number; platform_version?: string }>("enrich_picks_for_preset", { presetId });
export const hostPlatform = () => invoke<string>("host_platform");
export const workspaceExport = (path: string, profileIds: string[]) => invoke<number>("workspace_export", { path, profileIds });
export const workspaceBackup = (path: string) => invoke<number>("workspace_backup", { path });
type WorkspaceImportReport = { files: number; bytes: number; portable_cookie_profiles: number; integrity_verified: boolean; backup_path: string | null };
export const workspaceImport = (path: string, overwrite: boolean, expectedSha256: string) => invoke<WorkspaceImportReport>("workspace_import", { path, overwrite, expectedSha256 });
export const workspaceRestore = (path: string, expectedSha256: string) => invoke<WorkspaceImportReport>("workspace_restore", { path, expectedSha256 });
export type WorkspacePreview = {
  version: number;
  files: number;
  bytes: number;
  config_files: number;
  profiles: number;
  user_data_files: number;
  extensions_files: number;
  trash_files: number;
  portable_cookie_files: number;
  integrity_verified: boolean;
  scope: "profiles" | "workspace";
  profile_entries: { id: string; name: string; conflict: boolean }[];
  archive_sha256: string;
};
export const workspacePreview = (path: string) => invoke<WorkspacePreview>("workspace_preview", { path });
