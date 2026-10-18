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
};
export const licenseStatus = () => invoke<LicenseStatus>("license_status");
export const licenseRefresh = () => invoke<LicenseStatus>("license_refresh");
export const licensePing = (server: string) => invoke<void>("license_ping", { server });
export const licenseActivate = (server: string, code: string, deviceName: string) =>
  invoke<LicenseStatus>("license_activate", { server, code, deviceName });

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
