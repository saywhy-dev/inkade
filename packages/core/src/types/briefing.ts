
import { z } from "zod";
import { openEntityTypeSchema, type OpenEntityType } from "../open-objects/types.ts";
import {
  apiTokenIdSchema,
  contextPackIdSchema,
  documentIdSchema,
  outlineNodeIdSchema,
  projectIdSchema,
  spaceIdSchema,
  threadBindingIdSchema,
  type ApiTokenId,
  type AuditBatchId,
  type BriefingJobId,
  type BriefingRunId,
  type ContextPackId,
  type DocumentId,
  type OutlineNodeId,
  type ProjectId,
  type SpaceId,
  type ThreadBindingId,
  type UserId,
  type WorkspaceId,
} from "../ids.ts";
import {
  documentKindSchema,
  entityTypeSchema,
  type DocumentKind,
} from "./common.ts";
import type { TokenScope } from "./scope.ts";
import type { WorkspaceRole } from "./workspace-saas.ts";
import { defineLiteralSet } from "../domain-literals.ts";

export const BRIEFING_EXECUTION_PATHS = /*#__PURE__*/ defineLiteralSet(["builtin_rag", "external_ade"]);
export type BriefingExecutionPath = (typeof BRIEFING_EXECUTION_PATHS.values)[number];
export const briefingExecutionPathSchema = z.enum(BRIEFING_EXECUTION_PATHS.values);

export const BRIEFING_TARGET_MODES = /*#__PURE__*/ defineLiteralSet(["daily_section", "space_article"]);
export type BriefingTargetMode = (typeof BRIEFING_TARGET_MODES.values)[number];
export const briefingTargetModeSchema = z.enum(BRIEFING_TARGET_MODES.values);

export const BRIEFING_RUN_STATUSES = /*#__PURE__*/ defineLiteralSet(["succeeded", "dispatched", "failed"]);
export type BriefingRunStatus = (typeof BRIEFING_RUN_STATUSES.values)[number];
export const briefingRunStatusSchema = z.enum(BRIEFING_RUN_STATUSES.values);

export const BRIEFING_TRIGGER_KINDS = /*#__PURE__*/ defineLiteralSet(["schedule", "manual"]);
export type BriefingTriggerKind = (typeof BRIEFING_TRIGGER_KINDS.values)[number];
export const briefingTriggerKindSchema = z.enum(BRIEFING_TRIGGER_KINDS.values);

export const DEFAULT_BRIEFING_SOURCES_CONFIG = {
  spaceIds: "*" as const,
  projectIds: [] as ProjectId[],
  includeClipsLastDays: 1,
  includeRssFeeds: true,
  includeTasks: true,
  contextPackIds: [] as ContextPackId[],
  maxItemsPerSource: 10,
};

export const briefingSourcesConfigSchema = z.object({
  spaceIds: z.union([z.literal("*"), z.array(spaceIdSchema).max(50)]).default("*"),
  projectIds: z.array(projectIdSchema).max(50).default([]),
  includeClipsLastDays: z.number().int().min(0).max(365).default(1),
  includeRssFeeds: z.boolean().default(true),
  includeTasks: z.boolean().default(true),
  contextPackIds: z.array(contextPackIdSchema).max(20).default([]),
  maxItemsPerSource: z.number().int().min(1).max(50).default(10),
});
export type BriefingSourcesConfig = z.infer<typeof briefingSourcesConfigSchema>;
export type BriefingSourcesConfigInput = z.input<typeof briefingSourcesConfigSchema>;

export const DEFAULT_BRIEFING_TARGET_CONFIG = {
  mode: "daily_section" as const,
  sectionHeading: "## Agent Briefing",
  targetSpaceId: null as SpaceId | null,
  titleTemplate: "Agent Briefing · {{date}}",
  tags: ["briefing"] as string[],
};

export const briefingTargetConfigSchema = z.object({
  mode: briefingTargetModeSchema.default("daily_section"),
  sectionHeading: z.string().trim().min(1).max(200).default("## Agent Briefing"),
  targetSpaceId: spaceIdSchema.nullable().default(null),
  titleTemplate: z.string().trim().min(1).max(200).default("Agent Briefing · {{date}}"),
  tags: z.array(z.string().trim().min(1).max(64)).max(20).default(["briefing"]),
});
export type BriefingTargetConfig = z.infer<typeof briefingTargetConfigSchema>;
export type BriefingTargetConfigInput = z.input<typeof briefingTargetConfigSchema>;

export const briefingCitationSchema = z.object({
  index: z.number().int().positive(),
  entityType: entityTypeSchema.default("document"),
  entityId: z.string().trim().min(1).max(160).optional(),
  docId: documentIdSchema.optional(),
  projectId: projectIdSchema.nullable().optional(),
  title: z.string().min(1),
  kind: documentKindSchema.optional(),
  spaceId: spaceIdSchema,
  nodeId: outlineNodeIdSchema.nullable().optional(),
  excerpt: z.string(),
  url: z.string().optional(),
});

export const briefingCitationsArraySchema = z.array(briefingCitationSchema);

export interface BriefingCitation {
  readonly index: number;
  readonly entityType?: OpenEntityType | undefined;
  readonly entityId?: string | undefined;
  readonly docId?: DocumentId | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly title: string;
  readonly kind?: DocumentKind | undefined;
  readonly spaceId: SpaceId;
  readonly nodeId?: OutlineNodeId | null | undefined;
  readonly excerpt: string;
  readonly url?: string | undefined;
}

export interface AgentBriefingJobRecord {
  readonly id: BriefingJobId;
  readonly workspaceId: WorkspaceId;
  readonly name: string;
  readonly description: string;
  readonly cronExpr: string;
  readonly timezone: string;
  readonly executionPath: BriefingExecutionPath;
  readonly bindingId: ThreadBindingId | null;
  readonly tokenRuleId: ApiTokenId | null;
  readonly targetEntityType: OpenEntityType | null;
  readonly targetEntityId: string | null;
  readonly creatorPrincipalId: UserId | ApiTokenId | null;
  readonly creatorRole?: WorkspaceRole | null | undefined;
  readonly promptTemplate: string;
  readonly sources: BriefingSourcesConfig;
  readonly target: BriefingTargetConfig;
  readonly enabled: boolean;
  readonly lastRunAt: string | null;
  readonly lastStatus: BriefingRunStatus | null;
  readonly nextRunAt: string | null;
  readonly createdByTokenId?: ApiTokenId | null | undefined;
  readonly creatorScope?: TokenScope | null | undefined;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AgentBriefingRunRecord {
  readonly id: BriefingRunId;
  readonly jobId: BriefingJobId;
  readonly jobName: string;
  readonly workspaceId: WorkspaceId;
  readonly triggerKind: BriefingTriggerKind;
  readonly status: BriefingRunStatus;
  readonly batchId: AuditBatchId | null;
  readonly documentId: DocumentId | null;
  readonly summary: string | null;
  readonly citations: readonly BriefingCitation[];
  readonly errorMessage: string | null;
  readonly dismissedAt: string | null;
  readonly durationMs: number | null;
  readonly startedAt: string;
  readonly finishedAt: string | null;
}

export const createBriefingJobInputSchema = z.object({
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().max(500).default(""),
  cronExpr: z.string().trim().min(1).max(120),
  timezone: z.string().trim().min(1).max(80).default("UTC"),
  executionPath: briefingExecutionPathSchema.default("builtin_rag"),
  bindingId: threadBindingIdSchema.nullable().optional(),
  tokenRuleId: apiTokenIdSchema.nullable().optional(),
  targetEntityType: openEntityTypeSchema.nullable().optional(),
  targetEntityId: z.string().trim().min(1).max(160).nullable().optional(),
  promptTemplate: z.string().trim().min(1).max(8000),
  sources: briefingSourcesConfigSchema.default(DEFAULT_BRIEFING_SOURCES_CONFIG),
  target: briefingTargetConfigSchema.default(DEFAULT_BRIEFING_TARGET_CONFIG),
  enabled: z.boolean().default(true),
});
export type CreateBriefingJobInput = z.input<typeof createBriefingJobInputSchema>;
export type ParsedCreateBriefingJobInput = z.infer<typeof createBriefingJobInputSchema>;

export const updateBriefingJobInputSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  description: z.string().trim().max(500).optional(),
  cronExpr: z.string().trim().min(1).max(120).optional(),
  timezone: z.string().trim().min(1).max(80).optional(),
  executionPath: briefingExecutionPathSchema.optional(),
  bindingId: threadBindingIdSchema.nullable().optional(),
  tokenRuleId: apiTokenIdSchema.nullable().optional(),
  targetEntityType: openEntityTypeSchema.nullable().optional(),
  targetEntityId: z.string().trim().min(1).max(160).nullable().optional(),
  promptTemplate: z.string().trim().min(1).max(8000).optional(),
  sources: briefingSourcesConfigSchema.optional(),
  target: briefingTargetConfigSchema.optional(),
  enabled: z.boolean().optional(),
});
export type UpdateBriefingJobInput = z.input<typeof updateBriefingJobInputSchema>;
export type ParsedUpdateBriefingJobInput = z.infer<typeof updateBriefingJobInputSchema>;

export const runBriefingJobInputSchema = z.object({
  simulateError: z.string().trim().min(1).max(500).optional(),
});
export type RunBriefingJobInput = z.input<typeof runBriefingJobInputSchema>;

export const BRIEFING_PRESET_IDS = /*#__PURE__*/ defineLiteralSet([
  "morning_clips_rss",
  "daily_tasks_focus",
  "weekly_review",
]);
export type BriefingPresetId = (typeof BRIEFING_PRESET_IDS.values)[number];
export const briefingPresetIdSchema = z.enum(BRIEFING_PRESET_IDS.values);

export interface BriefingPresetTemplate {
  readonly id: BriefingPresetId;
  readonly cronExpr: string;
  readonly executionPath: BriefingExecutionPath;
  readonly promptTemplate: string;
  readonly sources: BriefingSourcesConfig;
  readonly target: BriefingTargetConfig;
}

export const BRIEFING_PRESET_TEMPLATES: readonly BriefingPresetTemplate[] = [
  {
    id: BRIEFING_PRESET_IDS.byKey.MorningClipsRss,
    cronExpr: "30 7 * * *",
    executionPath: BRIEFING_EXECUTION_PATHS.byKey.BuiltinRag,
    promptTemplate:
      "Synthesize yesterday's captured web clips, RSS articles, and open tasks due today into a concise morning briefing with inline citations [1], [2] and clear action items.",
    sources: {
      spaceIds: "*",
      projectIds: [],
      includeClipsLastDays: 1,
      includeRssFeeds: true,
      includeTasks: true,
      contextPackIds: [],
      maxItemsPerSource: 10,
    },
    target: {
      mode: BRIEFING_TARGET_MODES.byKey.DailySection,
      sectionHeading: "## Morning Clips & RSS Briefing",
      targetSpaceId: null,
      titleTemplate: "Morning Briefing · {{date}}",
      tags: ["briefing", "morning"],
    },
  },
  {
    id: BRIEFING_PRESET_IDS.byKey.DailyTasksFocus,
    cronExpr: "0 18 * * *",
    executionPath: BRIEFING_EXECUTION_PATHS.byKey.BuiltinRag,
    promptTemplate:
      "Compile today's task progress, blockers, and newly captured material into a concise end-of-day focus briefing with inline citations [1], [2] and a short next-action list.",
    sources: {
      spaceIds: "*",
      projectIds: [],
      includeClipsLastDays: 1,
      includeRssFeeds: false,
      includeTasks: true,
      contextPackIds: [],
      maxItemsPerSource: 12,
    },
    target: {
      mode: BRIEFING_TARGET_MODES.byKey.DailySection,
      sectionHeading: "## Daily Focus Briefing",
      targetSpaceId: null,
      titleTemplate: "Daily Focus Briefing · {{date}}",
      tags: ["briefing", "daily-focus"],
    },
  },
  {
    id: BRIEFING_PRESET_IDS.byKey.WeeklyReview,
    cronExpr: "0 17 * * 5",
    executionPath: BRIEFING_EXECUTION_PATHS.byKey.BuiltinRag,
    promptTemplate:
      "Compile a weekly knowledge synthesis across recent notes, clips, RSS feeds, and remaining open tasks with inline citations [1], [2] and next-week priorities.",
    sources: {
      spaceIds: "*",
      projectIds: [],
      includeClipsLastDays: 7,
      includeRssFeeds: true,
      includeTasks: true,
      contextPackIds: [],
      maxItemsPerSource: 15,
    },
    target: {
      mode: BRIEFING_TARGET_MODES.byKey.SpaceArticle,
      sectionHeading: "## Weekly Knowledge Review",
      targetSpaceId: null,
      titleTemplate: "Weekly Knowledge Review · {{date}}",
      tags: ["briefing", "weekly-review"],
    },
  },
];
