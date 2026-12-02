import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { toast } from "../model/toast";
import { t } from "../i18n";

// Recoverable launch fallbacks use a concise, localized information toast.
export function useLauncherWarning() {
  useEffect(() => {
    let disposed = false;
    let un: (() => void) | undefined;
    listen<string>("launcher-warning", (e) => {
      if (e.payload === "launcherWarning.cachedNetworkConfig") {
        toast.info(t("launcherWarning.cachedNetworkConfig"));
        return;
      }
      if (e.payload === "launcherWarning.udpProbeUnavailable") {
        toast.info(t("launcherWarning.udpProbeUnavailable"));
      } else if (e.payload === "launcherWarning.proxyAutoTimezoneFallback") {
        toast.info(t("launcherWarning.proxyAutoTimezoneFallback"));
      } else if (e.payload === "launcherWarning.proxyLocationFallback") {
        toast.info(t("launcherWarning.proxyLocationFallback"));
      } else toast.err(e.payload);
    }).then((fn) => {
      if (disposed) fn();
      else un = fn;
    });
    return () => {
      disposed = true;
      un?.();
    };
  }, []);
}
