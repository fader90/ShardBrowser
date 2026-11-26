import { invoke } from "@tauri-apps/api/core";
import { t } from "../../shared/i18n";
export type LicenseStatus = {
  state: "active" | "unactivated" | "expired" | "revoked" | "invalid" | "clock_error" | "offline_expired";
  can_launch: boolean;
  device_id: string;
  server_url: string;
  expires_at: number | null;
  last_verified_at: number | null;
  last_error: string | null;
  upstream_proxy_enabled: boolean;
  upstream_proxy_count: number;
};
export const licenseStatus = () => invoke<LicenseStatus>("license_status");
export const licenseRefresh = (server?: string) =>
  invoke<LicenseStatus>("license_refresh", server === undefined ? undefined : { server });
export const licensePing = (server: string) => invoke<void>("license_ping", { server });
export const licenseActivate = (server: string, code: string, deviceName: string) =>
  invoke<LicenseStatus>("license_activate", { server, code, deviceName });

export function licenseDomainLabel(server: string): string {
  try {
    const labels = new URL(server).hostname.split(".").filter(Boolean);
    return labels.length >= 3 ? labels[0] : (labels.at(-1) || "");
  } catch {
    return "";
  }
}

export function licenseExpiryText(status: LicenseStatus | null, format: (value: number) => string): string {
  if (typeof status?.expires_at === "number") return format(status.expires_at);
  return status?.state === "active" && status.can_launch && status.last_verified_at != null
    ? t("license.permanent")
    : "—";
}

export function licenseStateText(state: LicenseStatus["state"]): string {
  switch (state) {
    case "active": return t("license.state.active");
    case "expired": return t("license.state.expired");
    case "revoked": return t("license.state.revoked");
    case "invalid": return t("license.state.invalid");
    case "clock_error": return t("license.state.clock_error");
    case "offline_expired": return t("license.state.offline_expired");
    default: return t("license.state.unactivated");
  }
}
