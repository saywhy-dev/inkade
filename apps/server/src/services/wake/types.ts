import type {
  AdeKind,
  AuditPrincipalKind,
  EntityCommentId,
  EntityRef,
  HarnessWakeProfile,
  OutlineNodeId,
  ThreadBindingId,
  WakeEventId,
  WakeReason,
  WakeSenderKind,
  WorkspaceId,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import { AUDIT_PRINCIPAL_KINDS } from "@inkade/core";

export const WAKE_COALESCE_WINDOW_MS = 1_500;
export const WAKE_RATE_LIMIT_MAX_PER_MIN = 20;
export const WAKE_RATE_LIMIT_WINDOW_MS = 60_000;
export const WAKE_ROOT_HOPS_WINDOW_MS = 60 * 60 * 1_000;
export const DEFAULT_WAIT_TIMEOUT_MS = 25_000;
export const MAX_WAIT_TIMEOUT_MS = 30_000;
export const WAKE_PENDING_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1_000;
export const WAKE_TRASHED_SWEEP_LIMIT = 200;
export const WAKE_SWEEP_INTERVAL_MS = 30_000;
export const WAKE_SPACE_CACHE_TTL_MS = 10_000;
export const WAKE_SPACE_CACHE_MAX_ENTRIES = 256;

/** Bridge sessions keep their owning token in `capabilities` so wakes can be addressed to it. */
export const BRIDGE_TOKEN_CAPABILITY_KEY = "inkadeTokenId";

/**
 * The kernel slice wake enqueue/delivery/claiming/sweeping needs. Every wake path re-authorizes its
 * polymorphic target, so the object, work and prose-tree stores plus the instance-scoped cached
 * space tree are all required together.
 */
export type WakeServiceKernel = Pick<
  InkadeDbKernel,
  | "tx"
  | "object"
  | "work"
  | "proseTree"
  | "workspaceAuth"
  | "getCachedWorkspaceSpaces"
>;

/** Thread-binding persistence plus the polymorphic target authorization it delegates to. */
export type ThreadBindingServiceKernel = Pick<
  InkadeDbKernel,
  | "tx"
  | "object"
  | "work"
  | "proseTree"
  | "getCachedWorkspaceSpaces"
>;

export interface WakeServiceOptions {
  readonly sweepIntervalMs?: number | undefined;
  readonly cancelAckProfiles?:
    | Readonly<Record<string, Pick<HarnessWakeProfile, "level">>>
    | undefined;
}

export interface WakeMaintenanceSweepResult {
  readonly sweptWorkspaces: number;
  readonly skippedTrashedCount: number;
  readonly expiredPendingCount: number;
  readonly forceReleasedBindings: number;
  readonly revertedTasks: number;
}

export interface EnqueueWakeInput {
  readonly target: EntityRef;
  readonly bindingId?: ThreadBindingId | null | undefined;
  readonly bridgeSessionId?: string | null | undefined;
  readonly targetAdeKind?: AdeKind | null | undefined;
  readonly targetExternalThreadId?: string | null | undefined;
  readonly targetWorkspacePath?: string | null | undefined;
  readonly nodeId?: OutlineNodeId | null | undefined;
  readonly commentId?: EntityCommentId | null | undefined;
  readonly rootWakeId?: WakeEventId | null | undefined;
  readonly hop?: number | undefined;
  readonly senderPrincipalId?: string | null | undefined;
  readonly senderBindingId?: ThreadBindingId | null | undefined;
  readonly senderExternalThreadId?: string | null | undefined;
  readonly reason: WakeReason;
  readonly senderKind?: WakeSenderKind | undefined;
  readonly senderName?: string | undefined;
  readonly summary: string;
  readonly messageText: string;
}

const FEEDBACK_START_TAG = "<inkade_wake_feedback>\n";
const FEEDBACK_END_TAG = "\n</inkade_wake_feedback>";

export function extractWakeFeedbackBody(formattedPromptText: string): string {
  const startIdx = formattedPromptText.indexOf(FEEDBACK_START_TAG);
  const endIdx = formattedPromptText.lastIndexOf(FEEDBACK_END_TAG);
  if (startIdx >= 0 && endIdx > startIdx) {
    return formattedPromptText
      .slice(startIdx + FEEDBACK_START_TAG.length, endIdx)
      .replace(/&lt;(\/?inkade_wake_feedback)(?=[\s>/])/gi, "<$1");
  }
  return formattedPromptText;
}

export function readHeaderValue(
  headers: Headers | Readonly<Record<string, string | undefined>>,
  name: string,
): string | undefined {
  if (typeof (headers as Headers).get === "function") {
    return (headers as Headers).get(name) ?? undefined;
  }
  const record = headers as Readonly<Record<string, string | undefined>>;
  return record[name] ?? record[name.toLowerCase()];
}

export function buildWakeTargetRateLimitKey(
  workspaceId: WorkspaceId,
  bindingId: ThreadBindingId | string | null | undefined,
  target: EntityRef,
): string {
  return bindingId
    ? `${workspaceId}:bnd:${bindingId}`
    : `${workspaceId}:target:${target.entityType}:${target.entityId}`;
}

export function buildWakeSenderRateLimitKey(
  workspaceId: WorkspaceId,
  senderPrincipalId: string,
): string {
  return `${workspaceId}:sender:${senderPrincipalId}`;
}

export function resolvePrincipalSenderId(principal: {
  readonly kind: AuditPrincipalKind;
  readonly userId?: string;
  readonly tokenId?: string;
}): string {
  return principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User
    ? `user:${principal.userId ?? "unknown"}`
    : `token:${principal.tokenId ?? "unknown"}`;
}
