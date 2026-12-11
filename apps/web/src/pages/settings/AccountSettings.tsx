import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeBootstrap, useInkadeWhoami } from "@inkade/sdk/react";
import {
  Badge,
  Button,
  cn,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  DangerZone,
  SettingRow,
  SettingsGroup,
  SettingsSectionHeader,
  SpaceIcon,
  TagPill,
} from "@inkade/ui";
import { ChevronDownIcon, LogoutIcon, ShieldCheckIcon, UserCheckIcon } from "@inkade/ui/icons";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useEffect, useState } from "react";
import {
  getDocumentKindLabel,
  getPermissionLabel,
} from "../../features/shell/document-kind-ui-registry.ts";
import { signOutSession } from "../../lib/api.ts";
import { AccountChangePasswordCard, AccountSessionsCard } from "./AccountSecurityCards.tsx";
import { useHighlightedSettingId } from "./settings-search-context.tsx";
import { SettingsGroupSkeleton } from "./SettingsSkeletons.tsx";

interface AccountEffectivePermissionsGroupProps {
  readonly data: NonNullable<ReturnType<typeof useInkadeWhoami>["data"]>;
  readonly highlightedSettingId: string | null;
}

function AccountEffectivePermissionsGroup({
  data,
  highlightedSettingId,
}: AccountEffectivePermissionsGroupProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [open, setOpen] = useState(highlightedSettingId === "account-permission");

  useEffect(() => {
    if (highlightedSettingId === "account-permission") setOpen(true);
  }, [highlightedSettingId]);

  return (
    <Collapsible onOpenChange={setOpen} open={open}>
      <SettingsGroup>
        <CollapsibleTrigger
          render={
            <button
              className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left text-sm font-medium text-foreground transition-colors hover:bg-muted/40 sm:px-5"
              data-testid="account-permissions-toggle"
              type="button"
            />
          }
        >
          <span className="inline-flex items-center gap-2">
            <ShieldCheckIcon className="size-4 text-muted-foreground" />
            <span>{t("settings.accountShowEffectivePermissions")}</span>
            <Badge size="sm" variant="secondary">
              {getPermissionLabel(data.scope.permission, t)}
            </Badge>
          </span>
          <ChevronDownIcon className={cn("size-4 text-muted-foreground transition-transform", open && "rotate-180")} />
        </CollapsibleTrigger>
        <CollapsibleContent className="border-t border-border/60">
          <SettingRow
            highlighted={highlightedSettingId === "account-permission"}
            settingId="account-permission"
            title={t("scope.permissionLevel")}
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge size="sm" variant="default">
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

          <SettingRow title={t("settings.allowedKindsLabel")}>
            <div className="flex flex-wrap items-center gap-1.5">
              {data.effectiveSummary.allowedKinds ? (
                data.effectiveSummary.allowedKinds.map((kind) => (
                  <Badge key={kind} size="sm" variant="outline">
                    {getDocumentKindLabel(kind, t)}
                  </Badge>
                ))
              ) : (
                <Badge size="sm" variant="secondary">{t("scope.allKinds")}</Badge>
              )}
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
                <span
                  className="inline-flex h-6 items-center gap-1.5 rounded-md border border-border bg-muted/45 px-2 text-xs font-medium"
                  key={space.id}
                >
                  <SpaceIcon color={space.color} icon={space.icon} size="xs" />
                  <span>{space.name}</span>
                </span>
              ))}
            </div>
          </SettingRow>
        </CollapsibleContent>
      </SettingsGroup>
    </Collapsible>
  );
}

export function AccountSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const queryClient = useQueryClient();

  const bootstrapQuery = useInkadeBootstrap();
  const whoamiQuery = useInkadeWhoami();

  const handleSignOut = async (): Promise<void> => {
    try {
      await signOutSession(queryClient);
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.whoami() });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.bootstrap() });
    } catch {
      // Session cleanup failure should not leak an unhandled rejection.
    }
  };

  const data = whoamiQuery.data;

  return (
    <div className="flex flex-col gap-4">
      <SettingsSectionHeader
        description={t("settings.sectionAccountDesc")}
        title={t("settings.sectionAccountLabel")}
      />

      {whoamiQuery.isPending ? (
        <div className="flex flex-col gap-4">
          <SettingsGroupSkeleton rows={1} showGroupHeader variant="account" />
          <SettingsGroupSkeleton rows={3} showGroupHeader variant="account" />
        </div>
      ) : data ? (
        <>
          <SettingsGroup title={t("settings.principalSectionTitle")}>
            <SettingRow
              badge={
                <Badge size="sm" variant="info">
                  {data.principalKind === "user"
                    ? t("settings.principalUser")
                    : t("settings.principalToken")}
                </Badge>
              }
              description={t("settings.principalSectionDesc")}
              title={
                <span className="inline-flex items-center gap-2">
                  <UserCheckIcon className="size-4 text-primary" />
                  <span>{data.tokenName}</span>
                </span>
              }
            >
              <Badge size="sm" variant="outline">
                <span className="font-mono">{data.workspaceId}</span>
              </Badge>
            </SettingRow>
          </SettingsGroup>

          {data.principalKind === "user" && bootstrapQuery.data?.authMode !== "local-auto" ? (
            <AccountChangePasswordCard highlighted={highlightedSettingId === "account-password"} />
          ) : null}

          {data.principalKind === "user" ? (
            <AccountSessionsCard highlighted={highlightedSettingId === "account-sessions"} />
          ) : null}

          <AccountEffectivePermissionsGroup data={data} highlightedSettingId={highlightedSettingId} />
        </>
      ) : null}

      <DangerZone description={t("settings.sessionDangerDesc")}>
        <SettingRow
          description={t("settings.signOutDesc")}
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
