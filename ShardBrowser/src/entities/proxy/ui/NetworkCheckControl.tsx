import { useEffect, useRef, useState } from "react";
import { Button } from "@proxyshard/shardx-ui-kit";
import { RefreshIcon } from "../../../shared/icons";
import { useT } from "../../../shared/i18n";
import { networkCheck } from "../model/api";
import type { NetworkCheckResult, ProxyEntry } from "../model/types";

export function NetworkCheckControl({ entry, disabled = false }: {
  entry: ProxyEntry | null;
  disabled?: boolean;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<NetworkCheckResult | null>(null);
  const [error, setError] = useState("");
  const requestId = useRef(0);

  useEffect(() => {
    requestId.current += 1;
    setBusy(false);
    setResult(null);
    setError("");
    return () => { requestId.current += 1; };
  }, [entry?.id, entry?.kind, entry?.host, entry?.port, entry?.username, entry?.password, disabled]);

  const verify = async () => {
    if (disabled || busy) return;
    const currentRequest = ++requestId.current;
    setBusy(true);
    setError("");
    setResult(null);
    try {
      const value = await networkCheck(entry);
      if (requestId.current === currentRequest) setResult(value);
    } catch (e) {
      if (requestId.current === currentRequest) setError(String(e));
    } finally {
      if (requestId.current === currentRequest) setBusy(false);
    }
  };

  return (
    <div className="flex w-full min-w-0 flex-wrap items-center gap-2" aria-live="polite" aria-atomic="true">
      <Button
        type="button"
        variant="neutral"
        mode="stroke"
        size="2xsmall"
        leftIcon={<RefreshIcon className="size-3.5" />}
        disabled={disabled || busy}
        isLoading={busy}
        aria-label={busy ? t("proxyNetworkCheck.checking") : t("proxyNetworkCheck.verify")}
        aria-busy={busy}
        title={t("proxyNetworkCheck.hint")}
        onClick={() => void verify()}
      >
        {busy ? t("proxyNetworkCheck.checking") : t("proxyNetworkCheck.verify")}
      </Button>
      {result && (
        <span className="mono min-w-0 break-all text-paragraph-xs text-success-base" title={t("proxyNetworkCheck.hint")}>
          {t("proxyNetworkCheck.result", { ip: result.ip, ms: result.latency_ms })}
        </span>
      )}
      {error && (
        <span className="min-w-0 break-all text-paragraph-xs text-error-base" title={error}>
          {t("proxyNetworkCheck.failed", { error })}
        </span>
      )}
    </div>
  );
}
