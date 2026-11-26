import type { ReactNode } from "react";
import { Input } from "@proxyshard/shardx-ui-kit";
import { SearchIcon } from "../icons";
import { useT } from "../i18n";

/** One page heading pattern for workspace, resource libraries and settings. */
export function Topbar({ title, description, search, onSearch, actions, children, className = "" }: {
  title: string;
  description?: ReactNode;
  search?: string;
  onSearch?: (value: string) => void;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  const t = useT();
  return (
    <header className={`page-header ${className}`}>
      <div className="page-heading"><h1>{title}</h1>{description && <p>{description}</p>}</div>
      {(onSearch || actions) && <div className="page-header-actions">
        {onSearch && <div className="page-search">
          <Input inputSize="small" aria-label={t("topbar.searchPlaceholder")} placeholder={t("topbar.searchPlaceholder")}
            leftIcon={<SearchIcon className="size-4" />} value={search ?? ""} onChange={(event) => onSearch(event.target.value)} />
        </div>}
        {actions}
      </div>}
      {children && <div className="page-header-extra">{children}</div>}
    </header>
  );
}
