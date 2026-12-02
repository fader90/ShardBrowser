import { invoke } from "@tauri-apps/api/core";
export type PlatformAccount = { id: string; platform: string; url: string; username: string; password: string; totpSecret: string; autoLogin: boolean };
export type AccountSummary = Omit<PlatformAccount, "password" | "totpSecret"> & { hasPassword: boolean; hasTotp: boolean };
export type TotpCode = { code: string; remaining: number; period: number; generatedAt: number; valid: boolean | null };
export const accountsGet = (profileId: string) => invoke<PlatformAccount[]>("profile_accounts_get", { profileId });
export const accountsList = (profileId: string) => invoke<AccountSummary[]>("profile_accounts_list", { profileId });
export const accountsSave = (profileId: string, accounts: PlatformAccount[]) => invoke<void>("profile_accounts_save", { profileId, accounts });
export const accountsValidate = (accounts: PlatformAccount[]) => invoke<void>("profile_accounts_validate", { accounts });
export const platforms = [
  { name: "Facebook", url: "https://www.facebook.com/" }, { name: "Instagram", url: "https://www.instagram.com/" },
  { name: "Google", url: "https://accounts.google.com/" }, { name: "WhatsApp", url: "https://web.whatsapp.com/" },
  { name: "Telegram", url: "https://web.telegram.org/" }, { name: "TikTok", url: "https://www.tiktok.com/login" },
  { name: "X", url: "https://x.com/i/flow/login" }, { name: "Amazon", url: "https://www.amazon.com/" },
];
