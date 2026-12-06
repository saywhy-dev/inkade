import type { Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, SpaceIcon } from "@inkade/ui";
import type React from "react";

export interface SpaceBadgesPairProps {
  readonly writableSpaceIds: readonly SpaceId[];
  readonly readonlySpaceIds: readonly SpaceId[];
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly showIcons?: boolean | undefined;
  readonly className?: string | undefined;
}

export function SpaceBadgesPair({
  writableSpaceIds,
  readonlySpaceIds,
  spaceById,
  showIcons = false,
  className = "flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground",
}: SpaceBadgesPairProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  const renderGroup = (ids: readonly SpaceId[], variant: "info" | "outline"): React.ReactNode => {
    if (ids.length === 0) return <span>—</span>;
    return ids.map((id) => {
      const space = spaceById.get(id);
      return (
        <Badge key={id} size="sm" variant={variant}>
          {showIcons ? <SpaceIcon color={space?.color} icon={space?.icon} size="xs" /> : null}
          <span>{space?.name ?? id}</span>
        </Badge>
      );
    });
  };

  return (
    <div className={className}>
      <span>{t("settings.writableLabel")}</span>
      {renderGroup(writableSpaceIds, "info")}
      <span className="ms-2">{t("settings.readonlyLabel")}</span>
      {renderGroup(readonlySpaceIds, "outline")}
    </div>
  );
}
