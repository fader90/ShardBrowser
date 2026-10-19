import { useRef, useState } from "react";
import { Button, Checkbox, Modal, Select, Textarea } from "@proxyshard/shardx-ui-kit";
import Badge from "../../../shared/ui/Badge";
import { RefreshIcon } from "../../../shared/icons";
import { CountryFlag } from "../../../shared/ui/CountryFlag";
import { toast } from "../../../shared/model/toast";
import { useT } from "../../../shared/i18n";
import type { ProxyEntry, BulkRowState } from "../../../entities/proxy";
import { networkCheck, proxyBulkParse, proxyBulkSave, proxyFullTest } from "../../../entities/proxy";

export function ProxyBulkImporter({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [text, setText] = useState("");
  const [kind, setKind] = useState<ProxyEntry["kind"]>("socks5");
  const [rows, setRows] = useState<BulkRowState[]>([]);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(new Set<string>());

  const parse = async (verify = false) => {
    if (!text.trim()) { toast.err(t("proxyBulkImporter.nothingToParse")); return; }
    setBusy(true);
    try {
      const parsed = await proxyBulkParse(text, kind);
      if (parsed.length === 0) { toast.err(t("proxyBulkImporter.noValidLines")); return; }
      const next: BulkRowState[] = parsed.map((entry) => ({ entry, selected: true, status: "idle" }));
      setRows(next);
      if (verify) await testAll(next);
    } catch (e) { toast.err(String(e)); }
    finally { setBusy(false); }
  };

  const testOne = async ({ entry }: BulkRowState, full = false) => {
    if (inFlight.current.has(entry.id)) return;
    inFlight.current.add(entry.id);
    setRows((rs) => rs.map((r) => r.entry.id === entry.id ? { ...r, status: "testing", error: undefined } : r));
    try {
      if (full) {
        const snap = await proxyFullTest(entry);
        setRows((rs) => rs.map((r) => r.entry.id === entry.id ? {
          ...r,
          status: snap.tcp_ms != null ? "ok" : "fail",
          ip: snap.ip,
          latency_ms: undefined,
          tcp_ms: snap.tcp_ms,
          udp_ms: snap.udp_ms,
          country: snap.country_code || r.country,
          error: snap.geo_error || undefined,
          entry: { ...r.entry, country: snap.country_code || r.entry.country },
        } : r));
        return;
      }
      const result = await networkCheck(entry);
      setRows((rs) => rs.map((r) =>
        r.entry.id === entry.id
          ? {
            ...r,
            status: "ok",
            ip: result.ip,
            latency_ms: result.latency_ms,
            tcp_ms: undefined,
            udp_ms: undefined,
            country: result.country_code || r.country,
            entry: { ...r.entry, country: result.country_code || r.entry.country },
          }
          : r,
      ));
    } catch (e) {
      setRows((rs) => rs.map((r) => r.entry.id === entry.id ? { ...r, status: "fail", ip: undefined, latency_ms: undefined, error: String(e) } : r));
    } finally {
      inFlight.current.delete(entry.id);
    }
  };

  const testAll = async (source = rows, full = false) => {
    setBusy(true);
    const CONCURRENCY = 5;
    const queue = source;
    let cursor = 0;
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
        while (cursor < queue.length) {
          const row = queue[cursor++];
          if (!row) break;
          await testOne(row, full);
        }
      }),
    );
    setBusy(false);
  };

  const saveSelected = async () => {
    const entries = rows.filter((r) => r.selected).map((r) => r.entry);
    if (entries.length === 0) { toast.err(t("proxyBulkImporter.nothingSelected")); return; }
    try {
      const n = await proxyBulkSave(entries);
      toast.ok(n === 1 ? t("proxyBulkImporter.importedOne", { n }) : t("proxyBulkImporter.importedMany", { n }));
      onClose();
    } catch (e) { toast.err(String(e)); }
  };

  const allSel = rows.length > 0 && rows.every((r) => r.selected);
  const selCount = rows.filter((r) => r.selected).length;
  const testing = busy || rows.some((row) => row.status === "testing");

  return (
    <Modal
      open
      onClose={onClose}
      title={t("proxyBulkImporter.title")}
      maxWidthClassName="max-w-[750px]"
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="neutral" mode="stroke" size="small" onClick={onClose}>{t("proxyBulkImporter.cancel")}</Button>
          {rows.length === 0 ? (
            <>
              <Button variant="neutral" mode="stroke" size="small" disabled={busy || !text.trim()} isLoading={busy}
                aria-label={busy ? t("proxyNetworkCheck.checking") : t("proxyNetworkCheck.verify")}
                leftIcon={<RefreshIcon className="size-4" />} onClick={() => void parse(true)}>
                {t("proxyNetworkCheck.verify")}
              </Button>
              <Button variant="primary" mode="filled" size="small" disabled={busy} onClick={() => void parse()}>{t("proxyBulkImporter.parse")}</Button>
            </>
          ) : (
            <Button variant="primary" mode="filled" size="small" disabled={testing} onClick={saveSelected}>
              {t("proxyBulkImporter.importCount", { n: selCount })}
            </Button>
          )}
        </div>
      }
    >
      <div className="flex min-h-0 flex-col gap-3">
        {rows.length === 0 ? (
          <>
            <Select
              label={t("proxyBulkImporter.defaultTypeLabel")}
              size="small"
              value={kind}
              disabled={busy}
              onChange={(v) => setKind(v as ProxyEntry["kind"])}
              options={[
                { value: "socks5", label: "SOCKS5" },
                { value: "http", label: "HTTP" },
                { value: "https", label: "HTTPS" },
              ]}
            />
            <Textarea
              label={t("proxyBulkImporter.pasteLabel")}
              rows={12}
              className="mono"
              value={text}
              disabled={busy}
              onChange={(e) => setText(e.target.value)}
              placeholder={t("proxyBulkImporter.pastePlaceholder")}
            />
            <p className="m-0 text-paragraph-xs text-text-soft-400">
              {t("proxyBulkImporter.duplicatesNote")}
            </p>
          </>
        ) : (
          <>
            <div className="flex items-center gap-3 pb-1.5">
              <Checkbox
                checked={allSel}
                label={t("proxyBulkImporter.selectedCount", { n: selCount, total: rows.length })}
                onChange={(e) =>
                  setRows((rs) => rs.map((r) => ({ ...r, selected: e.target.checked })))
                }
              />
              <div className="ml-auto flex gap-1.5">
                <Button variant="neutral" mode="stroke" size="2xsmall" disabled={testing} onClick={() => setRows([])}>{t("proxyBulkImporter.back")}</Button>
                <Button
                  variant="neutral"
                  mode="stroke"
                  size="2xsmall"
                  leftIcon={<RefreshIcon className="size-3.5" />}
                  onClick={() => void testAll()}
                  disabled={testing}
                  isLoading={busy}
                  aria-label={busy ? t("proxyBulkImporter.testingAll") : t("proxyBulkImporter.testAll")}
                >
                  {busy ? t("proxyBulkImporter.testingAll") : t("proxyBulkImporter.testAll")}
                </Button>
                <Button variant="neutral" mode="stroke" size="2xsmall" disabled={testing}
                  title={t("proxyRowActions.testTitle")} onClick={() => void testAll(rows, true)}>
                  {t("proxyBulkImporter.fullTestAll")}
                </Button>
                <Button
                  variant="neutral"
                  mode="stroke"
                  size="2xsmall"
                  onClick={() =>
                    setRows((rs) =>
                      rs.map((r) => ({ ...r, selected: r.status === "ok" }))
                    )
                  }
                  title={t("proxyBulkImporter.keepWorkingHint")}
                >
                  {t("proxyBulkImporter.keepWorkingOnly")}
                </Button>
              </div>
            </div>
            <div className="max-h-[380px] overflow-y-auto py-2  overflow-x-hidden rounded-lg bg-bg-white-0 ring-1 ring-inset ring-stroke-soft-200">
              {rows.map((r) => (
                <div
                  key={r.entry.id}
                  className={`grid grid-cols-[20px_62px_minmax(0,1fr)_auto] items-center gap-2 border-b border-stroke-soft-200 px-2.5 py-2 text-paragraph-xs last:border-b-0${r.status === "ok" ? " bg-success-alpha-16/20" : r.status === "fail" ? " bg-error-alpha-16/20 opacity-85" : ""}`}
                >
                  <Checkbox
                    checked={r.selected}
                    onChange={() =>
                      setRows((rs) => rs.map((x) => x.entry.id === r.entry.id ? { ...x, selected: !x.selected } : x))
                    }
                  />
                  <Badge
                    size="small"
                    variant="filled"
                    color={r.entry.kind === "socks5" ? "primary" : r.entry.kind === "http" ? "gray" : "success"}
                  >
                    {r.entry.kind.toUpperCase()}
                  </Badge>
                  <span className="mono min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-paragraph-xs text-text-strong-950" title={`${r.entry.host}:${r.entry.port}${r.entry.username ? " @" + r.entry.username : ""}`}>
                    {r.entry.host}:{r.entry.port}
                    {r.entry.username && <span className="text-text-soft-400"> · {r.entry.username}</span>}
                  </span>
                  <div className="col-start-3 row-start-2 flex min-w-0 flex-wrap items-center gap-1.5" aria-live="polite">
                    {r.status === "idle" && <span className="text-text-soft-400">{t("proxyBulkImporter.notTested")}</span>}
                    {r.status === "testing" && <span className="text-text-soft-400">{t("proxyBulkImporter.testingRow")}</span>}
                    {r.status === "ok" && (
                      <>
                        <Badge color="success" variant="filled" size="small">{t("proxyBulkImporter.active")}</Badge>
                        {r.ip && (
                          <span className="mono break-all text-text-sub-600" title={r.ip}>
                            {r.ip}
                          </span>
                        )}
                        {r.latency_ms != null && (
                          <span className="text-text-sub-600">{t("proxyBulkImporter.latency", { ms: r.latency_ms })}</span>
                        )}
                        {r.tcp_ms != null && <span className="text-text-sub-600">{t("proxyTestResult.tcpOkTitle", { ms: r.tcp_ms })}</span>}
                        {r.udp_ms != null && <Badge color="primary" variant="filled" size="small" title={t("proxyTestResult.udpOkTitle", { ms: r.udp_ms })}>UDP</Badge>}
                        {r.country && (
                          <>
                            <CountryFlag cc={r.country} />
                            <span className="text-text-sub-600">{r.country}</span>
                          </>
                        )}
                      </>
                    )}
                    {r.status === "fail" && (
                      <span className="break-all text-error-base">{t("proxyNetworkCheck.failed", { error: r.error || t("proxyBulkImporter.failed") })}</span>
                    )}
                  </div>
                  <div className="col-start-4 row-start-1 flex gap-1">
                  <Button
                    variant="neutral"
                    mode="stroke"
                    size="2xsmall"
                    onClick={() => void testOne(r)}
                    disabled={busy || r.status === "testing"}
                    isLoading={r.status === "testing"}
                    aria-label={r.status === "testing" ? t("proxyNetworkCheck.checking") : t("proxyNetworkCheck.verify")}
                    title={t("proxyBulkImporter.testRow")}
                    leftIcon={<RefreshIcon className="size-3.5" />}
                  >{t("proxyNetworkCheck.verify")}</Button>
                  <Button variant="neutral" mode="stroke" size="2xsmall" onlyIcon
                    disabled={busy || r.status === "testing"} onClick={() => void testOne(r, true)}
                    title={t("proxyRowActions.testTitle")} aria-label={t("proxyRowActions.testTitle")}
                    leftIcon={<RefreshIcon className="size-3.5" />} />
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
