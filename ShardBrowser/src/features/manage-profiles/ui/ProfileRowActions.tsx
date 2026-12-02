import { Button } from "@proxyshard/shardx-ui-kit";
import {
  EditIcon,
  MoreIcon,
  PlayIcon,
  StopIcon,
} from "../../../shared/icons";
import { useProfile, type ProfileMeta } from "../../../entities/profile";
import { useT } from "../../../shared/i18n";

export function ProfileRowActions({ profile, onMore }: {
  profile: ProfileMeta;
  onMore: (e: React.MouseEvent) => void;
}) {
  const t = useT();
  const p = profile;
  const isRunning = useProfile((s) => !!s.running[p.id]);
  const isStarting = useProfile((s) => s.startBusy.has(p.id));
  const startDefault = useProfile((s) => s.startDefault);
  const expand = useProfile((s) => s.expand);

  return (
    <div className="profile-row-actions">
      <Button
        variant={isRunning ? "error" : "primary"}
        mode="lighter"
        size="xsmall"
        fullRadius
        className="min-w-[84px]"
        leftIcon={
          isRunning
            ? <StopIcon className="size-3.5" />
            : <span className={isStarting ? "spin-icon inline-grid place-items-center" : "inline-grid place-items-center"}><PlayIcon className="size-3.5" /></span>
        }
        onClick={() => startDefault(p)}
        disabled={isStarting}
        title={isRunning ? t("profileRowActions.stop") : isStarting
          ? t("profileRowActions.startingTitle")
          : t("profileRowActions.startDefaultTitle")}
      >
        {isRunning ? t("profileRowActions.stop") : isStarting ? t("profileRowActions.starting") : t("profileRowActions.start")}
      </Button>
      <Button variant="neutral" mode="stroke" size="xsmall" onlyIcon onClick={() => expand(p.id)} title={t("profileRowActions.edit")}
        leftIcon={<EditIcon className="size-4" />}
      >
      </Button>
      <Button
        variant="neutral"
        mode="stroke"
        size="xsmall"
        onlyIcon
        onClick={onMore}
        title={t("profileRowActions.moreActions")}
        leftIcon={<MoreIcon className="size-4" />}
      >
      </Button>
    </div>
  );
}
