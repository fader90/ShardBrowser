import { useProfile, useRunningCount } from "../../entities/profile";
import { useT } from "../../shared/i18n";

export function BrowsersMetrics() {
  const t = useT();
  const profileCount = useProfile((s) => s.profiles.length);
  const proxyCount = useProfile((s) => s.proxies.length);
  const fingerprintCount = useProfile((s) => s.fingerprints.length);
  const runningCount = useRunningCount();

  return (
    <dl className="profile-metrics">
      <div><dt>{t("browsersMetrics.profiles")}</dt><dd>{profileCount}</dd></div>
      <div><dt>{t("browsersMetrics.running")}</dt><dd className={runningCount ? "is-running" : ""}>{runningCount > 0 && <span aria-hidden="true" />}{runningCount}</dd></div>
      <div><dt>{t("browsersMetrics.proxies")}</dt><dd>{proxyCount}</dd></div>
      <div><dt>{t("browsersMetrics.fingerprints")}</dt><dd>{fingerprintCount}</dd></div>
    </dl>
  );
}
