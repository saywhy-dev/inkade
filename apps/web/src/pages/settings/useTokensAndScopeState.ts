import { matchProjectScopeRules } from "@inkade/ade-kit";
import {
  type ApiTokenId,
  type ApiTokenRecord,
  deriveQuietGovernanceSummary,
  type ProjectRuleId,
  type ProjectScopeRule,
  type TokenScope,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, inkadeQueryKeys } from "@inkade/sdk";
import {
  useCreateTokenMutation,
  useInkadeDocuments,
  useInkadeMutation,
  useInkadeScopeRules,
  useInkadeSpaces,
  useInkadeTokens,
  useRevokeTokenMutation,
  useSessionCapabilities,
} from "@inkade/client-runtime";
import { useMemo, useReducer } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import type { RuleFormSubmitPayload } from "./scope-rules/ScopeRuleFormDialog.tsx";
import { toMutableTokenScope } from "./tokens/token-scope-utils.ts";

interface TokensScopeUiState {
  readonly createTokenOpen: boolean;
  readonly revealedToken: { readonly rawToken: string; readonly name: string } | null;
  readonly editingToken: ApiTokenRecord | null;
  readonly confirmRevokeToken: ApiTokenRecord | null;
  readonly quickTokenId: string;
  readonly ruleDialogOpen: boolean;
  readonly editingRule: ProjectScopeRule | null;
  readonly confirmDeleteRule: ProjectScopeRule | null;
  readonly matcherOpen: boolean;
  readonly testInput: string;
}

const INITIAL_UI: TokensScopeUiState = {
  createTokenOpen: false,
  revealedToken: null,
  editingToken: null,
  confirmRevokeToken: null,
  quickTokenId: "",
  ruleDialogOpen: false,
  editingRule: null,
  confirmDeleteRule: null,
  matcherOpen: false,
  testInput: "",
};

function uiReducer(
  state: TokensScopeUiState,
  patch: Partial<TokensScopeUiState>,
): TokensScopeUiState {
  return { ...state, ...patch };
}

export function useTokensAndScopeState() {
  const { t } = useInkadeTranslation();
  const capabilities = useSessionCapabilities();
  const canAdminTokens = capabilities.canAdminTokens;
  const [ui, patchUi] = useReducer(uiReducer, INITIAL_UI);
  const spacesQuery = useInkadeSpaces({ includeArchived: true });
  const tokensQuery = useInkadeTokens();
  const rulesQuery = useInkadeScopeRules();
  const docsQuery = useInkadeDocuments({ limit: 300 });

  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const activeSpaces = useMemo(() => spaces.filter((s) => s.archivedAt === null), [spaces]);
  const spaceById = useMemo(() => new Map(spaces.map((s) => [s.id, s])), [spaces]);
  const tokens = useMemo(() => tokensQuery.data ?? [], [tokensQuery.data]);
  const activeTokens = useMemo(() => tokens.filter((tok) => tok.revokedAt === null), [tokens]);
  const rules = useMemo(() => rulesQuery.data ?? [], [rulesQuery.data]);
  const availableTags = useMemo(() => {
    const set = new Set<string>();
    for (const d of docsQuery.data ?? []) {
      for (const tag of d.tags) set.add(tag);
    }
    return [...set].sort();
  }, [docsQuery.data]);

  const quickTargetToken = useMemo(
    () => activeTokens.find((tok) => tok.id === ui.quickTokenId) ?? activeTokens[0] ?? null,
    [activeTokens, ui.quickTokenId],
  );
  const quickTargetSummary = useMemo(
    () => (quickTargetToken ? deriveQuietGovernanceSummary(quickTargetToken.scope) : null),
    [quickTargetToken],
  );
  const matchedRules = useMemo(() => matchProjectScopeRules(ui.testInput, rules), [rules, ui.testInput]);
  const matchedRuleIds = useMemo(() => new Set<string>(matchedRules.map((m) => m.rule.id)), [matchedRules]);

  const createTokenMutation = useCreateTokenMutation({
    onSuccess: (created) =>
      patchUi({ createTokenOpen: false, revealedToken: { rawToken: created.rawToken, name: created.token.name } }),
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
        patchUi({ editingToken: null });
        inkadeNotifier.success(t("settings.tokenUpdated"), updated.name);
      },
      onError: (err) => inkadeNotifier.error(t("settings.tokenUpdateFailed"), err),
    },
  );
  const revokeTokenMutation = useRevokeTokenMutation({
    onSuccess: () => {
      patchUi({ confirmRevokeToken: null });
      inkadeNotifier.success(t("settings.tokenRevoked"));
    },
    onError: (err) => inkadeNotifier.error(t("settings.tokenRevokeFailed"), err),
  });
  const saveRuleMutation = useInkadeMutation(
    {
      mutationFn: (client, payload: RuleFormSubmitPayload) =>
        ui.editingRule ? client.scopeRules.update(ui.editingRule.id, payload) : client.scopeRules.create(payload),
      onSuccessInvalidate: ({ queryClient }) => [
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.scopeRules() }),
      ],
    },
    {
      onSuccess: () => {
        patchUi({ ruleDialogOpen: false });
        inkadeNotifier.success(ui.editingRule ? t("settings.ruleUpdated") : t("settings.ruleCreated"));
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
        patchUi({ confirmDeleteRule: null });
        inkadeNotifier.success(t("settings.ruleDeleted"));
      },
      onError: (err) => inkadeNotifier.error(t("settings.ruleDeleteFailed"), err),
    },
  );

  return {
    ui, patchUi, spaces, activeSpaces, spaceById, tokens, activeTokens, rules, availableTags,
    canAdminTokens,
    tokensPending: tokensQuery.isPending,
    tokensError: tokensQuery.isError,
    tokensErrorObj: tokensQuery.error,
    refetchTokens: () => void tokensQuery.refetch(),
    rulesPending: rulesQuery.isPending,
    rulesError: rulesQuery.isError,
    rulesErrorObj: rulesQuery.error,
    refetchRules: () => void rulesQuery.refetch(),
    quickTargetToken, quickTargetSummary, matchedRules, matchedRuleIds,
    createTokenMutation, updateTokenMutation, revokeTokenMutation, saveRuleMutation, deleteRuleMutation,
  };
}
