import type { ApiTokenRecord, Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, SettingsEmptyCard, SettingsGroup } from "@inkade/ui";
import { KeyMinimalisticIcon } from "@solar-icons/react/linear/key-minimalistic";
import { SliderHorizontalIcon } from "@solar-icons/react/linear/slider-horizontal";
import type React from "react";
import { ScopeSentence } from "../../../features/agents/ScopeSentence.tsx";
import { formatTimestamp } from "../../../features/shell/dates.ts";
import { getPermissionLabel } from "../../../features/shell/document-kind-ui-registry.ts";
import { SettingsGroupSkeleton } from "../SettingsSkeletons.tsx";

export interface TokenListGroupProps {
  readonly isPending: boolean;
  readonly tokens: readonly ApiTokenRecord[];
  readonly spaces: readonly Space[];
  readonly onEditScope: (token: ApiTokenRecord) => void;
}

export function TokenListGroup({
  isPending,
  tokens,
  spaces,
  onEditScope,
}: TokenListGroupProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  if (isPending) {
    return <SettingsGroupSkeleton rows={3} variant="token" />;
  }

  if (tokens.length === 0) {
    return <SettingsEmptyCard title={t("settings.noTokens")} />;
  }

  return (
    <SettingsGroup>
      {tokens.map((tok) => {
        const isRevoked = tok.revokedAt !== null;
        return (
          <div
            className={`flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5 ${
              isRevoked ? "opacity-60" : ""
            }`}
            key={tok.id}
          >
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <KeyMinimalisticIcon className="size-3.5 text-muted-foreground" />
                <span className="text-sm font-semibold">{tok.name}</span>
                <Badge size="sm" variant="outline">
                  <span className="font-mono">{tok.tokenPrefix}…</span>
                </Badge>
                <Badge size="sm" variant="default">
                  {getPermissionLabel(tok.scope.permission, t)}
                </Badge>
                {tok.scope.spaceIds === "*" ? (
                  <Badge size="sm" variant="info">{t("settings.allSpacesWildcard")}</Badge>
                ) : (
                  <Badge size="sm" variant="secondary">
                    {tok.scope.includeDescendants
                      ? t("settings.spacesCountWithChildren", { count: tok.scope.spaceIds.length })
                      : t("settings.spacesCountOnly", { count: tok.scope.spaceIds.length })}
                  </Badge>
                )}
                {tok.scope.denyHardDelete ? (
                  <Badge size="sm" variant="warning">{t("scope.noHardDeleteBadge")}</Badge>
                ) : null}
                {isRevoked ? <Badge size="sm" variant="error">{t("common.revoked")}</Badge> : null}
              </div>
              <ScopeSentence scope={tok.scope} spaces={spaces} />
              <p className="font-mono text-[11px] text-muted-foreground">
                {t("settings.createdAt", { date: formatTimestamp(tok.createdAt, { variant: "iso-date" }) })}
                {" · "}
                {tok.lastUsedAt
                  ? t("settings.lastUsedAt", {
                      time: formatTimestamp(tok.lastUsedAt, { variant: "iso-short" }),
                    })
                  : t("settings.neverUsed")}
              </p>
            </div>

            {!isRevoked ? (
              <Button onClick={() => onEditScope(tok)} size="xs" variant="outline">
                <SliderHorizontalIcon />
                {t("settings.hotEditScope")}
              </Button>
            ) : null}
          </div>
        );
      })}
    </SettingsGroup>
  );
}
