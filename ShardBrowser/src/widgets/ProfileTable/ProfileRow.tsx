import { memo, useEffect, useRef, useState } from "react";
import { Checkbox, DialogModal, Input, cn } from "@proxyshard/shardx-ui-kit";
import Badge from "../../shared/ui/Badge";
import { EditIcon, PinIconApp } from "../../shared/icons";
import type { ContextItem } from "../../shared/types";
import { CountryFlag } from "../../shared/ui/CountryFlag";
import { fmtTs, fmtUptime } from "../../shared/lib/utils";
import { useT } from "../../shared/i18n";
import { useProfile, type ProfileMeta } from "../../entities/profile";
import type { ProxyEntry } from "../../entities/proxy";
import { ProfileInlineEditor, ProfileRowActions } from "../../features/manage-profiles";

function RuntimeCell({ total, since }: { total: number; since?: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!since) return;
    const timer = setInterval(() => { if (document.visibilityState === "visible") tick(value => value + 1); }, 1000);
    return () => clearInterval(timer);
  }, [since]);
  const runtime = total + (since ? Math.max(0, Date.now() - since) : 0);
  return <span className={cn("text-paragraph-xs", since ? "text-text-strong-950" : "text-text-soft-400")}>{runtime > 0 ? fmtUptime(runtime) : "—"}</span>;
}

export const ProfileRow = memo(function ProfileRow({ profile, proxy, onMenu }: {
  profile: ProfileMeta;
  proxy: ProxyEntry | null;
  onMenu: (e: React.MouseEvent, items: ContextItem[]) => void;
}) {
  const t = useT();
  const p = profile;
  const isRunning = useProfile((s) => !!s.running[p.id]);
  const usesUpstream = useProfile((s) => !!s.upstreamRoutes[p.id]);
  const runningSince = useProfile((s) => s.running[p.id]);
  const isSel = useProfile((s) => s.selected.has(p.id));
  const isExpanded = useProfile((s) => s.expanded === p.id);

  const startDefault = useProfile((s) => s.startDefault);
  const togglePin = useProfile((s) => s.togglePin);
  const cloneProfile = useProfile((s) => s.cloneProfile);
  const remove = useProfile((s) => s.remove);
  const expand = useProfile((s) => s.expand);
  const toggleSelect = useProfile((s) => s.toggleSelect);
  const selectRangeTo = useProfile((s) => s.selectRangeTo);
  const setQuickEdit = useProfile((s) => s.setQuickEdit);
  const setFolderModal = useProfile((s) => s.setFolderModal);
  const setProfileFolder = useProfile((s) => s.setProfileFolder);
  const exportCookies = useProfile((s) => s.exportCookies);
  const importCookies = useProfile((s) => s.importCookies);
  const setProfileTags = useProfile((s) => s.setProfileTags);
  const [tagsOpen, setTagsOpen] = useState(false);
  const [tagsText, setTagsText] = useState((p.tags ?? []).join(", "));

  // Shift-presses are handled in mousedown only: a click on the checkbox's
  // <label> reaches the row twice, and applying the range twice would undo it.
  const shiftPress = useRef(false);

  // Per-profile action menu shared by right-click and the ⋮ button.
  const menu = (): ContextItem[] => [
    { label: isRunning ? t("profileRow.menuStop") : t("profileRow.menuLaunch"), onClick: () => startDefault(p) },
    { label: t("profileRow.menuEdit"), onClick: () => expand(p.id) },
    { label: t("profileRow.menuClone"), onClick: () => cloneProfile(p.id) },
    { label: p.pinned ? t("profileRow.menuUnpin") : t("profileRow.menuPin"), onClick: () => togglePin(p) },
    { sep: true, label: "", onClick: () => {} },
    { label: t("profileRow.menuMoveToFolder"), onClick: () => setFolderModal({ profileId: p.id }) },
    ...(p.folder
      ? [{ label: t("profileRow.menuRemoveFromFolder"), onClick: () => setProfileFolder(p.id, "") }]
      : []),
    { sep: true, label: "", onClick: () => {} },
    { label: t("profileRow.menuExportCookies"), onClick: () => exportCookies(p) },
    { label: t("profileRow.menuImportCookies"), onClick: () => importCookies(p) },
    { sep: true, label: "", onClick: () => {} },
    { label: t("profileRow.menuDelete"), onClick: () => remove(p.id), danger: true },
  ];

  return (
    <div
      className={cn(
        "relative border-t border-stroke-soft-200 first:border-t-0",
        isRunning && "row-running",
        isExpanded && "row-expanded",
        p.pinned && "bg-[linear-gradient(90deg,var(--color-primary-alpha-10)_0%,transparent_30%)]",
      )}
      onContextMenu={(e) => onMenu(e, menu())}
      // Buttons keep their own meaning; the expanded editor is text.
      onMouseDown={(e) => {
        const t = e.target as HTMLElement;
        shiftPress.current =
          e.button === 0 &&
          e.shiftKey &&
          !t.closest(".inline-editor") &&
          !t.closest("button, a");
        if (!shiftPress.current) return;
        // Stops the text selection a shift-drag would otherwise begin, and the
        // label activation that would reach the checkbox.
        e.preventDefault();
        selectRangeTo(p.id);
      }}
      // The press already did the work; the clicks it produces must not redo it.
      onClick={(e) => { if (shiftPress.current) e.preventDefault(); }}
      draggable={!isExpanded}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        // Set BOTH a custom MIME (so non-folder drop zones can ignore it) and
        // text/plain (Firefox refuses to start a drag without text/plain, and
        // some Chromium variants hide custom MIME values from
        // `dataTransfer.types` during dragover for cross-origin reasons).
        e.dataTransfer.setData("application/x-shardx-profile", p.id);
        e.dataTransfer.setData("text/plain", p.id);
        // Replace the default full-row ghost (it obscures the folder tabs and
        // stops the drop event firing on them) with a tiny chip near the cursor.
        const chip = document.createElement("div");
        chip.className = "drag-chip";
        chip.textContent = p.name || p.id.slice(0, 8);
        document.body.appendChild(chip);
        e.dataTransfer.setDragImage(chip, 12, 12);
        // The ghost is rasterised synchronously, so removing it next tick is safe.
        setTimeout(() => chip.remove(), 0);
      }}
    >
      <div className={cn("t-cols transition-colors hover:bg-bg-weak-50", isExpanded && "bg-bg-weak-50")}>
        <div className="flex items-center justify-center pl-1">
          <span
            className={cn(
              "inline-block h-[7px] w-[7px] rotate-45 transition-[background,box-shadow] duration-150",
              isRunning ? "shard-on" : "shard-off bg-bg-sub-300",
            )}
          />
        </div>
        <div>
          <Checkbox
            checked={isSel}
            onChange={() => { if (!shiftPress.current) toggleSelect(p.id); }}
          />
        </div>
        <div className="min-w-0 cursor-pointer overflow-hidden" onClick={() => { if (!shiftPress.current) expand(p.id); }}>
          <div className="overflow-hidden text-ellipsis whitespace-nowrap text-label-xs text-text-strong-950">
            {p.pinned && (
              <span className="mr-1.5 inline-flex items-center align-middle text-primary-base" title={t("profileRow.pinnedTitle")}>
                <PinIconApp className="size-3" />
              </span>
            )}
            {p.name}
          </div>
          <div className="mt-1 flex min-h-4 flex-wrap items-center gap-1">
            {(p.tags ?? []).slice(0, 4).map((tag) => (
              <span key={tag} className="rounded-4 bg-bg-weak-50 px-1.5 py-0.5 text-[10px] text-text-sub-600">{tag}</span>
            ))}
            <button type="button" aria-label={t("profileRow.editTags")} title={t("profileRow.editTags")} onClick={(e) => { e.stopPropagation(); setTagsText((p.tags ?? []).join(", ")); setTagsOpen(true); }} className="grid size-4 place-items-center border-0 bg-transparent text-text-soft-400 hover:text-primary-base">
              <EditIcon className="size-3" />
            </button>
          </div>
          <div className="mono mt-0.5 overflow-hidden text-ellipsis whitespace-nowrap text-[10.5px] text-text-disabled-300">{p.id.slice(0, 8)}</div>
        </div>
        <div>
          <Badge color={isRunning ? "success" : "gray"} variant='filled' size="small" dot>
            {isRunning ? t("profileRow.statusRunning") : t("profileRow.statusIdle")}
          </Badge>
        </div>
        <div
          className="cursor-pointer transition-colors hover:text-primary-base"
          onClick={() => { if (!shiftPress.current) setQuickEdit({ kind: "proxy", profile: p }); }}
          title={t("profileRow.changeProxyTitle")}
        >
          {proxy ? (
            <div className="flex min-w-0 items-center gap-2 overflow-hidden">
              <Badge
                size="small"
                variant="filled"
                color={proxy.kind === "socks5" ? "primary" : proxy.kind === "https" ? "success" : "information"}
              >
                {proxy.kind.toUpperCase()}
              </Badge>
              <span className="flex min-w-0 items-center gap-1.5 overflow-hidden">
                {proxy.country && (
                  <>
                    <CountryFlag cc={proxy.country} />
                    <span className="inline-block rounded-4 bg-bg-weak-50 px-1.5 py-0.5 text-[10.5px] font-bold tracking-[0.5px] text-text-sub-600">{proxy.country}</span>
                  </>
                )}
                <span className="mono small text-text-sub-600">{proxy.host}:{proxy.port}</span>
              </span>
            </div>
          ) : <span className="text-paragraph-xs text-text-soft-400">{usesUpstream ? t("profileRow.upstreamProxy") : t("profileRow.noProxy")}</span>}
          {proxy && usesUpstream && <span className="text-paragraph-xs text-text-soft-400">{t("profileRow.upstreamChain")}</span>}
        </div>
        <div
          className="min-w-0 cursor-pointer overflow-hidden text-ellipsis whitespace-nowrap text-paragraph-xs text-text-sub-600 transition-colors hover:text-primary-base"
          title={p.notes || t("profileRow.notesHint")}
          onClick={() => { if (!shiftPress.current) setQuickEdit({ kind: "notes", profile: p }); }}
        >
          {p.notes || <span className="text-text-soft-400">—</span>}
        </div>
        <div className="cell-time">
          <RuntimeCell total={p.total_runtime_ms} since={runningSince} />
        </div>
        <div className="cell-lastrun"><span className="text-paragraph-xs text-text-soft-400">{p.last_launched_at ? fmtTs(p.last_launched_at) : t("profileRow.neverLaunched")}</span></div>
        <ProfileRowActions
          profile={p}
          onMore={(e) => { e.stopPropagation(); onMenu(e, menu()); }}
        />
      </div>
      {isExpanded && <ProfileInlineEditor />}
      {tagsOpen && (
        <DialogModal
          open
          onClose={() => setTagsOpen(false)}
          title={t("profileRow.tagsTitle", { name: p.name })}
          confirmLabel={t("profileRow.tagsSave")}
          cancelLabel={t("profileRow.tagsCancel")}
          onConfirm={() => { void setProfileTags(p.id, tagsText.split(",").map((x) => x.trim()).filter(Boolean)); setTagsOpen(false); }}
          onCancel={() => setTagsOpen(false)}
        >
          <div className="py-4">
            <Input label={t("profileRow.tagsLabel")} inputSize="small" value={tagsText} onChange={(e) => setTagsText(e.target.value)} placeholder={t("profileRow.tagsPlaceholder")} />
          </div>
        </DialogModal>
      )}
    </div>
  );
});
