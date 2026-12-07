import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useT } from "../../shared/i18n";
import { ProfileIcon } from "../../shared/ui/ProfileIcon";
import { totalUnread } from "./unread";

type Account = {
  id: string;
  name: string;
  folder?: string;
  notes?: string;
  tags: string[];
  color?: string | null;
  pinned: boolean;
};

/** Local, ID-based switching: browsing a group never starts or changes a browser. */
export function AccountSwitcher({ profiles, folders, activeId, running, unreadCounts, disabled, open, onOpenChange, onSelect }: {
  profiles: Account[];
  folders: string[];
  activeId: string | null;
  running: Record<string, number>;
  unreadCounts: Record<string, number>;
  disabled: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (id: string) => void;
}) {
  const t = useT();
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [folder, setFolder] = useState("all");
  const [query, setQuery] = useState("");
  const active = profiles.find(profile => profile.id === activeId);
  const unread = totalUnread(profiles, running, unreadCounts);
  const counts = useMemo(() => {
    const result = new Map<string, number>();
    for (const profile of profiles) result.set(profile.folder || "", (result.get(profile.folder || "") ?? 0) + 1);
    return result;
  }, [profiles]);
  const groups = useMemo(() => [
    { id: "all", label: t("workspace.allFolders"), count: profiles.length },
    { id: "folder:", label: t("workspace.unfiled"), count: counts.get("") ?? 0 },
    ...folders.map(name => ({ id: `folder:${name}`, label: name, count: counts.get(name) ?? 0 })),
  ], [folders, counts, profiles.length, t]);
  const accounts = useMemo(() => {
    const value = query.trim().toLocaleLowerCase();
    if (!open) return [];
    return profiles.filter(profile =>
      (folder === "all" || folder === `folder:${profile.folder || ""}`)
      && (!value || [profile.name, profile.notes || "", ...profile.tags].some(text => text.toLocaleLowerCase().includes(value))),
    ).sort((a, b) => Number(b.pinned) - Number(a.pinned));
  }, [profiles, folder, query, open]);

  useEffect(() => {
    if (!groups.some(group => group.id === folder)) setFolder("all");
  }, [folder, groups]);
  useEffect(() => {
    if (!open || !dialog.current) return;
    const element = dialog.current;
    element.showModal();
    search.current?.focus();
    return () => { element.close(); trigger.current?.focus(); };
  }, [open]);
  const show = () => {
    setFolder(active ? `folder:${active.folder || ""}` : "all");
    setQuery("");
    onOpenChange(true);
  };
  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) || event.target instanceof HTMLInputElement) return;
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
      : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
    event.preventDefault();
    buttons[next]?.focus();
  };
  return (
    <>
      <button ref={trigger} type="button" className="ws-switch-trigger" aria-label={t("workspace.switch")}
        aria-haspopup="dialog" aria-expanded={open} disabled={disabled || profiles.length === 0} onClick={show}>
        <ProfileIcon color={active?.color} />
        <span><small>{active?.folder || t("workspace.unfiled")}</small><strong>{active?.name || t("workspace.switch")}</strong></span>
        {unread > 0 && <span className="ws-unread-badge" role="status"
          aria-label={t("workspace.unreadCount", { n: unread })}>{unread > 99 ? "99+" : unread}</span>}
        <span aria-hidden="true">⌃</span>
      </button>
      {open && <dialog ref={dialog} className="ws-switch-dialog" aria-label={t("workspace.switch")}
        onCancel={event => { event.preventDefault(); event.stopPropagation(); onOpenChange(false); }}
        onKeyDown={event => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.preventDefault(); event.stopPropagation(); onOpenChange(false);
          }
        }}
        onClick={event => {
          if (event.target !== event.currentTarget) return;
          const rect = event.currentTarget.getBoundingClientRect();
          if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onOpenChange(false);
        }}>
        <header className="ws-switch-heading"><strong>{t("workspace.switch")}</strong>
          <button type="button" onClick={() => onOpenChange(false)} aria-label={t("workspace.close")}>×</button></header>
        <input ref={search} type="search" aria-label={t("workspace.switchSearch")} placeholder={t("workspace.searchHint")}
          value={query} onChange={event => setQuery(event.target.value)} />
        <div className="ws-switch-columns">
          <div className="ws-switch-groups" role="group" aria-label={t("workspace.folder")} onKeyDown={navigate}>
            {groups.map(group => <button type="button" key={group.id} aria-pressed={group.id === folder}
              data-folder={group.id} onClick={() => setFolder(group.id)}>
              <span>{group.label}</span><small>{group.count}</small>
            </button>)}
          </div>
          <div className="ws-switch-accounts" role="group" aria-label={t("workspace.accounts")} onKeyDown={navigate}>
            {accounts.map(profile => <button type="button" key={profile.id} data-account-id={profile.id}
              aria-pressed={profile.id === activeId} disabled={disabled} onClick={() => { onSelect(profile.id); onOpenChange(false); }}>
              <ProfileIcon color={profile.color} />
              <span><strong>{profile.pinned ? "★ " : ""}{profile.name}</strong>
                <small>{profile.folder || t("workspace.unfiled")} · {t(running[profile.id] ? "workspace.running" : "workspace.stopped")}</small>
              </span>
              {!!running[profile.id] && unreadCounts[profile.id] > 0 && <span className="ws-unread-badge"
                aria-label={t("workspace.unreadCount", { n: unreadCounts[profile.id] })}>{unreadCounts[profile.id] > 99 ? "99+" : unreadCounts[profile.id]}</span>}
              {profile.id === activeId && <i aria-hidden="true">✓</i>}
            </button>)}
            {accounts.length === 0 && <p className="ws-muted" role="status">{t("workspace.noMatches")}</p>}
          </div>
        </div>
      </dialog>}
    </>
  );
}
