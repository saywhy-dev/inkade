import type { ApiTokenRecord, Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  SettingsGroup,
} from "@inkade/ui";
import { KeyIcon, MoreHorizontalIcon, SlidersHorizontalIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { ScopeSentence } from "../../../features/agents/ScopeSentence.tsx";
import { formatTimestamp } from "../../../features/shell/dates.ts";
import { getPermissionLabel } from "../../../features/shell/document-kind-ui-registry.ts";
import { SettingsPanelStateShell, SettingsReadOnlyNotice } from "../SettingsPanelStateShell.tsx";
import { SettingsGroupSkeleton } from "../SettingsSkeletons.tsx";

export interface TokenListGroupProps {
  readonly isPending: boolean;
  readonly isError?: boolean | undefined;
  readonly error?: unknown;
  readonly onRetry?: (() => void) | undefined;
  readonly canManage?: boolean | undefined;
  readonly tokens: readonly ApiTokenRecord[];
  readonly spaces: readonly Space[];
  readonly onEditScope: (token: ApiTokenRecord) => void;
  readonly onRequestRevoke?: ((token: ApiTokenRecord) => void) | undefined;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly action?: React.ReactNode | undefined;
}

export function TokenListGroup({
  isPending,
  isError = false,
  error,
  onRetry,
  canManage = true,
  tokens,
  spaces,
  onEditScope,
  onRequestRevoke,
  title,
  description,
  action,
}: TokenListGroupProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  if (isPending) {
    return <SettingsGroupSkeleton rows={3} showGroupHeader={Boolean(title)} variant="token" />;
  }

  return (
    <SettingsGroup action={canManage ? action : undefined} description={description} title={title}>
      {!canManage && !isError ? (
        <SettingsReadOnlyNotice
          message={t("connect.adminRequiredNote")}
          testId="tokens-panel-readonly-hint"
        />
      ) : null}
      <SettingsPanelStateShell
        emptyLabel={t("settings.noTokens")}
        emptyTestId="tokens-panel-empty"
        error={error}
        errorTestId="tokens-panel-error"
        isEmpty={tokens.length === 0}
        isError={isError}
        isPending={false}
        onRetry={onRetry ?? (() => undefined)}
      >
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
                  <KeyIcon className="size-3.5 text-muted-foreground" />
                  <span className="text-sm font-semibold">{tok.name}</span>
                  <Badge size="sm" variant="outline">
                    <span className="font-mono">{tok.tokenPrefix}…</span>
                  </Badge>
                  <Badge size="sm" variant="secondary">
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
                  {tok.scope.allowedTrustTiers ? (
                    <Badge size="sm" variant="secondary">
                      {t("scope.trustTiersBadge", {
                        tiers: tok.scope.allowedTrustTiers
                          .map((tier) => t(`connect.trustTiers.${tier}`))
                          .join(", "),
                      })}
                    </Badge>
                  ) : null}
                  {isRevoked ? <Badge size="sm" variant="error">{t("common.revoked")}</Badge> : null}
                </div>
                <ScopeSentence scope={tok.scope} spaces={spaces} />
                <p className="font-mono text-[11px] text-muted-foreground">
                  {t("settings.createdAt", { date: formatTimestamp(tok.createdAt, { variant: "local-date" }) })}
                  {" · "}
                  {tok.lastUsedAt
                    ? t("settings.lastUsedAt", {
                        time: formatTimestamp(tok.lastUsedAt, { variant: "local-short" }),
                      })
                    : t("settings.neverUsed")}
                </p>
              </div>

              {canManage && !isRevoked ? (
                onRequestRevoke ? (
                  <Menu>
                    <MenuTrigger
                      render={
                        <Button
                          aria-label={t("common.moreActions")}
                          size="icon-xs"
                          title={t("common.moreActions")}
                          variant="ghost"
                        />
                      }
                    >
                      <MoreHorizontalIcon />
                    </MenuTrigger>
                    <MenuPopup align="end">
                      <MenuItem onClick={() => onEditScope(tok)}>
                        <SlidersHorizontalIcon />
                        <span>{t("settings.hotEditScope")}</span>
                      </MenuItem>
                      <MenuSeparator />
                      <MenuItem onClick={() => onRequestRevoke(tok)} variant="destructive">
                        <TrashIcon />
                        <span>{t("settings.revoke")}</span>
                      </MenuItem>
                    </MenuPopup>
                  </Menu>
                ) : (
                  <Button onClick={() => onEditScope(tok)} size="xs" variant="outline">
                    <SlidersHorizontalIcon />
                    {t("settings.hotEditScope")}
                  </Button>
                )
              ) : null}
            </div>
          );
        })}
      </SettingsPanelStateShell>
    </SettingsGroup>
  );
}
