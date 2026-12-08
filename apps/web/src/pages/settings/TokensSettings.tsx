import {
  type ApiTokenId,
  type ApiTokenRecord,
  deriveQuietGovernanceSummary,
  type ExecutionMode,
  type QuietGovernanceSummary,
  quietModeToScopePatch,
  type TokenScope,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import {
  useCreateTokenMutation,
  useInkadeDocuments,
  useInkadeMutation,
  useInkadeSpaces,
  useInkadeTokens,
  useRevokeTokenMutation,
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
import { PlusIcon, ScissorsIcon } from "@inkade/ui/icons";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { useMemo, useState } from "react";
import { AutonomyDial } from "../../features/agents/AutonomyDial.tsx";
import { getPermissionLabel } from "../../features/shell/document-kind-ui-registry.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { CreateTokenDialog } from "./tokens/CreateTokenDialog.tsx";
import { EditScopeDialog } from "./tokens/EditScopeDialog.tsx";
import { toMutableTokenScope } from "./tokens/token-scope-utils.ts";
import { TokenListGroup } from "./tokens/TokenListGroup.tsx";
import { TokenRevealDialog } from "./tokens/TokenRevealDialog.tsx";

interface TokenAutonomyCardProps {
  readonly activeTokens: readonly ApiTokenRecord[];
  readonly targetToken: ApiTokenRecord;
  readonly summary: QuietGovernanceSummary;
  readonly pending: boolean;
  readonly onSelectToken: (id: string) => void;
  readonly onModeChange: (token: ApiTokenRecord, mode: ExecutionMode) => void;
}

function TokenAutonomyCard({
  activeTokens,
  targetToken,
  summary,
  pending,
  onSelectToken,
  onModeChange,
}: TokenAutonomyCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <h2 className="text-sm font-semibold text-foreground">{t("settings.tokensAutonomySectionTitle")}</h2>
          <p className="text-xs text-muted-foreground">{t("settings.tokensAutonomySectionDesc")}</p>
        </div>
        <div className="flex items-center gap-2">
          <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">
            {t("settings.tokensAutonomyTargetLabel")}
          </span>
          <Select onValueChange={(val) => onSelectToken(val ?? "")} value={targetToken.id}>
            <SelectTrigger className="w-52" size="sm">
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
        </div>
      </div>

      <AutonomyDial
        disabled={pending}
        onChange={(mode: ExecutionMode) => onModeChange(targetToken, mode)}
        summary={summary}
        value={summary.mode}
        variant="embedded"
      />
    </div>
  );
}

interface TokenRevokeDangerZoneProps {
  readonly activeTokens: readonly ApiTokenRecord[];
  readonly pending: boolean;
  readonly onRevoke: (id: ApiTokenId) => void;
}

function TokenRevokeDangerZone({
  activeTokens,
  pending,
  onRevoke,
}: TokenRevokeDangerZoneProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <DangerZone description={t("settings.revokeTokenZoneDesc")}>
      {activeTokens.length === 0 ? (
        <div className="px-4 py-3 text-xs text-muted-foreground sm:px-5">
          {t("settings.noActiveTokensToRevoke")}
        </div>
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
              disabled={pending}
              holdingLabel={t("settings.holdingToRevoke")}
              onConfirm={() => onRevoke(tok.id)}
              size="sm"
            >
              {t("settings.holdToRevokeToken")}
            </HoldConfirmButton>
          </SettingRow>
        ))
      )}
    </DangerZone>
  );
}

function useTokenSettingsMutations(
  onCreated: (revealed: { readonly rawToken: string; readonly name: string }) => void,
  onUpdated: () => void,
) {
  const { t } = useInkadeTranslation();

  const createTokenMutation = useCreateTokenMutation({
    onSuccess: (created) => onCreated({ rawToken: created.rawToken, name: created.token.name }),
    onError: (err) => inkadeNotifier.error(t("settings.tokenCreateFailed"), err),
  });

  const updateTokenMutation = useInkadeMutation(
    {
      mutationFn: (client, vars: { readonly id: ApiTokenId; readonly scope: TokenScope }) =>
        client.tokens.update(vars.id, { scope: toMutableTokenScope(vars.scope) }),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.tokenChanged(queryClient),
    },
    {
      onSuccess: (updated) => {
        onUpdated();
        inkadeNotifier.success(t("settings.tokenUpdated"), updated.name);
      },
      onError: (err) => inkadeNotifier.error(t("settings.tokenUpdateFailed"), err),
    },
  );

  const revokeTokenMutation = useRevokeTokenMutation({
    onSuccess: () => inkadeNotifier.success(t("settings.tokenRevoked")),
    onError: (err) => inkadeNotifier.error(t("settings.tokenRevokeFailed"), err),
  });

  return { createTokenMutation, updateTokenMutation, revokeTokenMutation };
}

function TokensClipperBanner({
  onOpenPair,
}: {
  readonly onOpenPair: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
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
      <Button onClick={onOpenPair} size="sm" variant="outline">
        <ScissorsIcon className="size-3.5" />
        <span>{t("clipper.webPairSettingsCta")}</span>
      </Button>
    </div>
  );
}

export function TokensSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();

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

  const { createTokenMutation, updateTokenMutation, revokeTokenMutation } =
    useTokenSettingsMutations(
      (revealed) => {
        setCreateTokenOpen(false);
        setRevealedToken(revealed);
      },
      () => setEditingToken(null),
    );

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        actions={
          <Button onClick={() => setCreateTokenOpen(true)} size="sm">
            <PlusIcon />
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

      <TokensClipperBanner onOpenPair={() => void navigate({ to: "/clipper/pair" })} />

      {quickTargetToken && quickTargetSummary ? (
        <TokenAutonomyCard
          activeTokens={activeTokens}
          onModeChange={(tok, mode) =>
            updateTokenMutation.mutate({ id: tok.id, scope: { ...tok.scope, ...quietModeToScopePatch(mode) } })
          }
          onSelectToken={setQuickTokenId}
          pending={updateTokenMutation.isPending}
          summary={quickTargetSummary}
          targetToken={quickTargetToken}
        />
      ) : null}

      <TokenListGroup isPending={tokensQuery.isPending} onEditScope={setEditingToken} spaces={spaces} tokens={tokens} />

      {tokens.length > 0 ? (
        <TokenRevokeDangerZone
          activeTokens={activeTokens}
          onRevoke={(id) => revokeTokenMutation.mutate(id)}
          pending={revokeTokenMutation.isPending}
        />
      ) : null}

      <CreateTokenDialog
        availableTags={availableTags}
        onCreate={(payload) =>
          createTokenMutation.mutate({ name: payload.name, scope: toMutableTokenScope(payload.scope) })
        }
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
