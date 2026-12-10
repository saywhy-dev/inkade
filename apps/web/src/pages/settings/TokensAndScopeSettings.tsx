import {
  type ExecutionMode,
  quietModeToScopePatch,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  ConfirmActionDialog,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SettingsGroup,
  SettingsSectionHeader,
} from "@inkade/ui";
import { ChevronDownIcon, PlusIcon, SearchIcon } from "@inkade/ui/icons";
import type React from "react";
import { AutonomyDial } from "../../features/agents/AutonomyDial.tsx";
import { MatchTester } from "./scope-rules/MatchTester.tsx";
import { ScopeRuleFormDialog } from "./scope-rules/ScopeRuleFormDialog.tsx";
import { ScopeRuleRowList } from "./scope-rules/ScopeRuleRowList.tsx";
import { CreateTokenDialog } from "./tokens/CreateTokenDialog.tsx";
import { EditScopeDialog } from "./tokens/EditScopeDialog.tsx";
import { toMutableTokenScope } from "./tokens/token-scope-utils.ts";
import { TokenListGroup } from "./tokens/TokenListGroup.tsx";
import { TokenRevealDialog } from "./tokens/TokenRevealDialog.tsx";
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

export function TokensAndScopeSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const s = useTokensAndScopeState();

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        actions={
          <Button onClick={() => s.patchUi({ createTokenOpen: true })} size="sm">
            <PlusIcon />
            {t("settings.createToken")}
          </Button>
        }
        description={t("settings.sectionTokensScopeDesc")}
        title={t("settings.sectionTokensScopeLabel")}
      />

      {s.quickTargetToken && s.quickTargetSummary ? (
        <div className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 sm:p-5" data-setting-id="scope-autonomy">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <h2 className="text-sm font-semibold text-foreground">{t("settings.tokensAutonomySectionTitle")}</h2>
              <p className="text-xs text-muted-foreground">{t("settings.tokensAutonomySectionDesc")}</p>
            </div>
            <Select onValueChange={(val) => s.patchUi({ quickTokenId: val ?? "" })} value={s.quickTargetToken.id}>
              <SelectTrigger aria-label={t("settings.tokensAutonomyTargetLabel")} className="w-48" size="sm">
                <SelectValue>{s.quickTargetToken.name}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {s.activeTokens.map((tok) => (
                  <SelectItem key={tok.id} value={tok.id}>{tok.name}</SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          <AutonomyDial
            disabled={s.updateTokenMutation.isPending}
            onChange={(mode: ExecutionMode) =>
              s.quickTargetToken &&
              s.updateTokenMutation.mutate({
                id: s.quickTargetToken.id,
                scope: { ...s.quickTargetToken.scope, ...quietModeToScopePatch(mode) },
              })
            }
            summary={s.quickTargetSummary}
            value={s.quickTargetSummary.mode}
            variant="embedded"
          />
        </div>
      ) : null}

      <TokenListGroup
        isPending={s.tokensPending}
        onEditScope={(tok) => s.patchUi({ editingToken: tok })}
        onRequestRevoke={(tok) => s.patchUi({ confirmRevokeToken: tok })}
        spaces={s.spaces}
        tokens={s.tokens}
      />

      <div className="flex items-center justify-between gap-3 pt-2">
        <div className="space-y-0.5">
          <h2 className="text-sm font-semibold text-foreground">{t("settings.rulesTitle")}</h2>
          <p className="text-xs text-muted-foreground">{t("settings.rulesDesc")}</p>
        </div>
        <Button onClick={() => s.patchUi({ editingRule: null, ruleDialogOpen: true })} size="sm" variant="outline">
          <PlusIcon />
          {t("settings.createRule")}
        </Button>
      </div>

      <ScopeRuleRowList
        isPending={s.rulesPending}
        matchedRuleIds={s.matchedRuleIds}
        onEdit={(rule) => s.patchUi({ editingRule: rule, ruleDialogOpen: true })}
        onRequestDelete={(rule) => s.patchUi({ confirmDeleteRule: rule })}
        rules={s.rules}
        spaceById={s.spaceById}
      />

      <Collapsible onOpenChange={(open) => s.patchUi({ matcherOpen: open })} open={s.ui.matcherOpen}>
        <SettingsGroup>
          <CollapsibleTrigger
            render={
              <button className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left text-sm font-medium text-foreground transition-colors hover:bg-muted/40 sm:px-5" type="button" />
            }
          >
            <span className="inline-flex items-center gap-2">
              <SearchIcon className="size-4 text-muted-foreground" />
              <span>{t("settings.scopeMatcherToggle")}</span>
            </span>
            <ChevronDownIcon className={cn("size-4 text-muted-foreground transition-transform", s.ui.matcherOpen && "rotate-180")} />
          </CollapsibleTrigger>
          <CollapsibleContent className="border-t border-border/60">
            <MatchTester matchedRules={s.matchedRules} onTestInputChange={(testInput) => s.patchUi({ testInput })} spaceById={s.spaceById} testInput={s.ui.testInput} />
          </CollapsibleContent>
        </SettingsGroup>
      </Collapsible>

      <TokensAndScopeDialogs s={s} />
    </div>
  );
}
