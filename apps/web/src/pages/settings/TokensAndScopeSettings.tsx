import {
  type ExecutionMode,
  quietModeToScopePatch,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  ConfirmActionDialog,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SettingRow,
  SettingsDisclosure,
  SettingsGroup,
  SettingsSectionHeader,
} from "@inkade/ui";
import { PlusIcon } from "@inkade/ui/icons";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { useCallback } from "react";
import { AutonomyDial } from "../../features/agents/AutonomyDial.tsx";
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

function QuickAutonomyGroup({
  s,
  highlightedSettingId,
  registry,
}: {
  readonly s: ReturnType<typeof useTokensAndScopeState>;
  readonly highlightedSettingId: string | null;
  readonly registry: ReturnType<typeof useSettingsSearchRegistry>;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const token = s.quickTargetToken;
  const summary = s.quickTargetSummary;
  if (!token || !summary) return null;

  return (
    <div className="[&>section>div:first-child]:flex-col [&>section>div:first-child]:items-stretch [&>section>div:first-child]:gap-2.5 sm:[&>section>div:first-child]:flex-row sm:[&>section>div:first-child]:items-end sm:[&>section>div:first-child]:justify-between sm:[&>section>div:first-child]:gap-3">
      <SettingsGroup
        action={
          <Select
            onValueChange={(val) => s.patchUi({ quickTokenId: val ?? "" })}
            value={token.id}
          >
            <SelectTrigger aria-label={t("settings.tokensAutonomyTargetLabel")} className="w-full sm:w-56 sm:min-w-48" size="sm">
              <SelectValue>{token.name}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {s.activeTokens.map((tok) => (
                <SelectItem key={tok.id} value={tok.id}>{tok.name}</SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
        description={t("settings.tokensAutonomySectionDesc")}
        title={t("settings.tokensAutonomySectionTitle")}
      >
        <div ref={(el) => registry?.registerSettingAnchor("scope-autonomy", el)}>
          <SettingRow
            highlighted={highlightedSettingId === "scope-autonomy"}
            layout="vertical"
            settingId="scope-autonomy"
            title={token.name}
          >
            <AutonomyDial
              disabled={!s.canAdminTokens || s.updateTokenMutation.isPending}
              onChange={(mode: ExecutionMode) =>
                s.updateTokenMutation.mutate({
                  id: token.id,
                  scope: { ...token.scope, ...quietModeToScopePatch(mode) },
                })
              }
              readOnly={!s.canAdminTokens}
              summary={summary}
              value={summary.mode}
              variant="embedded"
            />
          </SettingRow>
        </div>
      </SettingsGroup>
    </div>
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

      <QuickAutonomyGroup highlightedSettingId={highlightedSettingId} registry={registry} s={s} />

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

      <SettingsDisclosure
        description={t("settings.liveMatcherDesc")}
        onOpenChange={(open) => s.patchUi({ matcherOpen: open })}
        open={s.ui.matcherOpen}
        settingId="scope-matcher"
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

      <TokensAndScopeDialogs s={s} />
    </div>
  );
}
