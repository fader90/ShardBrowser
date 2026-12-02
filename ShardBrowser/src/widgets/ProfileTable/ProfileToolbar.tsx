import { useEffect, useRef, type ReactNode } from "react";
import { Input } from "@proxyshard/shardx-ui-kit";
import { SearchIcon, MoreIcon } from "../../shared/icons";
import { useProfile } from "../../entities/profile";
import { useT } from "../../shared/i18n";
import { ImportProfilesButton, FromTemplateButton, ProfileFilterBar } from "../../features/manage-profiles";

export function ProfileToolbar({ backupTools }: { backupTools?: ReactNode }) {
  const t = useT();
  const search = useProfile(s => s.search);
  const setSearch = useProfile(s => s.setSearch);
  const tools = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      if (!tools.current?.contains(event.target as Node)) tools.current?.removeAttribute("open");
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && tools.current?.open) {
        tools.current.open = false;
        tools.current.querySelector("summary")?.focus();
      }
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, []);
  return (
    <div className="profile-toolbar">
      <div className="profile-search">
        <Input inputSize="small" aria-label={t("topbar.searchPlaceholder")} placeholder={t("topbar.searchPlaceholder")}
          leftIcon={<SearchIcon className="size-4" />} value={search} onChange={event => setSearch(event.target.value)} />
      </div>
      <ProfileFilterBar />
      <details className="profile-tools" ref={tools}>
        <summary title={t("profileToolbar.more")} aria-label={t("profileToolbar.more")}><MoreIcon className="size-4" /></summary>
        <div className="profile-tools-panel" onClick={event => {
          if ((event.target as HTMLElement).closest("button:not(:disabled)")) tools.current?.removeAttribute("open");
        }}>
          <div className="profile-create-tools"><FromTemplateButton /><ImportProfilesButton /></div>
          {backupTools}
        </div>
      </details>
    </div>
  );
}
