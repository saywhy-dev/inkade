import { AUDIT_PRINCIPAL_KINDS, CORE_ENTITY_TYPES, type EntityType } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeBootstrap, useInkadeWhoami, useInkadeWorkspaces } from "@inkade/client-runtime";
import {
  Badge,
  Button,
  CopyButton,
  DangerZone,
  InlineCallout,
  resolveUserFacingError,
  SettingRow,
  SettingsDisclosure,
  SettingsGroup,
  SettingsSectionHeader,
  SpaceIcon,
  TagPill,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@inkade/ui";
import { LogoutIcon } from "@inkade/ui/icons";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useState } from "react";
import { getPermissionLabel } from "../../features/shell/document-kind-ui-registry.ts";
import { ViewLoadErrorCard } from "../../features/shell/ViewLoadErrorCard.tsx";
import { requestSessionExit } from "../../features/sync/session-exit-store.ts";
import {
  AccountChangePasswordCard,
  AccountSessionsCard,
  IdentityAvatar,
} from "./AccountSecurityCards.tsx";
import {
  useHighlightedSettingId,
  useSettingsDisclosureAutoExpand,
} from "./settings-search-context.tsx";
import { SettingsGroupSkeleton } from "./SettingsSkeletons.tsx";

const EFFECTIVE_PERMISSION_SETTING_IDS = ["account-permission"] as const;

interface AccountEffectivePermissionsGroupProps {
  readonly data: NonNullable<ReturnType<typeof useInkadeWhoami>["data"]>;
  readonly highlightedSettingId: string | null;
}

const CORE_ENTITY_TYPE_SET: ReadonlySet<string> = new Set(CORE_ENTITY_TYPES.values);

function formatAllowedEntityPattern(
  pattern: string,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  if (pattern === "*") return t("scope.allEntityTypes");
  if (pattern === "custom:*") return t("scope.customWildcardEntityType");
  if (CORE_ENTITY_TYPE_SET.has(pattern)) return t(`entities.${pattern as EntityType}`);
  return pattern;
}

function AccountEffectivePermissionsGroup({
  data,
  highlightedSettingId,
}: AccountEffectivePermissionsGroupProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [open, setOpen] = useState(highlightedSettingId === "account-permission");
  const handleAutoExpand = useCallback(() => setOpen(true), []);

  useSettingsDisclosureAutoExpand(EFFECTIVE_PERMISSION_SETTING_IDS, handleAutoExpand);
  const allowedEntityTypes = data.effectiveSummary.allowedEntityTypes;

  return (
    <SettingsDisclosure
      badge={
        <Badge size="sm" variant="secondary">
          {getPermissionLabel(data.scope.permission, t)}
        </Badge>
      }
      onOpenChange={setOpen}
      open={open}
      title={t("settings.accountShowEffectivePermissions")}
    >
      <SettingRow
        highlighted={highlightedSettingId === "account-permission"}
        settingId="account-permission"
        title={t("scope.permissionLevel")}
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge size="sm" variant="secondary">
            {getPermissionLabel(data.scope.permission, t)}
          </Badge>
          {data.scope.spaceIds === "*" ? (
            <Badge size="sm" variant="info">{t("settings.allSpacesWildcard")}</Badge>
          ) : (
            <Badge size="sm" variant="secondary">
              {t("settings.visibleSpacesCount", { count: data.visibleSpaces.length })}
            </Badge>
          )}
        </div>
      </SettingRow>

      <SettingRow title={t("settings.allowedEntityTypesLabel")}>
        <div className="flex flex-wrap items-center gap-1.5">
          {allowedEntityTypes === null && (
            <Badge size="sm" variant="secondary">{t("scope.allEntityTypes")}</Badge>
          )}
          {allowedEntityTypes !== null && allowedEntityTypes.length === 0 && (
            <Badge size="sm" variant="warning">{t("scope.denyAllEntityTypes")}</Badge>
          )}
          {allowedEntityTypes !== null && allowedEntityTypes.length > 0 &&
            allowedEntityTypes.map((pattern) => (
              <Badge key={pattern} size="sm" variant="outline">
                {formatAllowedEntityPattern(pattern, t)}
              </Badge>
            ))}
        </div>
      </SettingRow>

      <SettingRow title={t("settings.hardDeletePolicyLabel")}>
        <Badge size="sm" variant={data.effectiveSummary.denyHardDelete ? "warning" : "secondary"}>
          {data.effectiveSummary.denyHardDelete
            ? t("settings.hardDeleteBlocked")
            : t("settings.hardDeleteAllowed")}
        </Badge>
      </SettingRow>

      {data.effectiveSummary.tagAllowlist && data.effectiveSummary.tagAllowlist.length > 0 ? (
        <SettingRow layout="vertical" title={t("scope.tagAllowlistOptional")}>
          <div className="flex flex-wrap gap-1.5">
            {data.effectiveSummary.tagAllowlist.map((tag) => (
              <TagPill key={tag} tag={tag} />
            ))}
          </div>
        </SettingRow>
      ) : null}

      <SettingRow layout="vertical" title={t("settings.visibleSpacesListLabel")}>
        <div className="flex flex-wrap gap-1.5">
          {data.visibleSpaces.map((space) => (
            <Badge
              className="h-6 gap-1.5 bg-muted/45 px-2 text-xs text-foreground"
              key={space.id}
              size="sm"
              variant="outline"
            >
              <SpaceIcon color={space.color} icon={space.icon} size="xs" />
              <span>{space.name}</span>
            </Badge>
          ))}
        </div>
      </SettingRow>
    </SettingsDisclosure>
  );
}

function AccountSettingsLoadingSkeleton(): React.ReactElement {
  return (
    <div className="flex flex-col gap-4">
      <SettingsGroupSkeleton rows={1} showGroupHeader variant="account" />
      <SettingsGroupSkeleton rows={3} showGroupHeader variant="account" />
    </div>
  );
}

/** A failed whoami must never leave a lone "sign out" button: state the failure and offer a retry. */
function AccountSettingsLoadFailure({
  error,
  onRetry,
}: {
  readonly error: unknown;
  readonly onRetry: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <ViewLoadErrorCard
      description={t("settings.accountLoadFailedDesc")}
      detail={resolveUserFacingError(error).technicalDetail}
      onRetry={onRetry}
      testId="account-settings-error"
      title={t("settings.accountLoadFailedTitle")}
    />
  );
}

export function AccountSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const queryClient = useQueryClient();

  const bootstrapQuery = useInkadeBootstrap();
  const whoamiQuery = useInkadeWhoami();
  const workspacesQuery = useInkadeWorkspaces({
    enabled: whoamiQuery.data?.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User,
  });

  const handleSignOut = async (): Promise<void> => {
    try {
      await requestSessionExit(queryClient);
    } catch {
      // intentional-fallback: session cleanup failure should not leak an unhandled rejection
    }
  };

  const data = whoamiQuery.data;
  const workspaces = workspacesQuery.data?.workspaces ?? data?.workspaces ?? [];
  const activeWorkspace = workspaces.find((ws) => ws.workspaceId === data?.workspaceId);
  const workspaceDisplayName = activeWorkspace?.name?.trim() || t("common.appName");
  const principalDisplayName = data?.tokenName?.trim() || t("settings.localOwnerFallbackName");

  return (
    <div className="flex flex-col gap-4">
      <SettingsSectionHeader
        description={t("settings.sectionAccountDesc")}
        title={t("settings.sectionAccountLabel")}
      />

      {whoamiQuery.isPending && <AccountSettingsLoadingSkeleton />}
      {!whoamiQuery.isPending && whoamiQuery.isError && (
        <AccountSettingsLoadFailure
          error={whoamiQuery.error}
          onRetry={() => void whoamiQuery.refetch()}
        />
      )}
      {!whoamiQuery.isPending && !whoamiQuery.isError && data ? (
        <>
          <SettingsGroup title={t("settings.principalSectionTitle")}>
            <SettingRow
              badge={
                <Badge size="sm" variant="info">
                  {data.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User
                    ? t("settings.principalUser")
                    : t("settings.principalToken")}
                </Badge>
              }
              description={t("settings.principalSectionDesc")}
              title={
                <span className="inline-flex min-w-0 items-center gap-2.5">
                  <IdentityAvatar name={principalDisplayName} />
                  <span className="truncate">{principalDisplayName}</span>
                </span>
              }
            >
              <div className="flex items-center gap-1">
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <span className="inline-flex cursor-default" data-testid="account-workspace-badge" />
                      }
                    >
                      <Badge size="sm" variant="outline">
                        {workspaceDisplayName}
                      </Badge>
                    </TooltipTrigger>
                    <TooltipContent side="bottom">
                      <span className="font-mono text-[11px]">
                        {`${t("settings.workspaceIdLabel")}: ${data.workspaceId}`}
                      </span>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
                <CopyButton
                  label={`${t("settings.workspaceIdLabel")}: ${data.workspaceId}`}
                  size="icon-xs"
                  value={data.workspaceId}
                  variant="ghost"
                />
              </div>
            </SettingRow>
          </SettingsGroup>

          {data.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User && bootstrapQuery.data?.authMode !== "local-auto" ? (
            <AccountChangePasswordCard highlighted={highlightedSettingId === "account-password"} />
          ) : null}

          {data.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User ? (
            <AccountSessionsCard highlighted={highlightedSettingId === "account-sessions"} />
          ) : (
            <InlineCallout testId="account-token-managed-notice" tone="info">
              {t("settings.accountTokenManagedNotice")}
            </InlineCallout>
          )}

          <AccountEffectivePermissionsGroup data={data} highlightedSettingId={highlightedSettingId} />
        </>
      ) : null}

      <DangerZone description={t("settings.sessionDangerDesc")}>
        <SettingRow
          description={
            <span className="flex flex-col gap-1">
              <span>{t("settings.signOutDesc")}</span>
              <span className="text-[11px] text-muted-foreground" data-testid="account-sign-out-unsynced-hint">
                {t("settings.accountSignOutUnsyncedHint")}
              </span>
            </span>
          }
          highlighted={highlightedSettingId === "account-sign-out"}
          settingId="account-sign-out"
          title={t("settings.signOut")}
        >
          <Button onClick={() => void handleSignOut()} size="sm" variant="destructive-outline">
            <LogoutIcon />
            {t("settings.signOut")}
          </Button>
        </SettingRow>
      </DangerZone>
    </div>
  );
}
