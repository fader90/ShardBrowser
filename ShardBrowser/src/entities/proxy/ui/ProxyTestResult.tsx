import Badge from "../../../shared/ui/Badge";
import { useT } from "../../../shared/i18n";
import type { ProxyEntry, ProxyTestSnapshot } from "../model/types";

export function ProxyTestResult({ snap, kind, busy }: {
  snap?: ProxyTestSnapshot;
  kind: ProxyEntry["kind"];
  busy: boolean;
}) {
  const t = useT();
  if (busy) return <span className="text-paragraph-xs text-text-soft-400">{t("proxyTestResult.testing")}</span>;
  if (!snap) return <span className="text-paragraph-xs text-text-soft-400">{t("proxyTestResult.notTested")}</span>;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Badge
        color={snap.tcp_ms != null ? "success" : "error"}
        variant='filled'
        size="small"
        dot
        title={snap.tcp_ms != null ? t("proxyTestResult.tcpOkTitle", { ms: snap.tcp_ms }) : t("proxyTestResult.tcpFailedTitle")}
      >
        {snap.tcp_ms != null ? t("proxyTestResult.active") : t("proxyTestResult.failed")}
      </Badge>
      {/* UDP is a local capability result. Keep it informational so testing a
          proxy never unexpectedly opens an external browser window. */}
      {snap.udp_ms != null && kind === "socks5" && (
        <span title={t("proxyTestResult.udpOkTitle", { ms: snap.udp_ms })}>
          <Badge color="primary" variant='filled' size="small">UDP</Badge>
        </span>
      )}
      {snap.udp_ms == null && (
        <span className="status-pill-no-udp relative flex items-center" title={t("proxyTestResult.noUdpTitle")}>
          <Badge color="error" variant='filled' size="small">UDP</Badge>
        </span>
      )}
      {snap.tcp_ms != null && snap.ip && (
        <span
          className="mono max-w-[15ch] overflow-hidden text-ellipsis whitespace-nowrap rounded-4 bg-primary-alpha-10 px-1.5 py-px text-[11.5px] text-primary-base"
          title={snap.isp}
        >
          {snap.ip}
        </span>
      )}
    </div>
  );
}
