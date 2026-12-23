import {
  type ApiTokenId,
  type ApiTokenRecord,
  type BridgeSessionRecord,
  deriveQuietGovernanceSummary,
  type ExecutionMode,
  quietModeToScopePatch,
  type Space,
  type TokenScope,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import {
  useInkadeMutation,
  useInkadeTokens,
  useRevokeTokenMutation,
} from "@inkade/sdk/react";
import {
  Badge,
  Button,
  ConfirmActionDialog,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SettingRow,
  SettingsGroup,
} from "@inkade/ui";
import { KeyIcon, MoreHorizontalIcon, ShieldWarningIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { AutonomyDial } from "../../features/agents/AutonomyDial.tsx";
import { ScopeSentence } from "../../features/agents/ScopeSentence.tsx";
import { formatTimestamp } from "../../features/shell/dates.ts";
import { getPermissionLabel } from "../../features/shell/document-kind-ui-registry.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { SettingsPanelStateShell, SettingsReadOnlyNotice } from "../settings/SettingsPanelStateShell.tsx";
import { SettingsGroupSkeleton } from "../settings/SettingsSkeletons.tsx";
import { toMutableTokenScope } from "../settings/tokens/token-scope-utils.ts";
import { TOKEN_RECENTLY_USED_WINDOW_MS } from "./connect-ai-constants.ts";

export interface ConnectedAgentsAndGuardrailsSectionProps {
  readonly spaces: readonly Space[];
  readonly bridgeSessions: readonly BridgeSessionRecord[];
  readonly onlineBridgeCount: number;
  readonly canAdminTokens: boolean;
  readonly verifiedWriteTokenIds?: ReadonlySet<string> | undefined;
}

function getConnectionStateMeta(
  writeVerified: boolean,
  recentlyUsed: boolean,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): { readonly variant: "success" | "info" | "outline"; readonly label: string } {
  if (writeVerified) {
    return { variant: "success", label: t("connect.connectionWriteVerifiedBadge") };
  }
  if (recentlyUsed) {
    return { variant: "info", label: t("settings.connectTokenRecentlyUsedBadge") };
  }
  return { variant: "outline", label: t("connect.connectionPendingBadge") };
}

function isTokenRecentlyUsed(lastUsedAt: string | null, nowMs: number): boolean {
  if (!lastUsedAt) return false;
  const usedAtMs = Date.parse(lastUsedAt);
  if (!Number.isFinite(usedAtMs)) return false;
  const ageMs = nowMs - usedAtMs;
  return ageMs >= 0 && ageMs <= TOKEN_RECENTLY_USED_WINDOW_MS;
}

export function ConnectedAgentsAndGuardrailsSection({
  spaces,
  bridgeSessions,
  onlineBridgeCount,
  canAdminTokens,
  verifiedWriteTokenIds,
}: ConnectedAgentsAndGuardrailsSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const tokensQuery = useInkadeTokens();
  const [selectedTokenId, setSelectedTokenId] = useState<string>("");
  const [killTarget, setKillTarget] = useState<ApiTokenRecord | null>(null);

  const activeTokens = useMemo(
    () => (tokensQuery.data ?? []).filter((tok) => tok.revokedAt === null),
    [tokensQuery.data],
  );
  const nowMs = Date.now();
  const targetToken = useMemo(
    () => activeTokens.find((tok) => tok.id === selectedTokenId) ?? activeTokens[0] ?? null,
    [activeTokens, selectedTokenId],
  );
  const targetSummary = useMemo(
    () => (targetToken ? deriveQuietGovernanceSummary(targetToken.scope) : null),
    [targetToken],
  );

  const updateScopeMutation = useInkadeMutation(
    {
      mutationFn: (client, vars: { readonly id: ApiTokenId; readonly scope: TokenScope }) =>
        client.tokens.update(vars.id, { scope: toMutableTokenScope(vars.scope) }),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.tokenChanged(queryClient),
    },
    {
      onSuccess: (updated) => inkadeNotifier.success(t("settings.tokenUpdated"), updated.name),
      onError: (err) => inkadeNotifier.error(t("settings.tokenUpdateFailed"), err),
    },
  );

  const revokeMutation = useRevokeTokenMutation({
    onSuccess: () => {
      setKillTarget(null);
      inkadeNotifier.success(t("settings.tokenRevoked"));
    },
    onError: (err) => inkadeNotifier.error(t("settings.tokenRevokeFailed"), err),
  });

  return (
    <div className="rounded-[var(--radius-panel)]" data-setting-id="integrations-connected-agents">
      <SettingsGroup
        action={
          <Badge
            size="sm"
            title={onlineBridgeCount > 0 ? t("connect.connectionOnlineBadge") : undefined}
            variant={onlineBridgeCount > 0 ? "success" : "secondary"}
          >
            {t("connect.bridgeSessionsCount", {
              online: onlineBridgeCount,
              total: bridgeSessions.length,
            })}
          </Badge>
        }
        description={t("settings.connectedAgentsDesc")}
        title={t("settings.connectedAgentsTitle")}
      >
        {!canAdminTokens ? (
          <SettingsReadOnlyNotice
            message={t("connect.adminRequiredNote")}
            testId="connected-agents-readonly-hint"
          />
        ) : null}

        <SettingsPanelStateShell
          emptyIcon={<KeyIcon className="size-4 shrink-0 text-muted-foreground/70" />}
          emptyLabel={t("settings.connectedAgentsEmpty")}
          emptyTestId="connected-agents-empty"
          error={tokensQuery.error}
          errorTestId="connected-agents-error"
          isEmpty={activeTokens.length === 0}
          isError={tokensQuery.isError}
          isPending={tokensQuery.isPending}
          onRetry={() => void tokensQuery.refetch()}
          skeleton={<SettingsGroupSkeleton rows={2} variant="token" />}
        >
          {targetToken && targetSummary ? (
            <SettingRow
              badge={
                activeTokens.length > 1 ? (
                  <Select
                    onValueChange={(val) => setSelectedTokenId(val ?? "")}
                    value={targetToken.id}
                  >
                    <SelectTrigger
                      aria-label={t("settings.tokensAutonomyTargetLabel")}
                      className="w-44"
                      size="sm"
                    >
                      <SelectValue>{targetToken.name}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {activeTokens.map((tok) => (
                        <SelectItem key={tok.id} value={tok.id}>
                          {tok.name}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                ) : undefined
              }
              description={t("settings.tokensAutonomySectionDesc")}
              layout="vertical"
              title={t("settings.tokensAutonomySectionTitle")}
            >
              <AutonomyDial
                disabled={!canAdminTokens || updateScopeMutation.isPending}
                onChange={(mode: ExecutionMode) =>
                  updateScopeMutation.mutate({
                    id: targetToken.id,
                    scope: { ...targetToken.scope, ...quietModeToScopePatch(mode) },
                  })
                }
                readOnly={!canAdminTokens}
                summary={targetSummary}
                value={targetSummary.mode}
                variant="embedded"
              />
            </SettingRow>
          ) : null}

          {activeTokens.map((tok) => {
            const stateMeta = getConnectionStateMeta(
              verifiedWriteTokenIds?.has(tok.id) ?? false,
              isTokenRecentlyUsed(tok.lastUsedAt, nowMs),
              t,
            );
            return (
              <div
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5"
                key={tok.id}
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <KeyIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate text-sm font-medium text-foreground">{tok.name}</span>
                    <Badge size="sm" variant="secondary">
                      {getPermissionLabel(tok.scope.permission, t)}
                    </Badge>
                    <Badge
                      data-testid={`agent-conn-state-${tok.id}`}
                      size="sm"
                      variant={stateMeta.variant}
                    >
                      {stateMeta.label}
                    </Badge>
                  </div>
                  <ScopeSentence scope={tok.scope} spaces={spaces} />
                  <p className="font-mono text-[11px] text-muted-foreground">
                    {t("settings.connectedAgentsTokenMeta", {
                      permission: getPermissionLabel(tok.scope.permission, t),
                      prefix: tok.tokenPrefix,
                    })}
                    {" · "}
                    {tok.lastUsedAt
                      ? t("settings.lastUsedAt", {
                          time: formatTimestamp(tok.lastUsedAt, { variant: "local-short" }),
                        })
                      : t("settings.neverUsed")}
                  </p>
                </div>
                {canAdminTokens ? (
                  <Menu>
                    <MenuTrigger
                      render={
                        <Button
                          aria-label={t("common.moreActions")}
                          data-testid={`agent-actions-menu-${tok.id}`}
                          disabled={revokeMutation.isPending}
                          size="icon-xs"
                          title={t("common.moreActions")}
                          variant="ghost"
                        />
                      }
                    >
                      <MoreHorizontalIcon />
                    </MenuTrigger>
                    <MenuPopup align="end">
                      <MenuItem
                        data-testid={`agent-kill-switch-${tok.id}`}
                        disabled={revokeMutation.isPending}
                        onClick={() => setKillTarget(tok)}
                        variant="destructive"
                      >
                        <ShieldWarningIcon />
                        <span>{t("settings.killSwitchAction")}</span>
                      </MenuItem>
                    </MenuPopup>
                  </Menu>
                ) : null}
              </div>
            );
          })}
        </SettingsPanelStateShell>
      </SettingsGroup>

      <ConfirmActionDialog
        confirmLabel={t("settings.killSwitchAction")}
        description={t("settings.killSwitchConfirmDesc")}
        destructive
        onConfirm={() => {
          if (killTarget && canAdminTokens) revokeMutation.mutate(killTarget.id);
        }}
        onOpenChange={(open) => {
          if (!open && !revokeMutation.isPending) setKillTarget(null);
        }}
        open={Boolean(killTarget)}
        pending={revokeMutation.isPending}
        testId="agent-kill-switch-confirm"
        title={t("settings.killSwitchConfirmTitle", { name: killTarget?.name ?? "" })}
      />
    </div>
  );
}
