import {
  BRIEFING_EXECUTION_PATHS,
  BRIEFING_PRESET_TEMPLATES,
  BRIEFING_TARGET_MODES,
  parseTagListInput,
  type AgentBriefingJobRecord,
  type ApiTokenId,
  type BriefingExecutionPath,
  type BriefingPresetTemplate,
  type BriefingTargetMode,
  type ContextPackId,
  type ProjectId,
  type SpaceId,
  type ThreadBindingId,
} from "@inkade/core";
import { t } from "@inkade/i18n";

export interface BriefingDraftState {
  readonly name: string;
  readonly description: string;
  readonly cronExpr: string;
  readonly timezone: string;
  readonly executionPath: BriefingExecutionPath;
  readonly bindingId: ThreadBindingId | null;
  readonly tokenRuleId: ApiTokenId | null;
  readonly promptTemplate: string;
  readonly sourceAllSpaces: boolean;
  readonly sourceSpaceIds: readonly SpaceId[];
  readonly includeClipsLastDays: string;
  readonly includeRssFeeds: boolean;
  readonly includeTasks: boolean;
  readonly contextPackIds: readonly ContextPackId[];
  readonly targetMode: BriefingTargetMode;
  readonly sectionHeading: string;
  readonly targetSpaceId: SpaceId | null;
  readonly titleTemplate: string;
  readonly tagsText: string;
  readonly enabled: boolean;
}

export function getDefaultTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    // intentional-fallback: best-effort operation failed; use safe fallback value
    return "UTC";
  }
}

export function createEmptyBriefingDraft(defaultSpaceId: SpaceId | null): BriefingDraftState {
  return {
    name: "",
    description: "",
    cronExpr: "30 7 * * *",
    timezone: getDefaultTimezone(),
    executionPath: BRIEFING_EXECUTION_PATHS.byKey.BuiltinRag,
    bindingId: null,
    tokenRuleId: null,
    promptTemplate:
      BRIEFING_PRESET_TEMPLATES[0]?.promptTemplate ??
      "Summarize recent notes and open tasks cleanly with citations [1], [2].",
    sourceAllSpaces: true,
    sourceSpaceIds: [],
    includeClipsLastDays: "1",
    includeRssFeeds: true,
    includeTasks: true,
    contextPackIds: [],
    targetMode: BRIEFING_TARGET_MODES.byKey.DailySection,
    sectionHeading: t("inbox.briefingDefaultSectionHeading"),
    targetSpaceId: defaultSpaceId,
    titleTemplate: t("inbox.briefingDefaultTitleTemplate"),
    tagsText: "briefing",
    enabled: true,
  };
}

export function draftFromBriefingJob(job: AgentBriefingJobRecord): BriefingDraftState {
  return {
    name: job.name,
    description: job.description,
    cronExpr: job.cronExpr,
    timezone: job.timezone,
    executionPath: job.executionPath,
    bindingId: job.bindingId,
    tokenRuleId: job.tokenRuleId,
    promptTemplate: job.promptTemplate,
    sourceAllSpaces: job.sources.spaceIds === "*",
    sourceSpaceIds: job.sources.spaceIds === "*" ? [] : [...job.sources.spaceIds],
    includeClipsLastDays: String(job.sources.includeClipsLastDays),
    includeRssFeeds: job.sources.includeRssFeeds,
    includeTasks: job.sources.includeTasks,
    contextPackIds: [...job.sources.contextPackIds],
    targetMode: job.target.mode,
    sectionHeading: job.target.sectionHeading,
    targetSpaceId: job.target.targetSpaceId,
    titleTemplate: job.target.titleTemplate,
    tagsText: job.target.tags.join(", "),
    enabled: job.enabled,
  };
}

export function draftFromBriefingPreset(
  template: BriefingPresetTemplate,
  labels: { readonly name: string; readonly desc: string },
  defaultSpaceId: SpaceId | null,
): BriefingDraftState {
  return {
    name: labels.name,
    description: labels.desc,
    cronExpr: template.cronExpr,
    timezone: getDefaultTimezone(),
    executionPath: template.executionPath,
    bindingId: null,
    tokenRuleId: null,
    promptTemplate: template.promptTemplate,
    sourceAllSpaces: template.sources.spaceIds === "*",
    sourceSpaceIds: template.sources.spaceIds === "*" ? [] : [...template.sources.spaceIds],
    includeClipsLastDays: String(template.sources.includeClipsLastDays),
    includeRssFeeds: template.sources.includeRssFeeds,
    includeTasks: template.sources.includeTasks,
    contextPackIds: [...template.sources.contextPackIds],
    targetMode: template.target.mode,
    sectionHeading: template.target.sectionHeading,
    targetSpaceId: template.target.targetSpaceId ?? defaultSpaceId,
    titleTemplate: template.target.titleTemplate,
    tagsText: template.target.tags.join(", "),
    enabled: true,
  };
}

export function buildBriefingJobPayload(
  draft: BriefingDraftState,
  defaultArticleSpaceId: SpaceId | null,
) {
  const parsedDays = Number.parseInt(draft.includeClipsLastDays, 10);
  const includeClipsLastDays =
    Number.isFinite(parsedDays) && parsedDays >= 0 ? Math.min(365, parsedDays) : 1;
  const tags = parseTagListInput(draft.tagsText);

  return {
    name: draft.name.trim(),
    description: draft.description.trim(),
    cronExpr: draft.cronExpr.trim(),
    timezone: draft.timezone.trim() || "UTC",
    executionPath: draft.executionPath,
    bindingId: draft.executionPath === BRIEFING_EXECUTION_PATHS.byKey.ExternalAde ? draft.bindingId : null,
    tokenRuleId: draft.tokenRuleId,
    promptTemplate: draft.promptTemplate.trim(),
    sources: {
      spaceIds: draft.sourceAllSpaces ? ("*" as const) : [...draft.sourceSpaceIds],
      projectIds: [] as ProjectId[],
      includeClipsLastDays,
      includeRssFeeds: draft.includeRssFeeds,
      includeTasks: draft.includeTasks,
      contextPackIds: [...draft.contextPackIds],
      maxItemsPerSource: 10,
    },
    target: {
      mode: draft.targetMode,
      sectionHeading:
        draft.sectionHeading.trim() || t("inbox.briefingDefaultSectionHeading"),
      targetSpaceId:
        draft.targetMode === BRIEFING_TARGET_MODES.byKey.SpaceArticle ? (draft.targetSpaceId ?? defaultArticleSpaceId) : null,
      titleTemplate:
        draft.titleTemplate.trim() || t("inbox.briefingDefaultTitleTemplate"),
      tags: tags.length > 0 ? tags : ["briefing"],
    },
    enabled: draft.enabled,
  };
}
