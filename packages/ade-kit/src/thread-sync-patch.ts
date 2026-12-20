import {
  ADE_THREAD_STATUSES,
  resolveCancelAckTimeoutMs,
  truncateText,
  type AdeThreadBinding,
  type AdeThreadStatus,
  type AgentPendingApproval,
  type AgentStepItem,
  type HarnessWakeProfile,
  type UpdateThreadBindingInput,
} from "@inkade/core";

export type HostThreadLifecycleStatus = AdeThreadStatus;

export interface HostThreadTransition {
  readonly status: HostThreadLifecycleStatus;
  readonly title?: string | null | undefined;
  readonly summary?: string | null | undefined;
  readonly deepLink?: string | null | undefined;
  readonly unreadResult?: boolean | undefined;
  readonly progressSteps?: readonly AgentStepItem[] | undefined;
  readonly pendingApproval?: AgentPendingApproval | null | undefined;
  readonly lastAckAt?: string | null | undefined;
  readonly cancelRequestedAt?: string | null | undefined;
  readonly leaseExpiresAt?: string | null | undefined;
  readonly releasedAt?: string | null | undefined;
}

export interface HostThreadSnapshot {
  readonly externalThreadId: string;
  readonly status: HostThreadLifecycleStatus;
  readonly title?: string | null | undefined;
  readonly summary?: string | null | undefined;
  readonly deepLink?: string | null | undefined;
  readonly progressSteps?: readonly AgentStepItem[] | undefined;
  readonly pendingApproval?: AgentPendingApproval | null | undefined;
}

export interface SyncedSnapshot {
  status: AdeThreadStatus;
  lastSummary: string | null;
  title: string;
  deepLink: string | null;
  unreadResult: boolean;
  progressStepsJson: string | undefined;
  pendingApprovalJson: string | undefined;
  lastAckAt: string | null;
  cancelRequestedAt: string | null;
  leaseExpiresAt: string | null;
  releasedAt: string | null;
}

/**
 * Resolves the graceful cancel acknowledgment timeout (ms) for an ADE thread binding.
 */
export function resolveBindingCancelTimeoutMs(
  binding: Pick<AdeThreadBinding, "adeKind">,
  profilesByName?: Readonly<Record<string, Pick<HarnessWakeProfile, "level">>>,
): number {
  return resolveCancelAckTimeoutMs(binding.adeKind, profilesByName);
}

export const DEFAULT_DEBOUNCE_MS = 150;
export const DEFAULT_MAX_SUMMARY_LENGTH = 240;
const MAX_BINDING_TITLE_CHARS = 300;

/**
 * Normalizes whitespace and truncates an assistant reply into a concise single-line summary.
 */
export function truncateAssistantSummary(
  text: string | null | undefined,
  maxLength = DEFAULT_MAX_SUMMARY_LENGTH,
): string | null {
  if (typeof text !== "string") return null;
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (!collapsed) return null;
  return truncateText(collapsed, maxLength);
}

function shouldMarkUnreadForStatus(status: AdeThreadStatus): boolean {
  return status === ADE_THREAD_STATUSES.byKey.Completed || status === ADE_THREAD_STATUSES.byKey.WaitingInput || status === ADE_THREAD_STATUSES.byKey.Failed;
}

export function snapshotFromBinding(binding: AdeThreadBinding): SyncedSnapshot {
  return {
    status: binding.status,
    lastSummary: binding.lastSummary,
    title: binding.title,
    deepLink: binding.deepLink,
    unreadResult: binding.unreadResult,
    progressStepsJson:
      binding.progressSteps !== undefined ? JSON.stringify(binding.progressSteps) : undefined,
    pendingApprovalJson:
      binding.pendingApproval !== undefined ? JSON.stringify(binding.pendingApproval) : undefined,
    lastAckAt: binding.lastAckAt ?? null,
    cancelRequestedAt: binding.cancelRequestedAt ?? null,
    leaseExpiresAt: binding.leaseExpiresAt ?? null,
    releasedAt: binding.releasedAt ?? null,
  };
}

export function computeThreadSyncPatch(
  baseline: SyncedSnapshot,
  transition: HostThreadTransition,
  maxSummaryLength: number,
  now: () => string,
): { next: SyncedSnapshot; patch: UpdateThreadBindingInput } | null {
  const nextSummary =
    transition.summary !== undefined
      ? truncateAssistantSummary(transition.summary, maxSummaryLength)
      : baseline.lastSummary;

  const trimmedTitle =
    typeof transition.title === "string" && transition.title.trim().length > 0
      ? transition.title.trim().slice(0, MAX_BINDING_TITLE_CHARS)
      : baseline.title;

  const nextDeepLink =
    transition.deepLink !== undefined ? transition.deepLink : baseline.deepLink;

  const nextUnread =
    transition.unreadResult !== undefined
      ? transition.unreadResult
      : transition.status !== baseline.status && shouldMarkUnreadForStatus(transition.status)
        ? true
        : baseline.unreadResult;

  const nextProgressStepsJson =
    transition.progressSteps !== undefined
      ? JSON.stringify(transition.progressSteps)
      : baseline.progressStepsJson;

  const nextPendingApprovalJson =
    transition.pendingApproval !== undefined
      ? JSON.stringify(transition.pendingApproval)
      : baseline.pendingApprovalJson;

  const nextLastAckAt =
    transition.lastAckAt !== undefined ? transition.lastAckAt : baseline.lastAckAt;
  const nextCancelRequestedAt =
    transition.cancelRequestedAt !== undefined
      ? transition.cancelRequestedAt
      : baseline.cancelRequestedAt;
  const nextLeaseExpiresAt =
    transition.leaseExpiresAt !== undefined ? transition.leaseExpiresAt : baseline.leaseExpiresAt;
  const nextReleasedAt =
    transition.releasedAt !== undefined ? transition.releasedAt : baseline.releasedAt;

  const patchFields: {
    status?: AdeThreadStatus;
    lastSummary?: string | null;
    title?: string;
    deepLink?: string | null;
    unreadResult?: boolean;
    progressSteps?: UpdateThreadBindingInput["progressSteps"];
    pendingApproval?: AgentPendingApproval | null;
    lastAckAt?: string | null;
    cancelRequestedAt?: string | null;
    leaseExpiresAt?: string | null;
    releasedAt?: string | null;
  } = {};

  if (transition.status !== baseline.status) patchFields.status = transition.status;
  if (nextSummary !== baseline.lastSummary) patchFields.lastSummary = nextSummary;
  if (trimmedTitle !== baseline.title) patchFields.title = trimmedTitle;
  if (nextDeepLink !== baseline.deepLink) patchFields.deepLink = nextDeepLink;
  if (nextUnread !== baseline.unreadResult) patchFields.unreadResult = nextUnread;
  if (nextLastAckAt !== baseline.lastAckAt) patchFields.lastAckAt = nextLastAckAt;
  if (nextCancelRequestedAt !== baseline.cancelRequestedAt) {
    patchFields.cancelRequestedAt = nextCancelRequestedAt;
  }
  if (nextLeaseExpiresAt !== baseline.leaseExpiresAt) {
    patchFields.leaseExpiresAt = nextLeaseExpiresAt;
  }
  if (nextReleasedAt !== baseline.releasedAt) patchFields.releasedAt = nextReleasedAt;
  if (
    transition.progressSteps !== undefined &&
    nextProgressStepsJson !== baseline.progressStepsJson
  ) {
    patchFields.progressSteps = transition.progressSteps.map((step) => ({
      id: step.id,
      label: step.label,
      status: step.status,
      ...(step.durationMs !== undefined ? { durationMs: step.durationMs } : {}),
      ...(step.sources !== undefined
        ? { sources: step.sources.map((src) => ({ ...src })) }
        : {}),
    }));
  }
  if (
    transition.pendingApproval !== undefined &&
    nextPendingApprovalJson !== baseline.pendingApprovalJson
  ) {
    patchFields.pendingApproval = transition.pendingApproval;
  }

  if (Object.keys(patchFields).length === 0) {
    return null;
  }

  return {
    next: {
      status: transition.status,
      lastSummary: nextSummary,
      title: trimmedTitle,
      deepLink: nextDeepLink,
      unreadResult: nextUnread,
      progressStepsJson: nextProgressStepsJson,
      pendingApprovalJson: nextPendingApprovalJson,
      lastAckAt: nextLastAckAt,
      cancelRequestedAt: nextCancelRequestedAt,
      leaseExpiresAt: nextLeaseExpiresAt,
      releasedAt: nextReleasedAt,
    },
    patch: {
      ...patchFields,
      lastSyncedAt: now(),
    },
  };
}
