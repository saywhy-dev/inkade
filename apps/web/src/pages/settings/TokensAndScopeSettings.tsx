import { EXECUTION_MODES, type ExecutionMode } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  ConfirmActionDialog,
  SettingRow,
  SettingsDisclosure,
  SettingsGroup,
  SettingsSectionHeader,
} from "@inkade/ui";
import { ArrowRightIcon, PlusIcon } from "@inkade/ui/icons";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { useCallback } from "react";
import { MatchTester } from "./scope-rules/MatchTester.tsx";
import { ScopeRuleFormDialog } from "./scope-rules/ScopeRuleFormDialog.tsx";
import { ScopeRuleRowList } from "./scope-rules/ScopeRuleRowList.tsx";
import {
  useHighlightedSettingId,
  useSettingsDisclosureAutoExpand,
  useSettingsSearchRegistry,
} from "./settings-search-context.tsx";
import { CreateTokenDialog } from "./tokens/CreateTokenDialog.tsx";
import { EditScopeDialog } from "./tokens/EditScopeDialog.tsx";
import { toMutableTokenScope } from "./tokens/token-scope-utils.ts";
import { TokenListGroup } from "./tokens/TokenListGroup.tsx";
import { TokenRevealDialog } from "./tokens/TokenRevealDialog.tsx";
import type { SettingsSectionId } from "./types.ts";
import { useTokensAndScopeState } from "./useTokensAndScopeState.ts";

function TokensAndScopeDialogs({
  s,
}: {
  readonly s: ReturnType<typeof useTokensAndScopeState>;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      <CreateTokenDialog
        availableTags={s.availableTags}
        onCreate={(payload) =>
          s.createTokenMutation.mutate({ name: payload.name, scope: toMutableTokenScope(payload.scope) })
        }
        onOpenChange={(open) => s.patchUi({ createTokenOpen: open })}
        open={s.ui.createTokenOpen}
        pending={s.createTokenMutation.isPending}
        spaces={s.spaces}
      />
      <TokenRevealDialog onClose={() => s.patchUi({ revealedToken: null })} revealedToken={s.ui.revealedToken} />
      <EditScopeDialog
        availableTags={s.availableTags}
        editingToken={s.ui.editingToken}
        onClose={() => s.patchUi({ editingToken: null })}
        onSave={(id, scope) => s.updateTokenMutation.mutate({ id, scope })}
        pending={s.updateTokenMutation.isPending}
        spaces={s.spaces}
      />
      <ScopeRuleFormDialog
        activeSpaces={s.activeSpaces}
        editingRule={s.ui.editingRule}
        onOpenChange={(open) => s.patchUi({ ruleDialogOpen: open })}
        onSubmit={(payload) => s.saveRuleMutation.mutate(payload)}
        open={s.ui.ruleDialogOpen}
        pending={s.saveRuleMutation.isPending}
      />
      <ConfirmActionDialog
        confirmLabel={t("settings.confirmRevoke")}
        description={t("settings.revokeTokenConfirmDesc")}
        destructive
        onConfirm={() => {
          if (s.ui.confirmRevokeToken) s.revokeTokenMutation.mutate(s.ui.confirmRevokeToken.id);
        }}
        onOpenChange={(open) => {
          if (!open) s.patchUi({ confirmRevokeToken: null });
        }}
        open={Boolean(s.ui.confirmRevokeToken)}
        pending={s.revokeTokenMutation.isPending}
        title={t("settings.revokeTokenConfirmTitle", { name: s.ui.confirmRevokeToken?.name ?? "" })}
      />
      <ConfirmActionDialog
        confirmLabel={t("common.delete")}
        description={t("settings.deleteRuleConfirmDesc", {
          pattern: s.ui.confirmDeleteRule?.pattern ?? "",
        })}
        destructive
        onConfirm={() => {
          if (s.ui.confirmDeleteRule) s.deleteRuleMutation.mutate(s.ui.confirmDeleteRule.id);
        }}
        onOpenChange={(open) => {
          if (!open) s.patchUi({ confirmDeleteRule: null });
        }}
        open={Boolean(s.ui.confirmDeleteRule)}
        pending={s.deleteRuleMutation.isPending}
        title={t("settings.deleteRuleConfirmTitle")}
      />
    </>
  );
}

const SCOPE_MATCHER_SETTING_IDS = ["scope-matcher"] as const;

function resolveAutonomyModeLabel(
  mode: ExecutionMode,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  switch (mode) {
    case EXECUTION_MODES.byKey.Autonomous:
      return t("settings.autonomyStopAuto");
    case EXECUTION_MODES.byKey.SandboxOnly:
      return t("settings.autonomyStopDraft");
    case EXECUTION_MODES.byKey.ReadOnly:
      return t("settings.autonomyStopAsk");
  }
}

function QuickAutonomySummaryGroup({
  s,
  highlightedSettingId,
  registry,
  onOpenIntegrations,
}: {
  readonly s: ReturnType<typeof useTokensAndScopeState>;
  readonly highlightedSettingId: string | null;
  readonly registry: ReturnType<typeof useSettingsSearchRegistry>;
  readonly onOpenIntegrations: () => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const token = s.quickTargetToken;
  const summary = s.quickTargetSummary;
  if (!token || !summary) return null;
  const modeLabel = resolveAutonomyModeLabel(summary.mode, t);

  return (
    <SettingsGroup
      description={t("settings.tokensAutonomySectionDesc")}
      title={t("settings.tokensAutonomySectionTitle")}
    >
      <div ref={(el) => registry?.registerSettingAnchor("scope-autonomy", el)}>
        <SettingRow
          badge={
            <Badge data-testid="tokens-scope-autonomy-mode-badge" size="sm" variant="secondary">
              {t("settings.tokensAutonomySummaryStatus", { mode: modeLabel })}
            </Badge>
          }
          description={t("settings.integrationsBackLinkHint")}
          highlighted={highlightedSettingId === "scope-autonomy"}
          settingId="scope-autonomy"
          title={token.name}
        >
          <Button
            data-testid="tokens-scope-open-autonomy"
            onClick={onOpenIntegrations}
            size="sm"
            type="button"
            variant="outline"
          >
            <span>{t("settings.tokensAutonomyOpenIntegrationsAction")}</span>
            <ArrowRightIcon className="size-3.5" />
          </Button>
        </SettingRow>
      </div>
    </SettingsGroup>
  );
}

export interface TokensAndScopeSettingsProps {
  readonly onNavigateSection?: ((section: SettingsSectionId) => void) | undefined;
}

export function TokensAndScopeSettings({
  onNavigateSection,
}: TokensAndScopeSettingsProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  const s = useTokensAndScopeState();
  const highlightedSettingId = useHighlightedSettingId();
  const registry = useSettingsSearchRegistry();
  const expandScopeMatcher = useCallback(() => s.patchUi({ matcherOpen: true }), [s]);

  useSettingsDisclosureAutoExpand(SCOPE_MATCHER_SETTING_IDS, expandScopeMatcher);

  const openIntegrations = (): void => {
    if (onNavigateSection) {
      onNavigateSection("integrations");
      return;
    }
    void navigate({ to: "/settings/$section", params: { section: "integrations" } });
  };

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        description={t("settings.sectionTokensScopeDesc")}
        title={t("settings.sectionTokensScopeLabel")}
      />

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-muted/25 px-3.5 py-2.5 text-xs">
        <span className="text-muted-foreground">{t("settings.integrationsBackLinkHint")}</span>
        <Button
          data-testid="tokens-scope-open-integrations"
          onClick={openIntegrations}
          size="xs"
          type="button"
          variant="outline"
        >
          {t("settings.openIntegrationsBtn")}
        </Button>
      </div>

      <TokenListGroup
        action={
          s.canAdminTokens ? (
            <Button onClick={() => s.patchUi({ createTokenOpen: true })} size="sm">
              <PlusIcon />
              {t("settings.createToken")}
            </Button>
          ) : undefined
        }
        canManage={s.canAdminTokens}
        description={t("settings.sectionTokensDesc")}
        error={s.tokensErrorObj}
        isError={s.tokensError}
        isPending={s.tokensPending}
        onEditScope={(tok) => s.patchUi({ editingToken: tok })}
        onRequestRevoke={(tok) => s.patchUi({ confirmRevokeToken: tok })}
        onRetry={s.refetchTokens}
        spaces={s.spaces}
        title={t("settings.tokensTitle")}
        tokens={s.tokens}
      />

      <QuickAutonomySummaryGroup
        highlightedSettingId={highlightedSettingId}
        onOpenIntegrations={openIntegrations}
        registry={registry}
        s={s}
      />

      <ScopeRuleRowList
        action={
          s.canAdminTokens ? (
            <Button
              onClick={() => s.patchUi({ editingRule: null, ruleDialogOpen: true })}
              size="sm"
              variant="outline"
            >
              <PlusIcon />
              {t("settings.createRule")}
            </Button>
          ) : undefined
        }
        canManage={s.canAdminTokens}
        description={t("settings.rulesDesc")}
        error={s.rulesErrorObj}
        isError={s.rulesError}
        isPending={s.rulesPending}
        matchedRuleIds={s.matchedRuleIds}
        onEdit={(rule) => s.patchUi({ editingRule: rule, ruleDialogOpen: true })}
        onRequestDelete={(rule) => s.patchUi({ confirmDeleteRule: rule })}
        onRetry={s.refetchRules}
        rules={s.rules}
        spaceById={s.spaceById}
        title={t("settings.rulesTitle")}
      />

      <div
        className="rounded-[var(--radius-panel)]"
        data-setting-id="scope-matcher"
        ref={(el) => registry?.registerSettingAnchor("scope-matcher", el)}
      >
        <SettingsDisclosure
          description={t("settings.liveMatcherDesc")}
          onOpenChange={(open) => s.patchUi({ matcherOpen: open })}
          open={s.ui.matcherOpen}
          title={t("settings.scopeMatcherToggle")}
        >
          {s.ui.matcherOpen ? (
            <MatchTester
              matchedRules={s.matchedRules}
              onTestInputChange={(testInput) => s.patchUi({ testInput })}
              spaceById={s.spaceById}
              spaces={s.spaces}
              testInput={s.ui.testInput}
              tokens={s.activeTokens}
            />
          ) : null}
        </SettingsDisclosure>
      </div>

      <TokensAndScopeDialogs s={s} />
    </div>
  );
}
