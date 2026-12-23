import { openEntityTypeSchema } from "./open-objects/types.ts";
import { z } from "zod";
import { normalizeHostKind } from "./hosts.ts";
import {
  apiTokenIdSchema,
  bridgeSessionIdSchema,
  entityCommentIdSchema,
  outlineNodeIdSchema,
  threadBindingIdSchema,
  wakeEventIdSchema,
  workspaceIdSchema,
  type ApiTokenId,
  type BridgeSessionId,
  type EntityCommentId,
  type OutlineNodeId,
  type ThreadBindingId,
  type WakeEventId,
  type WorkspaceId,
} from "./ids.ts";
import {
  ADE_THREAD_STATUSES,
  adeKindSchema,
  entityRefSchema,
  isoTimestampSchema,
  type AdeKind,
  type AdeThreadStatus,
  type EntityRef,
} from "./types/common.ts";
import type { AdeThreadBinding } from "./types/thread.ts";
import { BRIDGE_SESSION_STATUSES, type BridgeSessionStatus } from "./domain-constants-pure.ts";
import { defineLiteralSet, defineLiteralSubset } from "./domain-literals.ts";

export { BRIDGE_SESSION_STATUSES, type BridgeSessionStatus };

export const MAX_WAKE_HOP = 2 as const;
export const MAX_WAKE_RECENT_ROOT_HOPS = 3 as const;

export const WAKE_SENDER_KINDS = /*#__PURE__*/ defineLiteralSet(["owner", "collaborator", "system"]);
export type WakeSenderKind = (typeof WAKE_SENDER_KINDS.values)[number];
export const wakeSenderKindSchema = z.enum(WAKE_SENDER_KINDS.values);

export const WAKE_REASONS = /*#__PURE__*/ defineLiteralSet([
  "steering",
  "approval_decision",
  "comment_sent",
  "comment_mention",
  "task_delegated",
  "cancel_requested",
  "blocking_reply",
  "unowned_request",
]);
export type WakeReason = (typeof WAKE_REASONS.values)[number];
export const wakeReasonSchema = z.enum(WAKE_REASONS.values);

export const WAKE_DELIVERY_STATUSES = /*#__PURE__*/ defineLiteralSet([
  "pending",
  "delivered",
  "acked",
  "expired",
  "skipped",
  "failed",
]);
export type WakeDeliveryStatus = (typeof WAKE_DELIVERY_STATUSES.values)[number];
export const wakeDeliveryStatusSchema = z.enum(WAKE_DELIVERY_STATUSES.values);

export const HOOK_DIALECTS = /*#__PURE__*/ defineLiteralSet(["claude-code", "cursor", "copilot", "antigravity"]);
export type BuiltinHookDialect = (typeof HOOK_DIALECTS.values)[number];
export const hookDialectSchema = z.enum(HOOK_DIALECTS.values);

export const bridgeSessionStatusSchema = z.enum(BRIDGE_SESSION_STATUSES.values);

export const HARNESS_PROFILE_LEVELS = /*#__PURE__*/ defineLiteralSet(["L1", "L2", "L3"]);
export type HarnessProfileLevel = (typeof HARNESS_PROFILE_LEVELS.values)[number];
export const harnessProfileLevelSchema = z.enum(HARNESS_PROFILE_LEVELS.values);

export const CANCEL_ACK_TIMEOUTS_BY_LEVEL: Readonly<Record<HarnessProfileLevel, number>> = {
  L1: 30_000,
  L2: 120_000,
  L3: 600_000,
} as const;

export const wakeSourcePayloadSchema = z.object({
  kind: z.literal("inkade.wake.v2"),
  wakeId: wakeEventIdSchema,
  reason: wakeReasonSchema,
  senderKind: wakeSenderKindSchema,
  senderName: z.string().trim().min(1).max(200),
  senderPrincipalId: z.string().trim().min(1).max(160).nullable().default(null),
  target: entityRefSchema,
  targetTitle: z.string().trim().min(1).max(300),
  nodeId: outlineNodeIdSchema.nullable().default(null),
  commentId: entityCommentIdSchema.nullable().default(null),
  bindingId: threadBindingIdSchema.nullable().default(null),
  rootWakeId: wakeEventIdSchema.nullable().default(null),
  hop: z.number().int().min(0).default(0),
  summary: z.string().trim().min(1).max(120),
  createdAt: isoTimestampSchema,
});

export interface WakeSourcePayload {
  readonly kind: "inkade.wake.v2";
  readonly wakeId: WakeEventId;
  readonly reason: WakeReason;
  readonly senderKind: WakeSenderKind;
  readonly senderName: string;
  readonly senderPrincipalId: string | null;
  readonly target: EntityRef;
  readonly targetTitle: string;
  readonly nodeId: OutlineNodeId | null;
  readonly commentId: EntityCommentId | null;
  readonly bindingId: ThreadBindingId | null;
  readonly rootWakeId: WakeEventId | null;
  readonly hop: number;
  readonly summary: string;
  readonly createdAt: string;
}

export const wakeEnvelopeSchema = z.object({
  id: wakeEventIdSchema,
  workspaceId: workspaceIdSchema,
  bindingId: threadBindingIdSchema.nullable(),
  target: entityRefSchema,
  targetTitle: z.string().trim().min(1).max(300),
  commentId: entityCommentIdSchema.nullable().default(null),
  rootWakeId: wakeEventIdSchema.nullable().default(null),
  hop: z.number().int().min(0).default(0),
  senderPrincipalId: z.string().trim().min(1).max(160).nullable().default(null),
  targetTrashedAt: isoTimestampSchema.nullable().default(null),
  targetAdeKind: adeKindSchema.nullable(),
  targetExternalThreadId: z.string().min(1).nullable(),
  targetWorkspacePath: z.string().min(1).nullable(),
  targetTokenId: apiTokenIdSchema.nullable().default(null),
  senderKind: wakeSenderKindSchema,
  senderName: z.string().min(1).max(200),
  reason: wakeReasonSchema,
  summary: z.string().min(1).max(120),
  formattedPromptText: z.string().min(1),
  sourcePayload: wakeSourcePayloadSchema,
  deliveryStatus: wakeDeliveryStatusSchema,
  attemptCount: z.number().int().nonnegative(),
  lastError: z.string().nullable().default(null),
  createdAt: isoTimestampSchema,
  deliveredAt: isoTimestampSchema.nullable(),
  ackedAt: isoTimestampSchema.nullable(),
});

export interface WakeEnvelope {
  readonly id: WakeEventId;
  readonly workspaceId: WorkspaceId;
  readonly bindingId: ThreadBindingId | null;
  readonly target: EntityRef;
  readonly targetTitle: string;
  readonly commentId: EntityCommentId | null;
  readonly rootWakeId: WakeEventId | null;
  readonly hop: number;
  readonly senderPrincipalId: string | null;
  readonly targetTrashedAt: string | null;
  readonly targetAdeKind: AdeKind | null;
  readonly targetExternalThreadId: string | null;
  readonly targetWorkspacePath: string | null;
  readonly targetTokenId: ApiTokenId | null;
  readonly senderKind: WakeSenderKind;
  readonly senderName: string;
  readonly reason: WakeReason;
  readonly summary: string;
  readonly formattedPromptText: string;
  readonly sourcePayload: WakeSourcePayload;
  readonly deliveryStatus: WakeDeliveryStatus;
  readonly attemptCount: number;
  readonly lastError: string | null;
  readonly createdAt: string;
  readonly deliveredAt: string | null;
  readonly ackedAt: string | null;
}

export type ThreadWakeEventRecord = WakeEnvelope;
export const threadWakeEventRecordSchema = wakeEnvelopeSchema;

export const nudgeEnvFileSchema = z.object({
  dir: z.string().min(1),
  pattern: z.string().min(1),
  pidField: z.string().min(1).optional(),
});

export const nudgeCommandSpecSchema = z.object({
  command: z
    .array(z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]))
    .min(1),
  args: z.array(z.string()),
  envFile: nudgeEnvFileSchema.optional(),
  env: z.record(z.string(), z.string()).optional(),
});

export interface NudgeCommandSpec {
  readonly command: readonly (string | readonly string[])[];
  readonly args: readonly string[];
  readonly envFile?: {
    readonly dir: string;
    readonly pattern: string;
    readonly pidField?: string | undefined;
  } | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
}

export const harnessWakeProfileSchema = z.object({
  name: adeKindSchema,
  title: z.string().trim().min(1).max(120),
  agentName: z.string().trim().min(1).max(120),
  level: harnessProfileLevelSchema,
  sessionEnv: z.string().trim().min(1).max(120).optional(),
  markers: z.array(z.string().trim().min(1).max(120)),
  hookDialect: hookDialectSchema.optional(),
  wakesIdle: z.boolean(),
  nudge: nudgeCommandSpecSchema.optional(),
  source: z.enum(["shipped", "user"]),
});

export interface HarnessWakeProfile {
  readonly name: string;
  readonly title: string;
  readonly agentName: string;
  readonly level: HarnessProfileLevel;
  readonly sessionEnv?: string | undefined;
  readonly markers: readonly string[];
  readonly hookDialect?: BuiltinHookDialect | undefined;
  readonly wakesIdle: boolean;
  readonly nudge?: NudgeCommandSpec | undefined;
  readonly source: "shipped" | "user";
}

export const bridgeSessionRecordSchema = z.object({
  id: bridgeSessionIdSchema,
  workspaceId: workspaceIdSchema,
  harnessName: z.string().trim().min(1).max(120),
  adeKind: adeKindSchema,
  externalThreadId: z.string().trim().min(1).max(300),
  workspacePath: z.string().min(1).nullable(),
  pid: z.number().int().positive().nullable(),
  capabilities: z.record(z.string(), z.unknown()),
  status: bridgeSessionStatusSchema,
  lastSeenAt: isoTimestampSchema,
  createdAt: isoTimestampSchema,
});

export interface BridgeSessionRecord {
  readonly id: BridgeSessionId;
  readonly workspaceId: WorkspaceId;
  readonly harnessName: string;
  readonly adeKind: AdeKind;
  readonly externalThreadId: string;
  readonly workspacePath: string | null;
  readonly pid: number | null;
  readonly capabilities: Readonly<Record<string, unknown>>;
  readonly status: BridgeSessionStatus;
  readonly lastSeenAt: string;
  readonly createdAt: string;
}

export const pollWakeEventsInputSchema = z.object({
  adeKind: adeKindSchema.optional(),
  externalThreadId: z.string().trim().min(1).max(300).optional(),
  workspacePath: z.string().trim().min(1).max(1000).optional(),
  bindingId: threadBindingIdSchema.optional(),
  targetType: openEntityTypeSchema.optional(),
  targetId: z.string().trim().min(1).max(160).optional(),
  limit: z.number().int().min(1).max(50).optional(),
  timeoutMs: z.number().int().min(0).max(30000).optional(),
  markDelivered: z.boolean().optional(),
});
export type PollWakeEventsInput = z.infer<typeof pollWakeEventsInputSchema>;

export const heartbeatBridgeSessionInputSchema = z.object({
  harnessName: z.string().trim().min(1).max(120),
  adeKind: adeKindSchema,
  externalThreadId: z.string().trim().min(1).max(300),
  workspacePath: z.string().trim().min(1).max(1000).nullable().optional(),
  pid: z.number().int().positive().nullable().optional(),
  capabilities: z.record(z.string(), z.unknown()).optional(),
  status: bridgeSessionStatusSchema.optional(),
});
export type HeartbeatBridgeSessionInput = z.infer<typeof heartbeatBridgeSessionInputSchema>;

const ACK_WAKE_EVENT_STATUSES = /*#__PURE__*/ defineLiteralSubset(WAKE_DELIVERY_STATUSES, [
  "acked",
  "failed",
]);

export const ackWakeEventInputSchema = z.object({
  status: z.enum(ACK_WAKE_EVENT_STATUSES.values).default("acked"),
  error: z.string().trim().max(1000).nullable().optional(),
});
export type AckWakeEventInput = z.input<typeof ackWakeEventInputSchema>;

export const listBridgeSessionsInputSchema = z.object({
  status: bridgeSessionStatusSchema.optional(),
  harnessName: z.string().trim().min(1).max(120).optional(),
  adeKind: adeKindSchema.optional(),
  includeOffline: z.boolean().optional(),
});
export type ListBridgeSessionsInput = z.infer<typeof listBridgeSessionsInputSchema>;

export const SHIPPED_HARNESS_WAKE_PROFILES: readonly HarnessWakeProfile[] = [
  {
    name: "claude-code",
    title: "Claude Code",
    agentName: "Claude Code",
    level: HARNESS_PROFILE_LEVELS.byKey.L1,
    sessionEnv: "CLAUDE_CODE_SESSION_ID",
    markers: ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SESSION_ID"],
    hookDialect: HOOK_DIALECTS.byKey.ClaudeCode,
    wakesIdle: true,
    source: "shipped",
  },
  {
    name: "codex",
    title: "Codex",
    agentName: "Codex",
    level: HARNESS_PROFILE_LEVELS.byKey.L1,
    sessionEnv: "CODEX_THREAD_ID",
    markers: ["CODEX_THREAD_ID", "CODEX_SANDBOX", "CODEX_CI"],
    hookDialect: HOOK_DIALECTS.byKey.ClaudeCode,
    wakesIdle: true,
    nudge: {
      command: ["/Applications/ChatGPT.app/Contents/Resources/codex", "codex"],
      args: ["queue", "--thread", "${session}", "--message", "${text}"],
    },
    source: "shipped",
  },
  {
    name: "cursor",
    title: "Cursor",
    agentName: "Cursor",
    level: HARNESS_PROFILE_LEVELS.byKey.L2,
    sessionEnv: "CURSOR_SESSION_ID",
    markers: ["CURSOR_AGENT", "CURSOR_SESSION_ID", "CURSOR_TRACE_ID"],
    hookDialect: HOOK_DIALECTS.byKey.Cursor,
    wakesIdle: false,
    source: "shipped",
  },
  {
    name: "copilot",
    title: "GitHub Copilot",
    agentName: "GitHub Copilot",
    level: HARNESS_PROFILE_LEVELS.byKey.L2,
    sessionEnv: "COPILOT_SESSION_ID",
    markers: ["GITHUB_COPILOT_CLI", "COPILOT_SESSION_ID"],
    hookDialect: HOOK_DIALECTS.byKey.Copilot,
    wakesIdle: false,
    source: "shipped",
  },
  {
    name: "antigravity",
    title: "Antigravity",
    agentName: "Antigravity",
    level: HARNESS_PROFILE_LEVELS.byKey.L1,
    sessionEnv: "ANTIGRAVITY_CONVERSATION_ID",
    markers: ["ANTIGRAVITY_AGENT", "ANTIGRAVITY_CONVERSATION_ID", "ANTIGRAVITY_CLI"],
    hookDialect: HOOK_DIALECTS.byKey.Antigravity,
    wakesIdle: true,
    nudge: {
      command: ["agentapi"],
      args: ["send-message", "${session}", "${text}"],
      envFile: {
        dir: "~/.gemini/antigravity/daemon",
        pattern: "hub_*.json",
        pidField: "pid",
      },
    },
    source: "shipped",
  },
  {
    name: "opencode",
    title: "OpenCode",
    agentName: "OpenCode",
    level: HARNESS_PROFILE_LEVELS.byKey.L2,
    sessionEnv: "OPENCODE_SESSION_ID",
    markers: ["OPENCODE", "OPENCODE_SESSION_ID"],
    hookDialect: HOOK_DIALECTS.byKey.ClaudeCode,
    wakesIdle: false,
    source: "shipped",
  },
  {
    name: "pi",
    title: "Pi",
    agentName: "Pi",
    level: HARNESS_PROFILE_LEVELS.byKey.L3,
    sessionEnv: "PI_SESSION_ID",
    markers: ["PI_SESSION_ID", "PI_CODING_AGENT_DIR"],
    wakesIdle: false,
    source: "shipped",
  },
];

export const SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME: Readonly<Record<string, HarnessWakeProfile>> =
  Object.fromEntries(SHIPPED_HARNESS_WAKE_PROFILES.map((profile) => [profile.name, profile]));

/**
 * Resolves the graceful cancel acknowledgment timeout in milliseconds by ADE harness level
 * (`L1=30s`, `L2=120s`, `L3=600s`). Unknown/custom harnesses default conservatively to `L3`.
 */
export function resolveCancelAckTimeoutMs(
  adeKind: string | null | undefined,
  profilesByName: Readonly<Record<string, Pick<HarnessWakeProfile, "level">>> = SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME,
): number {
  const normalized = normalizeHostKind(adeKind);
  const level = profilesByName[normalized]?.level ?? "L3";
  return CANCEL_ACK_TIMEOUTS_BY_LEVEL[level];
}

const ACTIVE_MENTION_BINDING_STATUSES: ReadonlySet<AdeThreadStatus> =
  /*#__PURE__*/ defineLiteralSubset(ADE_THREAD_STATUSES, [
    "queued",
    "running",
    "waiting_input",
  ]).set;

export interface MentionTargetCandidate {
  readonly bindingId: ThreadBindingId;
  readonly status?: AdeThreadStatus | undefined;
  readonly releasedAt?: string | null | undefined;
}

export interface ResolveMentionTargetInput {
  readonly delegatedBindingId?: ThreadBindingId | null | undefined;
  readonly delegatedBinding?:
    | MentionTargetCandidate
    | Pick<AdeThreadBinding, "id" | "status" | "releasedAt">
    | null
    | undefined;
  readonly delegatedBindingActive?: boolean | undefined;
  readonly projectLeadBindingId?: ThreadBindingId | null | undefined;
  readonly projectLeadBinding?:
    | MentionTargetCandidate
    | Pick<AdeThreadBinding, "id" | "status" | "releasedAt">
    | null
    | undefined;
  readonly projectLeadBindingActive?: boolean | undefined;
}

export type MentionRoutingResult =
  | {
      readonly kind: "routed";
      readonly tier: "task_delegate" | "project_lead";
      readonly bindingId: ThreadBindingId;
    }
  | {
      readonly kind: "skipped";
      readonly reason: "no_active_agent";
    };

function resolveActiveBindingCandidate(
  id: ThreadBindingId | null | undefined,
  record:
    | MentionTargetCandidate
    | Pick<AdeThreadBinding, "id" | "status" | "releasedAt">
    | null
    | undefined,
  activeFlag: boolean | undefined,
): ThreadBindingId | null {
  if (activeFlag === false) {
    return null;
  }
  const bindingId = record
    ? "bindingId" in record
      ? record.bindingId
      : record.id
    : id;
  if (!bindingId) {
    return null;
  }
  if (record) {
    if (record.releasedAt != null) {
      return null;
    }
    if (record.status !== undefined && !ACTIVE_MENTION_BINDING_STATUSES.has(record.status)) {
      return null;
    }
  }
  return bindingId;
}

/**
 * Strict 3-tier `@agent` mention routing contract (never broadcasts):
 * 1) Active `delegatedBinding` on the target task -> unique route;
 * 2) Active `projectLeadBinding` on the parent project -> unique route;
 * 3) Otherwise `{ kind: "skipped", reason: "no_active_agent" }`.
 */
export function resolveMentionTarget(input: ResolveMentionTargetInput): MentionRoutingResult {
  const taskDelegateId = resolveActiveBindingCandidate(
    input.delegatedBindingId,
    input.delegatedBinding,
    input.delegatedBindingActive,
  );
  if (taskDelegateId) {
    return {
      kind: "routed",
      tier: "task_delegate",
      bindingId: taskDelegateId,
    };
  }

  const projectLeadId = resolveActiveBindingCandidate(
    input.projectLeadBindingId,
    input.projectLeadBinding,
    input.projectLeadBindingActive,
  );
  if (projectLeadId) {
    return {
      kind: "routed",
      tier: "project_lead",
      bindingId: projectLeadId,
    };
  }

  return {
    kind: "skipped",
    reason: "no_active_agent",
  };
}

/**
 * Prevents cross-agent wake loops by dropping wakes once hop depth reaches `MAX_WAKE_HOP` (2)
 * or root-chain hops reach `MAX_WAKE_RECENT_ROOT_HOPS` (3).
 */
export function shouldSkipWakeLoop(input: {
  readonly hop: number;
  readonly recentRootHops: number;
}): boolean {
  return input.hop >= MAX_WAKE_HOP || input.recentRootHops >= MAX_WAKE_RECENT_ROOT_HOPS;
}

const WAKE_SENDER_TRUST_RANK: Readonly<Record<WakeSenderKind, number>> = {
  collaborator: 0,
  system: 1,
  owner: 2,
};

/**
 * Picks the least-trusted sender classification when coalescing consecutive wake events.
 */
export function pickLeastTrustedWakeSender(
  a: WakeSenderKind,
  b: WakeSenderKind,
): WakeSenderKind {
  return WAKE_SENDER_TRUST_RANK[a] <= WAKE_SENDER_TRUST_RANK[b] ? a : b;
}

export type HookDialectResponse = Record<string, unknown>;

type HookWakeSummaryItem = Pick<WakeEnvelope, "id" | "formattedPromptText" | "summary">;

type HookDialectFormatter = (ctx: {
  readonly eventName: string;
  readonly normalizedEvent: string;
  readonly combinedContext: string;
  readonly wakes: readonly HookWakeSummaryItem[];
}) => HookDialectResponse;

export const HOOK_DIALECT_FORMATTERS: Readonly<Record<BuiltinHookDialect, HookDialectFormatter>> = {
  "claude-code": ({ eventName, normalizedEvent, combinedContext }) =>
    normalizedEvent === "stop"
      ? { decision: "block", reason: combinedContext }
      : {
          hookSpecificOutput: {
            hookEventName: eventName,
            additionalContext: combinedContext,
          },
        },
  cursor: ({ normalizedEvent, combinedContext }) =>
    normalizedEvent === "stop"
      ? { followup_message: combinedContext }
      : { additional_context: combinedContext },
  copilot: ({ normalizedEvent, combinedContext }) => {
    if (normalizedEvent === "agentstop" || normalizedEvent === "stop") {
      return { decision: "block", reason: combinedContext };
    }
    if (
      normalizedEvent === "userprompttransformed" ||
      normalizedEvent === "userpromptsubmitted"
    ) {
      return { modifiedTransformedPrompt: combinedContext };
    }
    return { additionalContext: combinedContext };
  },
  antigravity: ({ normalizedEvent, combinedContext, wakes }) =>
    normalizedEvent === "stop"
      ? { decision: "continue", reason: combinedContext }
      : {
          injectSteps: wakes.map((wake) => ({
            role: "system",
            content: wake.formattedPromptText,
            wakeId: wake.id,
          })),
        },
};

/**
 * Formats pending wake envelopes into the exact JSON payload expected by each ADE hook dialect.
 */
export function formatHookDialectResponse(
  dialect: BuiltinHookDialect,
  eventName: string,
  wakes: readonly HookWakeSummaryItem[],
): HookDialectResponse {
  if (wakes.length === 0) {
    return {};
  }
  const normalizedEvent = eventName.trim().toLowerCase();
  const combinedContext = wakes.map((w) => w.formattedPromptText).join("\n\n---\n\n");
  return HOOK_DIALECT_FORMATTERS[dialect]({
    eventName,
    normalizedEvent,
    combinedContext,
    wakes,
  });
}
