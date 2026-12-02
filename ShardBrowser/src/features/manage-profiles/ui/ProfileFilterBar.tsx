import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@proxyshard/shardx-ui-kit";
import { FilterIcon } from "../../../shared/icons";
import { useProfile, useProfileCountries } from "../../../entities/profile";
import { useT } from "../../../shared/i18n";
import type { ProfileSort } from "../../../entities/profile";

/** One anchored panel; native selects avoid nested overlays stealing the first click. */
export function ProfileFilterBar() {
  const t = useT();
  const filters = useProfile(s => s.filters), sort = useProfile(s => s.sort);
  const profiles = useProfile(s => s.profiles);
  const setFilters = useProfile(s => s.setFilters), clearFilters = useProfile(s => s.clearFilters);
  const setSort = useProfile(s => s.setSort);
  const countries = useProfileCountries();
  const tags = useMemo(() => [...new Set(profiles.flatMap(p => p.tags ?? []))].sort(), [profiles]);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const anchor = useRef<HTMLDivElement>(null), panel = useRef<HTMLDivElement>(null);
  const active = Number(filters.status !== "all") + Number(!!filters.country) + Number(filters.proxy !== "all") + Number(!!filters.tag) + Number(sort !== "added");
  useEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = anchor.current?.getBoundingClientRect();
      if (!rect) return;
      const height = panel.current?.offsetHeight ?? 390;
      setPosition({ top: Math.max(12, Math.min(rect.bottom + 8, innerHeight - height - 12)), left: Math.max(12, Math.min(rect.right - 320, innerWidth - 332)) });
    };
    const dismiss = (event: PointerEvent) => {
      if (!anchor.current?.contains(event.target as Node) && !panel.current?.contains(event.target as Node)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); setOpen(false); anchor.current?.querySelector("button")?.focus(); }
    };
    place(); panel.current?.querySelector("select")?.focus();
    document.addEventListener("pointerdown", dismiss, true); document.addEventListener("keydown", key);
    window.addEventListener("resize", place); window.addEventListener("scroll", place, true);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true); document.removeEventListener("keydown", key);
      window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true);
    };
  }, [open]);
  const field = (title: string, value: string, onChange: (value: string) => void, options: { value: string; label: string }[]) => <label className="profile-filter-field">
    <span>{title}</span><select value={value} onChange={event => onChange(event.target.value)}>{options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
  </label>;
  return <div ref={anchor} className="profile-filter-anchor">
    <Button variant={active ? "primary" : "neutral"} mode="stroke" size="small" aria-expanded={open} aria-controls="profile-filters" leftIcon={<FilterIcon className="size-4" />} onClick={() => setOpen(value => !value)}>
      {active ? t("profileFilterBar.filtersCount", { n: active }) : t("profileFilterBar.filters")}
    </Button>
    {open && createPortal(<div ref={panel} id="profile-filters" role="dialog" aria-label={t("profileFilterBar.filters")} className="profile-filter-panel" style={position}>
      <header><strong>{t("profileFilterBar.filters")}</strong><button type="button" aria-label={t("workspace.close")} onClick={() => { setOpen(false); anchor.current?.querySelector("button")?.focus(); }}>×</button></header>
      {field(t("profileFilterBar.statusTitle"), filters.status, value => setFilters({ status: value as typeof filters.status }), [
        { value: "all", label: t("profileFilterBar.statusAny") }, { value: "running", label: t("profileFilterBar.statusRunning") }, { value: "idle", label: t("profileFilterBar.statusIdle") },
      ])}
      {field(t("profileFilterBar.connectionTitle"), filters.proxy, value => setFilters({ proxy: value as typeof filters.proxy }), [
        { value: "all", label: t("profileFilterBar.connectionAny") }, { value: "bound", label: t("profileFilterBar.connectionBound") }, { value: "direct", label: t("profileFilterBar.connectionDirect") },
      ])}
      {field(t("profileFilterBar.countryTitle"), filters.country, country => setFilters({ country }), [{ value: "", label: t("profileFilterBar.countryAny") }, ...countries.map(value => ({ value, label: value }))])}
      {field(t("profileFilterBar.tagTitle"), filters.tag, tag => setFilters({ tag }), [{ value: "", label: t("profileFilterBar.tagAny") }, ...tags.map(value => ({ value, label: value }))])}
      {field(t("profileFilterBar.orderTitle"), sort, value => setSort(value as ProfileSort), [
        {value:"added",label:t("profileFilterBar.orderAdded")}, {value:"name-asc",label:t("profileFilterBar.orderNameAsc")}, {value:"name-desc",label:t("profileFilterBar.orderNameDesc")},
        {value:"created-desc",label:t("profileFilterBar.orderNewest")}, {value:"created-asc",label:t("profileFilterBar.orderOldest")}, {value:"launched-desc",label:t("profileFilterBar.orderLaunched")}, {value:"runtime-desc",label:t("profileFilterBar.orderRuntime")},
      ])}
      <footer><button type="button" disabled={!active} onClick={() => { clearFilters(); setSort("added"); }}>{t("profileFilterBar.clear")}</button><button type="button" onClick={() => { setOpen(false); anchor.current?.querySelector("button")?.focus(); }}>{t("profileFilters.done")}</button></footer>
    </div>, document.body)}
  </div>;
}
