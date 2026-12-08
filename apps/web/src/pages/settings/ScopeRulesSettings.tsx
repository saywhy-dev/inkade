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
import { inkadeInvalidations, inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeMutation,
  useInkadeScopeRules,
  useInkadeSpaces,
  useInkadeTokens,
  useInkadeWhoami,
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
import { PlusIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { AutonomyDial } from "../../features/agents/AutonomyDial.tsx";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { MatchTester } from "./scope-rules/MatchTester.tsx";
import {
  type RuleFormSubmitPayload,
  ScopeRuleFormDialog,
} from "./scope-rules/ScopeRuleFormDialog.tsx";
import { ScopeRuleRowList } from "./scope-rules/ScopeRuleRowList.tsx";
import { useHighlightedSettingId } from "./settings-search-context.tsx";
import { toMutableTokenScope } from "./tokens/token-scope-utils.ts";

function useScopeRuleMutations(
  editingRule: ProjectScopeRule | null,
  onRuleSaved: () => void,
  onRuleDeleted: () => void,
) {
  const { t } = useInkadeTranslation();

  const updateTokenAutonomyMutation = useInkadeMutation(
    {
      mutationFn: (client, vars: { readonly id: ApiTokenId; readonly scope: TokenScope }) =>
        client.tokens.update(vars.id, {
          scope: { ...toMutableTokenScope(vars.scope), denyHardDelete: true },
        }),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.tokenChanged(queryClient),
    },
    {
      onSuccess: (updated) => inkadeNotifier.success(t("settings.tokenUpdated"), updated.name),
      onError: (err) => inkadeNotifier.error(t("settings.tokenUpdateFailed"), err),
    },
  );

  const saveRuleMutation = useInkadeMutation(
    {
      mutationFn: (client, payload: RuleFormSubmitPayload) =>
        editingRule ? client.scopeRules.update(editingRule.id, payload) : client.scopeRules.create(payload),
      onSuccessInvalidate: ({ queryClient }) => [
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.scopeRules() }),
      ],
    },
    {
      onSuccess: () => {
        onRuleSaved();
        inkadeNotifier.success(editingRule ? t("settings.ruleUpdated") : t("settings.ruleCreated"));
      },
      onError: (err) => inkadeNotifier.error(t("settings.ruleSaveFailed"), err),
    },
  );

  const deleteRuleMutation = useInkadeMutation(
    {
      mutationFn: (client, id: ProjectRuleId) => client.scopeRules.delete(id),
      onSuccessInvalidate: ({ queryClient }) => [
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.scopeRules() }),
      ],
    },
    {
      onSuccess: () => {
        onRuleDeleted();
        inkadeNotifier.success(t("settings.ruleDeleted"));
      },
      onError: (err) => inkadeNotifier.error(t("settings.ruleDeleteFailed"), err),
    },
  );

  return { updateTokenAutonomyMutation, saveRuleMutation, deleteRuleMutation };
}

interface ScopeRuleDeleteDangerZoneProps {
  readonly rules: readonly ProjectScopeRule[];
  readonly selectedRuleId: ProjectRuleId | null;
  readonly onSelectRule: (id: ProjectRuleId | null) => void;
  readonly onConfirmDelete: (id: ProjectRuleId) => void;
  readonly pending: boolean;
}

function ScopeRuleDeleteDangerZone({
  rules,
  selectedRuleId,
  onSelectRule,
  onConfirmDelete,
  pending,
}: ScopeRuleDeleteDangerZoneProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const ruleOptions = useMemo(
    () => rules.map((r) => ({ value: r.id, label: `${r.matchType}: ${r.pattern}` })),
    [rules],
  );

  return (
    <DangerZone>
      <SettingRow description={t("settings.deleteRuleZoneDesc")} title={t("settings.deleteRuleZoneTitle")}>
        <div className="flex flex-wrap items-center gap-2">
          <OptionalSelect<ProjectRuleId>
            className="w-52"
            emptyLabel={t("settings.selectRuleToDelete")}
            onValueChange={onSelectRule}
            options={ruleOptions}
            size="sm"
            value={selectedRuleId}
          />
          <HoldConfirmButton
            disabled={selectedRuleId === null || pending}
            holdingLabel={t("settings.holdingToDeleteRule")}
            onConfirm={() => {
              if (selectedRuleId) onConfirmDelete(selectedRuleId);
            }}
            size="sm"
          >
            {t("settings.holdToDeleteRule")}
          </HoldConfirmButton>
        </div>
      </SettingRow>
    </DangerZone>
  );
}

const FALLBACK_SCOPE: TokenScope = {
  permission: "append",
  spaceIds: "*",
  includeDescendants: true,
  denyHardDelete: true,
};

export function ScopeRulesSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();

  const spacesQuery = useInkadeSpaces({ includeArchived: true });
  const rulesQuery = useInkadeScopeRules();
  const whoamiQuery = useInkadeWhoami();
  const tokensQuery = useInkadeTokens();

  const [ruleDialogOpen, setRuleDialogOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<ProjectScopeRule | null>(null);
  const [testInput, setTestInput] = useState("");
  const [selectedDeleteRuleId, setSelectedDeleteRuleId] = useState<ProjectRuleId | null>(null);

  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const activeSpaces = useMemo(() => spaces.filter((s) => s.archivedAt === null), [spaces]);
  const spaceById = useMemo(() => new Map(spaces.map((s) => [s.id, s])), [spaces]);
  const rules = useMemo(() => rulesQuery.data ?? [], [rulesQuery.data]);
  const primaryActiveToken = useMemo(
    () => (tokensQuery.data ?? []).find((tok) => tok.revokedAt === null) ?? null,
    [tokensQuery.data],
  );
  const effectiveScope: TokenScope = primaryActiveToken?.scope ?? whoamiQuery.data?.scope ?? FALLBACK_SCOPE;
  const effectiveSummary = useMemo(() => deriveQuietGovernanceSummary(effectiveScope), [effectiveScope]);
  const matchedRules = useMemo(() => matchProjectScopeRules(testInput, rules), [rules, testInput]);
  const matchedRuleIds = useMemo(() => new Set<string>(matchedRules.map((m) => m.rule.id)), [matchedRules]);

  const { updateTokenAutonomyMutation, saveRuleMutation, deleteRuleMutation } = useScopeRuleMutations(
    editingRule,
    () => setRuleDialogOpen(false),
    () => setSelectedDeleteRuleId(null),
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
            <PlusIcon />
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

        <MatchTester matchedRules={matchedRules} onTestInputChange={setTestInput} spaceById={spaceById} testInput={testInput} />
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
        <ScopeRuleDeleteDangerZone
          onConfirmDelete={(id) => deleteRuleMutation.mutate(id)}
          onSelectRule={setSelectedDeleteRuleId}
          pending={deleteRuleMutation.isPending}
          rules={rules}
          selectedRuleId={selectedDeleteRuleId}
        />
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
