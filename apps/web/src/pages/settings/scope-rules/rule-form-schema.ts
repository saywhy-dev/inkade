import {
  asSpaceId,
  PROJECT_SCOPE_RULE_MATCH_TYPES,
  type ProjectScopeRule,
  type ProjectScopeRuleMatchType,
  type SpaceId,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { z } from "zod";

export interface RuleFormSubmitPayload {
  readonly matchType: ProjectScopeRuleMatchType;
  readonly pattern: string;
  readonly writableSpaceIds: SpaceId[];
  readonly readonlySpaceIds: SpaceId[];
  readonly defaultInboxSpaceId?: SpaceId | undefined;
  readonly defaultResearchSpaceId?: SpaceId | undefined;
  readonly extraInstructions?: string | undefined;
  readonly priority: number;
}

export function getMatchTypeLabels(
  t: ReturnType<typeof useInkadeTranslation>["t"],
): Readonly<Record<ProjectScopeRuleMatchType, string>> {
  return {
    repo_name: t("settings.matchTypeRepoName"),
    git_remote: t("settings.matchTypeGitRemote"),
    path_glob: t("settings.matchTypePathGlob"),
  };
}

export function formatMatchTypeLabel(
  matchType: string,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  const labels: Readonly<Record<string, string>> = getMatchTypeLabels(t);
  return labels[matchType] ?? matchType;
}

export function createScopeRuleSchema(t: ReturnType<typeof useInkadeTranslation>["t"]) {
  return z.object({
    matchType: z.enum(PROJECT_SCOPE_RULE_MATCH_TYPES.values),
    pattern: z.string().trim().min(1, t("validation.required")),
    writableIds: z.array(z.string()),
    readonlyIds: z.array(z.string()),
    defaultInboxId: z.string().nullable(),
    defaultResearchId: z.string().nullable(),
    priority: z.string(),
    instructions: z.string(),
  });
}

export type ScopeRuleFormValues = z.infer<ReturnType<typeof createScopeRuleSchema>>;

export function toScopeRuleFormValues(editingRule: ProjectScopeRule | null): ScopeRuleFormValues {
  if (!editingRule) {
    return {
      matchType: PROJECT_SCOPE_RULE_MATCH_TYPES.byKey.RepoName,
      pattern: "",
      writableIds: [],
      readonlyIds: [],
      defaultInboxId: null,
      defaultResearchId: null,
      priority: "10",
      instructions: "",
    };
  }
  return {
    matchType: editingRule.matchType,
    pattern: editingRule.pattern,
    writableIds: [...editingRule.writableSpaceIds],
    readonlyIds: [...editingRule.readonlySpaceIds],
    defaultInboxId: editingRule.defaultInboxSpaceId ?? null,
    defaultResearchId: editingRule.defaultResearchSpaceId ?? null,
    priority: String(editingRule.priority),
    instructions: editingRule.extraInstructions ?? "",
  };
}

export function toRuleSubmitPayload(values: ScopeRuleFormValues): RuleFormSubmitPayload {
  return {
    matchType: values.matchType,
    pattern: values.pattern.trim(),
    writableSpaceIds: values.writableIds.map(asSpaceId),
    readonlySpaceIds: values.readonlyIds.map(asSpaceId),
    defaultInboxSpaceId: values.defaultInboxId ? asSpaceId(values.defaultInboxId) : undefined,
    defaultResearchSpaceId: values.defaultResearchId ? asSpaceId(values.defaultResearchId) : undefined,
    extraInstructions: values.instructions.trim() || undefined,
    priority: Number.parseInt(values.priority, 10) || 0,
  };
}
