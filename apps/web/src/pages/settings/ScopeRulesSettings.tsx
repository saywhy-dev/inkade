import { matchProjectScopeRules } from "@inkade/ade-kit";
import {
  type ApiTokenId,
  deriveQuietGovernanceSummary,
  type ExecutionMode,
  type ProjectRuleId,
  type ProjectScopeRule,
  quietModeToScopePatch,
  type TokenScope,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  inkadeQueries,
  useInkadeClient,
  useInkadeScopeRules,
  useInkadeSpaces,
} from "@inkade/sdk/react";
import {
  Button,
  DangerZone,
  HoldConfirmButton,
  OptionalSelect,
  SettingRow,
  SettingsGroup,
  SettingsSectionHeader,
} from "@inkade/ui";
import { AddIcon } from "@solar-icons/react/linear/add";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useMemo, useState } from "react";
import { AutonomyDial } from "../../features/agents/AutonomyDial.tsx";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { getInkadeClient } from "../../lib/api.ts";
import { MatchTester } from "./scope-rules/MatchTester.tsx";
import {
  type RuleFormSubmitPayload,
  ScopeRuleFormDialog,
} from "./scope-rules/ScopeRuleFormDialog.tsx";
import { ScopeRuleRowList } from "./scope-rules/ScopeRuleRowList.tsx";
import { useHighlightedSettingId } from "./settings-search-context.tsx";

export function ScopeRulesSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const client = useInkadeClient();
  const queryClient = useQueryClient();

  const spacesQuery = useInkadeSpaces({ includeArchived: true });
  const rulesQuery = useInkadeScopeRules();

  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const activeSpaces = useMemo(() => spaces.filter((s) => s.archivedAt === null), [spaces]);
  const spaceById = useMemo(() => new Map(spaces.map((s) => [s.id, s])), [spaces]);

  const [ruleDialogOpen, setRuleDialogOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<ProjectScopeRule | null>(null);
  const [testInput, setTestInput] = useState("");
  const [selectedDeleteRuleId, setSelectedDeleteRuleId] = useState<ProjectRuleId | null>(null);

  const whoamiQuery = useQuery({ ...inkadeQueries.whoami(client), retry: false });
  const tokensQuery = useQuery({ ...inkadeQueries.tokens(client), retry: false });

  const rules = useMemo(() => rulesQuery.data ?? [], [rulesQuery.data]);
  const primaryActiveToken = useMemo(
    () => (tokensQuery.data ?? []).find((tok) => tok.revokedAt === null) ?? null,
    [tokensQuery.data],
  );

  const effectiveScope: TokenScope = useMemo(
    () =>
      primaryActiveToken?.scope ??
      whoamiQuery.data?.scope ?? {
        permission: "append",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: true,
      },
    [primaryActiveToken?.scope, whoamiQuery.data?.scope],
  );
  const effectiveSummary = useMemo(() => deriveQuietGovernanceSummary(effectiveScope), [effectiveScope]);

  const updateTokenAutonomyMutation = useMutation({
    mutationFn: (vars: { readonly id: ApiTokenId; readonly scope: TokenScope }) =>
      getInkadeClient().tokens.update(vars.id, {
        scope: {
          permission: vars.scope.permission,
          spaceIds: vars.scope.spaceIds === "*" ? "*" : [...vars.scope.spaceIds],
          includeDescendants: vars.scope.includeDescendants,
          denyHardDelete: true,
          ...(vars.scope.tagAllowlist ? { tagAllowlist: [...vars.scope.tagAllowlist] } : {}),
          ...(vars.scope.allowedKinds ? { allowedKinds: [...vars.scope.allowedKinds] } : {}),
        },
      }),
    onSuccess: (updated) => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.tokens() });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.whoami() });
      inkadeNotifier.success(t("settings.tokenUpdated"), updated.name);
    },
    onError: (err) => inkadeNotifier.error(t("settings.tokenUpdateFailed"), err),
  });

  const matchedRules = useMemo(() => matchProjectScopeRules(testInput, rules), [rules, testInput]);
  const matchedRuleIds = useMemo(
    () => new Set<string>(matchedRules.map((m) => m.rule.id)),
    [matchedRules],
  );

  const saveRuleMutation = useMutation({
    mutationFn: async (payload: RuleFormSubmitPayload) => {
      if (editingRule) return getInkadeClient().scopeRules.update(editingRule.id, payload);
      return getInkadeClient().scopeRules.create(payload);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.scopeRules() });
      setRuleDialogOpen(false);
      inkadeNotifier.success(editingRule ? t("settings.ruleUpdated") : t("settings.ruleCreated"));
    },
    onError: (err) => inkadeNotifier.error(t("settings.ruleSaveFailed"), err),
  });

  const deleteRuleMutation = useMutation({
    mutationFn: (id: ProjectRuleId) => getInkadeClient().scopeRules.delete(id),
    onSuccess: () => {
      setSelectedDeleteRuleId(null);
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.scopeRules() });
      inkadeNotifier.success(t("settings.ruleDeleted"));
    },
    onError: (err) => inkadeNotifier.error(t("settings.ruleDeleteFailed"), err),
  });

  const ruleOptions = useMemo(
    () => rules.map((r) => ({ value: r.id, label: `${r.matchType}: ${r.pattern}` })),
    [rules],
  );

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        actions={
          <Button
            onClick={() => {
              setEditingRule(null);
              setRuleDialogOpen(true);
            }}
            size="sm"
          >
            <AddIcon />
            {t("settings.createRule")}
          </Button>
        }
        description={t("settings.rulesDesc")}
        title={t("settings.rulesTitle")}
      />

      <SettingsGroup>
        <SettingRow
          description={t("settings.scopePolicyPreviewDesc")}
          highlighted={highlightedSettingId === "scope-autonomy"}
          layout="vertical"
          settingId="scope-autonomy"
          title={t("settings.scopePolicyPreviewTitle")}
        >
          <AutonomyDial
            disabled={updateTokenAutonomyMutation.isPending}
            onChange={
              primaryActiveToken
                ? (mode: ExecutionMode) =>
                    updateTokenAutonomyMutation.mutate({
                      id: primaryActiveToken.id,
                      scope: { ...primaryActiveToken.scope, ...quietModeToScopePatch(mode) },
                    })
                : undefined
            }
            readOnly={!primaryActiveToken}
            summary={effectiveSummary}
            value={effectiveSummary.mode}
            variant="embedded"
          />
        </SettingRow>

        <MatchTester
          matchedRules={matchedRules}
          onTestInputChange={setTestInput}
          spaceById={spaceById}
          testInput={testInput}
        />
      </SettingsGroup>

      <ScopeRuleRowList
        isPending={rulesQuery.isPending}
        matchedRuleIds={matchedRuleIds}
        onEdit={(rule) => {
          setEditingRule(rule);
          setRuleDialogOpen(true);
        }}
        rules={rules}
        spaceById={spaceById}
      />

      {rules.length > 0 ? (
        <DangerZone>
          <SettingRow description={t("settings.deleteRuleZoneDesc")} title={t("settings.deleteRuleZoneTitle")}>
            <div className="flex flex-wrap items-center gap-2">
              <OptionalSelect<ProjectRuleId>
                className="w-52"
                emptyLabel={t("settings.selectRuleToDelete")}
                onValueChange={setSelectedDeleteRuleId}
                options={ruleOptions}
                size="sm"
                value={selectedDeleteRuleId}
              />
              <HoldConfirmButton
                disabled={selectedDeleteRuleId === null || deleteRuleMutation.isPending}
                holdingLabel={t("settings.holdingToDeleteRule")}
                onConfirm={() => {
                  if (selectedDeleteRuleId) deleteRuleMutation.mutate(selectedDeleteRuleId);
                }}
                size="sm"
              >
                {t("settings.holdToDeleteRule")}
              </HoldConfirmButton>
            </div>
          </SettingRow>
        </DangerZone>
      ) : null}

      <ScopeRuleFormDialog
        activeSpaces={activeSpaces}
        editingRule={editingRule}
        onOpenChange={setRuleDialogOpen}
        onSubmit={(payload) => saveRuleMutation.mutate(payload)}
        open={ruleDialogOpen}
        pending={saveRuleMutation.isPending}
      />
    </div>
  );
}
