import {
  type ApiTokenId,
  type ApiTokenRecord,
  deriveQuietGovernanceSummary,
  type ExecutionMode,
  quietModeToScopePatch,
  type TokenScope,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeDocuments,
  useInkadeSpaces,
  useInkadeTokens,
} from "@inkade/sdk/react";
import {
  Button,
  DangerZone,
  HoldConfirmButton,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SettingRow,
  SettingsSectionHeader,
} from "@inkade/ui";
import { AddIcon } from "@solar-icons/react/linear/add";
import { ScissorsIcon } from "@solar-icons/react/linear/scissors";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { useMemo, useState } from "react";
import { AutonomyDial } from "../../features/agents/AutonomyDial.tsx";
import { getPermissionLabel } from "../../features/shell/document-kind-ui-registry.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { getInkadeClient } from "../../lib/api.ts";
import { CreateTokenDialog } from "./tokens/CreateTokenDialog.tsx";
import { EditScopeDialog } from "./tokens/EditScopeDialog.tsx";
import { toMutableTokenScope } from "./tokens/token-scope-utils.ts";
import { TokenListGroup } from "./tokens/TokenListGroup.tsx";
import { TokenRevealDialog } from "./tokens/TokenRevealDialog.tsx";

export function TokensSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const spacesQuery = useInkadeSpaces({ includeArchived: true });
  const tokensQuery = useInkadeTokens();
  const docsQuery = useInkadeDocuments({ limit: 300 });

  const spaces = spacesQuery.data ?? [];
  const tokens = useMemo(() => tokensQuery.data ?? [], [tokensQuery.data]);
  const activeTokens = useMemo(() => tokens.filter((tok) => tok.revokedAt === null), [tokens]);

  const availableTags = useMemo(() => {
    const set = new Set<string>();
    for (const d of docsQuery.data ?? []) {
      for (const tag of d.tags) set.add(tag);
    }
    return [...set].sort();
  }, [docsQuery.data]);

  const [createTokenOpen, setCreateTokenOpen] = useState(false);
  const [revealedToken, setRevealedToken] = useState<{ readonly rawToken: string; readonly name: string } | null>(null);
  const [editingToken, setEditingToken] = useState<ApiTokenRecord | null>(null);
  const [quickTokenId, setQuickTokenId] = useState("");

  const quickTargetToken = useMemo(
    () => activeTokens.find((tok) => tok.id === quickTokenId) ?? activeTokens[0] ?? null,
    [activeTokens, quickTokenId],
  );
  const quickTargetSummary = useMemo(
    () => (quickTargetToken ? deriveQuietGovernanceSummary(quickTargetToken.scope) : null),
    [quickTargetToken],
  );

  const createTokenMutation = useMutation({
    mutationFn: (vars: { readonly name: string; readonly scope: TokenScope }) =>
      getInkadeClient().tokens.create({ name: vars.name, scope: toMutableTokenScope(vars.scope) }),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.tokens() });
      setCreateTokenOpen(false);
      setRevealedToken({ rawToken: created.rawToken, name: created.token.name });
    },
    onError: (err) => inkadeNotifier.error(t("settings.tokenCreateFailed"), err),
  });

  const updateTokenMutation = useMutation({
    mutationFn: (vars: { readonly id: ApiTokenId; readonly scope: TokenScope }) =>
      getInkadeClient().tokens.update(vars.id, { scope: toMutableTokenScope(vars.scope) }),
    onSuccess: (updated) => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.tokens() });
      setEditingToken(null);
      inkadeNotifier.success(t("settings.tokenUpdated"), updated.name);
    },
    onError: (err) => inkadeNotifier.error(t("settings.tokenUpdateFailed"), err),
  });

  const revokeTokenMutation = useMutation({
    mutationFn: (id: ApiTokenId) => getInkadeClient().tokens.revoke(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.tokens() });
      inkadeNotifier.success(t("settings.tokenRevoked"));
    },
    onError: (err) => inkadeNotifier.error(t("settings.tokenRevokeFailed"), err),
  });

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        actions={
          <Button onClick={() => setCreateTokenOpen(true)} size="sm">
            <AddIcon />
            {t("settings.createToken")}
          </Button>
        }
        description={
          <>
            {t("settings.tokensDescPrefix")} <code className="font-mono">/mcp</code> {t("settings.tokensDescSuffix")}
          </>
        }
        title={t("settings.tokensTitle")}
      />

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 sm:px-5">
        <div className="flex min-w-0 items-center gap-3">
          <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-foreground">
            <ScissorsIcon className="size-4" />
          </span>
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-sm font-medium text-foreground">{t("clipper.extensionTitle")}</span>
            <span className="text-xs text-muted-foreground">{t("clipper.webPairSettingsHint")}</span>
          </div>
        </div>
        <Button onClick={() => void navigate({ to: "/clipper/pair" })} size="sm" variant="outline">
          <ScissorsIcon className="size-3.5" />
          <span>{t("clipper.webPairSettingsCta")}</span>
        </Button>
      </div>

      {quickTargetToken && quickTargetSummary ? (
        <div className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <h2 className="text-sm font-semibold text-foreground">{t("settings.tokensAutonomySectionTitle")}</h2>
              <p className="text-xs text-muted-foreground">{t("settings.tokensAutonomySectionDesc")}</p>
            </div>
            <div className="flex items-center gap-2">
              <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">{t("settings.tokensAutonomyTargetLabel")}</span>
              <Select onValueChange={(val) => setQuickTokenId(val ?? "")} value={quickTargetToken.id}>
                <SelectTrigger className="w-52" size="sm">
                  <SelectValue>{quickTargetToken.name}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {activeTokens.map((tok) => (
                    <SelectItem key={tok.id} value={tok.id}>{tok.name}</SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          </div>

          <AutonomyDial
            disabled={updateTokenMutation.isPending}
            onChange={(mode: ExecutionMode) =>
              updateTokenMutation.mutate({
                id: quickTargetToken.id,
                scope: { ...quickTargetToken.scope, ...quietModeToScopePatch(mode) },
              })
            }
            summary={quickTargetSummary}
            value={quickTargetSummary.mode}
            variant="embedded"
          />
        </div>
      ) : null}

      <TokenListGroup
        isPending={tokensQuery.isPending}
        onEditScope={setEditingToken}
        spaces={spaces}
        tokens={tokens}
      />

      {tokens.length > 0 ? (
        <DangerZone description={t("settings.revokeTokenZoneDesc")}>
          {activeTokens.length === 0 ? (
            <div className="px-4 py-3 text-xs text-muted-foreground sm:px-5">{t("settings.noActiveTokensToRevoke")}</div>
          ) : (
            activeTokens.map((tok) => (
              <SettingRow
                description={
                  <span className="font-mono">
                    {`${tok.tokenPrefix}… · ${getPermissionLabel(tok.scope.permission, t)}`}
                  </span>
                }
                key={tok.id}
                title={tok.name}
              >
                <HoldConfirmButton
                  disabled={revokeTokenMutation.isPending}
                  holdingLabel={t("settings.holdingToRevoke")}
                  onConfirm={() => revokeTokenMutation.mutate(tok.id)}
                  size="sm"
                >
                  {t("settings.holdToRevokeToken")}
                </HoldConfirmButton>
              </SettingRow>
            ))
          )}
        </DangerZone>
      ) : null}

      <CreateTokenDialog
        availableTags={availableTags}
        onCreate={(payload) => createTokenMutation.mutate(payload)}
        onOpenChange={setCreateTokenOpen}
        open={createTokenOpen}
        pending={createTokenMutation.isPending}
        spaces={spaces}
      />

      <TokenRevealDialog onClose={() => setRevealedToken(null)} revealedToken={revealedToken} />

      <EditScopeDialog
        availableTags={availableTags}
        editingToken={editingToken}
        onClose={() => setEditingToken(null)}
        onSave={(id, scope) => updateTokenMutation.mutate({ id, scope })}
        pending={updateTokenMutation.isPending}
        spaces={spaces}
      />
    </div>
  );
}
