import { z } from "zod";
import {
  ID_PREFIXES,
  idSchema,
  spaceIdSchema,
  threadBindingIdSchema,
  type ApiTokenId,
  type SpaceId,
  type ThreadBindingId,
  type WorkspaceId,
} from "../ids.ts";
import {
  DEFAULT_HOST_KIND,
  adeKindSchema,
  adeThreadStatusSchema,
  entityRefSchema,
  entityTypePatternSchema,
  isoTimestampSchema,
  tokenPermissionSchema,
  type AdeKind,
  type AdeThreadStatus,
  type EntityRef,
} from "./common.ts";
import { diffPreviewSchema } from "./document.ts";
import { contentTrustTierSchema } from "./trust.ts";
import { defineLiteralSet } from "../domain-literals.ts";

export const selectionAnchorSchema = z.object({
  quote: z.string().min(1),
  headingSlug: z.string().min(1).optional(),
  startOffset: z.number().int().nonnegative().optional(),
  endOffset: z.number().int().nonnegative().optional(),
});
export type SelectionAnchor = z.infer<typeof selectionAnchorSchema>;

export const agentStepSourceSchema = z.object({
  label: z.string().min(1).max(300),
  kind: z.string().min(1).max(64).optional(),
});
export type AgentStepSource = z.infer<typeof agentStepSourceSchema>;

export const AGENT_STEP_STATUSES = /*#__PURE__*/ defineLiteralSet(["pending", "running", "completed", "failed"]);
export type AgentStepStatus = (typeof AGENT_STEP_STATUSES.values)[number];
export const agentStepStatusSchema = z.enum(AGENT_STEP_STATUSES.values);

export const agentStepItemSchema = z.object({
  id: idSchema(ID_PREFIXES.agentStep, { enforcePrefix: false, maxLength: 120 }),
  label: z.string().min(1).max(400),
  status: agentStepStatusSchema,
  durationMs: z.number().int().nonnegative().nullable().optional(),
  sources: z.array(agentStepSourceSchema).optional(),
});
export type AgentStepItem = z.infer<typeof agentStepItemSchema>;

export const AGENT_ACTIVITY_KINDS = /*#__PURE__*/ defineLiteralSet([
  "thought",
  "action",
  "plan",
  "elicitation",
  "response",
  "error",
]);
export type AgentActivityKind = (typeof AGENT_ACTIVITY_KINDS.values)[number];
export const agentActivityKindSchema = z.enum(AGENT_ACTIVITY_KINDS.values);

export const agentActivityItemSchema = z.object({
  id: z.string().trim().min(1).max(120),
  kind: agentActivityKindSchema,
  summary: z.string().trim().min(1).max(2000),
  detail: z.string().max(16_000).nullable().optional(),
  createdAt: isoTimestampSchema,
  meta: z.record(z.string(), z.unknown()).optional(),
});
export type AgentActivityItem = z.infer<typeof agentActivityItemSchema>;

export const AGENT_APPROVAL_RISKS = /*#__PURE__*/ defineLiteralSet(["low", "medium", "high"]);
export type AgentApprovalRisk = (typeof AGENT_APPROVAL_RISKS.values)[number];
export const agentApprovalRiskSchema = z.enum(AGENT_APPROVAL_RISKS.values);

export const AGENT_APPROVAL_DECISIONS = /*#__PURE__*/ defineLiteralSet(["approved", "denied", "adjusted"]);
export type AgentApprovalDecision = (typeof AGENT_APPROVAL_DECISIONS.values)[number];
export const agentApprovalDecisionSchema = z.enum(AGENT_APPROVAL_DECISIONS.values);

export const HUMAN_DECISION_URGENCIES = /*#__PURE__*/ defineLiteralSet(["normal", "high"]);
export type HumanDecisionUrgency = (typeof HUMAN_DECISION_URGENCIES.values)[number];
export const humanDecisionUrgencySchema = z.enum(HUMAN_DECISION_URGENCIES.values);

export const AGENT_PENDING_REQUEST_KINDS = /*#__PURE__*/ defineLiteralSet(["approval", "blocking_question"]);
export type AgentPendingRequestKind = (typeof AGENT_PENDING_REQUEST_KINDS.values)[number];
export const agentPendingRequestKindSchema = z.enum(AGENT_PENDING_REQUEST_KINDS.values);

export const agentPendingApprovalSchema = z.object({
  id: idSchema(ID_PREFIXES.approval, { enforcePrefix: false, maxLength: 120 }),
  action: z.string().min(1).max(300),
  risk: agentApprovalRiskSchema,
  requestKind: agentPendingRequestKindSchema.optional(),
  question: z.string().trim().min(1).max(1000).optional(),
  context: z.string().trim().max(4000).optional(),
  options: z.array(z.string().trim().min(1).max(200)).max(8).optional(),
  urgency: humanDecisionUrgencySchema.optional(),
  diffPreview: diffPreviewSchema.nullable().optional(),
  expiresAt: isoTimestampSchema.nullable().optional(),
  decision: agentApprovalDecisionSchema.nullable().optional(),
  decisionNote: z.string().max(1000).nullable().optional(),
  decidedAt: isoTimestampSchema.nullable().optional(),
});
export type AgentPendingApproval = z.infer<typeof agentPendingApprovalSchema>;

export const AGENT_STEERING_MODES = /*#__PURE__*/ defineLiteralSet(["queued", "interrupt"]);
export type AgentSteeringMode = (typeof AGENT_STEERING_MODES.values)[number];
export const agentSteeringModeSchema = z.enum(AGENT_STEERING_MODES.values);

export const agentSteeringNoteSchema = z.object({
  id: idSchema(ID_PREFIXES.steeringNote, { enforcePrefix: false, maxLength: 120 }),
  text: z.string().trim().min(1).max(4000),
  mode: agentSteeringModeSchema,
  createdAt: isoTimestampSchema,
  deliveredAt: isoTimestampSchema.nullable().optional(),
});
export type AgentSteeringNote = z.infer<typeof agentSteeringNoteSchema>;

/**
 * Redacted, server-projected summary of the API token scope that created a thread binding.
 * Deliberately exposes only policy shape (permission, counts, allowlist patterns) and never the
 * raw token secret, token hash, token prefix, or concrete hidden space IDs.
 */
export const threadTokenScopeSummarySchema = z
  .object({
    permission: tokenPermissionSchema,
    readOnly: z.boolean(),
    allSpaces: z.boolean(),
    spaceCount: z.number().int().nonnegative().nullable(),
    includeDescendants: z.boolean(),
    tagAllowlistCount: z.number().int().nonnegative().nullable(),
    allowedEntityTypes: z.array(entityTypePatternSchema).nullable(),
    allowedTrustTiers: z.array(contentTrustTierSchema).nullable(),
    denyHardDelete: z.boolean(),
    allowGovernanceMutation: z.boolean(),
  })
  .strict();
export type ThreadTokenScopeSummary = z.infer<typeof threadTokenScopeSummarySchema>;

export interface AdeThreadBinding {
  readonly id: ThreadBindingId;
  readonly workspaceId: WorkspaceId;
  readonly spaceId: SpaceId;
  readonly target: EntityRef;
  readonly targetTitle?: string | null | undefined;
  readonly anchor?: Record<string, unknown> | null | undefined;
  readonly adeKind: AdeKind;
  readonly externalWorkspaceId: string | null;
  readonly externalThreadId: string;
  readonly deepLink: string | null;
  readonly title: string;
  readonly status: AdeThreadStatus;
  readonly lastSummary: string | null;
  readonly unreadResult: boolean;
  readonly lastSyncedAt: string;
  readonly createdAt: string;
  readonly createdByTokenId?: ApiTokenId | null | undefined;
  readonly tokenScopeSummary?: ThreadTokenScopeSummary | null | undefined;
  readonly runningSince?: string | null | undefined;
  readonly parentBindingId?: ThreadBindingId | null | undefined;
  readonly progressSteps?: readonly AgentStepItem[] | undefined;
  readonly activities: readonly AgentActivityItem[];
  readonly pendingApproval?: AgentPendingApproval | null | undefined;
  readonly steeringQueue?: readonly AgentSteeringNote[] | undefined;
  readonly lastAckAt: string | null;
  readonly cancelRequestedAt: string | null;
  readonly leaseExpiresAt: string | null;
  readonly releasedAt: string | null;
}

export const createThreadBindingInputSchema = z.object({
  target: entityRefSchema,
  spaceId: spaceIdSchema.optional(),
  anchor: z.record(z.string(), z.unknown()).nullable().optional(),
  adeKind: adeKindSchema.default(DEFAULT_HOST_KIND),
  externalWorkspaceId: z.string().min(1).nullable().optional(),
  externalThreadId: z.string().min(1),
  deepLink: z.string().min(1).nullable().optional(),
  title: z.string().trim().min(1).max(300),
  status: adeThreadStatusSchema.default("queued"),
  runningSince: isoTimestampSchema.nullable().optional(),
  lastSummary: z.string().nullable().optional(),
  unreadResult: z.boolean().default(false),
  parentBindingId: threadBindingIdSchema.nullable().optional(),
  progressSteps: z.array(agentStepItemSchema).max(100).optional(),
  activities: z.array(agentActivityItemSchema).max(200).optional(),
  pendingApproval: agentPendingApprovalSchema.nullable().optional(),
  steeringQueue: z.array(agentSteeringNoteSchema).max(100).optional(),
  leaseExpiresAt: isoTimestampSchema.nullable().optional(),
});
export type CreateThreadBindingInput = z.input<typeof createThreadBindingInputSchema>;
export type ParsedCreateThreadBindingInput = z.infer<typeof createThreadBindingInputSchema>;

export const updateThreadBindingInputSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  status: adeThreadStatusSchema.optional(),
  runningSince: isoTimestampSchema.nullable().optional(),
  deepLink: z.string().min(1).nullable().optional(),
  lastSummary: z.string().nullable().optional(),
  unreadResult: z.boolean().optional(),
  lastSyncedAt: isoTimestampSchema.optional(),
  parentBindingId: threadBindingIdSchema.nullable().optional(),
  progressSteps: z.array(agentStepItemSchema).max(100).optional(),
  activities: z.array(agentActivityItemSchema).max(200).optional(),
  appendActivity: agentActivityItemSchema.optional(),
  pendingApproval: agentPendingApprovalSchema.nullable().optional(),
  steeringQueue: z.array(agentSteeringNoteSchema).max(100).optional(),
  lastAckAt: isoTimestampSchema.nullable().optional(),
  cancelRequestedAt: isoTimestampSchema.nullable().optional(),
  leaseExpiresAt: isoTimestampSchema.nullable().optional(),
  releasedAt: isoTimestampSchema.nullable().optional(),
});
export type UpdateThreadBindingInput = z.infer<typeof updateThreadBindingInputSchema>;

/**
 * Restricted schema for `PATCH /api/v1/thread-bindings/:id`. Strips approval resolution and execution
 * state machine control fields so append-only callers cannot forge approvals or hijack lifecycle state.
 */
export const patchThreadBindingInputSchema = updateThreadBindingInputSchema
  .omit({
    status: true,
    runningSince: true,
    pendingApproval: true,
    steeringQueue: true,
    lastAckAt: true,
    cancelRequestedAt: true,
    leaseExpiresAt: true,
    releasedAt: true,
  })
  .strict();
export type PatchThreadBindingInput = z.infer<typeof patchThreadBindingInputSchema>;

export const claimThreadBindingInputSchema = z.object({
  adeKind: adeKindSchema.optional(),
  externalThreadId: z.string().min(1),
  externalWorkspaceId: z.string().min(1).nullable().optional(),
  deepLink: z.string().min(1).nullable().optional(),
  status: adeThreadStatusSchema.optional(),
  lastSummary: z.string().nullable().optional(),
});
export type ClaimThreadBindingInput = z.infer<typeof claimThreadBindingInputSchema>;
