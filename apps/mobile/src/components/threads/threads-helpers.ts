import type {
  AdeThreadBinding,
  AdeThreadStatus,
  Space,
  SpaceId,
} from "@inkade/core";
import { ADE_THREAD_STATUSES, TOKEN_PERMISSIONS } from "@inkade/core";

export {
  buildThreadDiffViewModel,
  buildUnifiedDiffLines,
  buildUnifiedDiffLinesFromTokens,
  parseUnifiedDiffFence,
  stripDiffCodeFences,
  type ThreadDiffLine,
  type ThreadDiffLineKind,
  type ThreadDiffPair,
  type ThreadDiffViewModel,
} from "./thread-diff-helpers.ts";

export const THREAD_FILTER_TABS = ["waiting", "running", "done", "all"] as const;
export type ThreadFilterTab = (typeof THREAD_FILTER_TABS)[number];

export type ThreadStatusLabelKey =
  | "common.statusQueued"
  | "common.statusRunning"
  | "common.statusWaitingInput"
  | "common.statusCompleted"
  | "common.statusFailed"
  | "common.statusArchived"
  | "editor.adeStatusCanceled"
  | "editor.adeStatusExpired";

export type ThreadFilterLabelKey =
  | "mobile.threads.filterWaiting"
  | "mobile.threads.filterRunning"
  | "mobile.threads.filterDone"
  | "mobile.threads.filterAll";

export type ThreadStatusBadgeKind =
  | "waiting_approval"
  | "running"
  | "completed"
  | "failed"
  | "archived"
  | "canceled"
  | "expired"
  | "queued";

export interface ThreadTitleHierarchy {
  readonly emphasized: boolean;
  readonly fontWeight: "600" | "500";
  readonly tone: "foreground" | "recessed";
}

export type ThreadScopePosture = "read_only" | "approval_gated" | "writable";

export type ThreadScopePostureLabelKey =
  | "mobile.threads.scopeReadOnly"
  | "mobile.threads.scopeApprovalGated"
  | "mobile.threads.scopeWritable";

export interface ThreadScopeSummary {
  readonly posture: ThreadScopePosture;
  readonly postureLabelKey: ThreadScopePostureLabelKey;
  readonly spaceTitle: string | null;
  readonly allSpaces: boolean;
  readonly spaceCount: number | null;
  readonly denyHardDelete: boolean;
  readonly spaceFallbackKey: "mobile.threads.scopeAllSpaces";
}

export interface ResolveThreadScopeOptions {
  readonly targetSpaceId?: SpaceId | null | undefined;
}

export interface ThreadRowMetadataInput {
  readonly hostDisplayName: string;
  readonly statusLabel: string;
  readonly badgeKind: ThreadStatusBadgeKind;
  readonly targetLabel: string;
  readonly spaceTitle?: string | null | undefined;
}

const STATUS_PRIORITY: Readonly<Record<AdeThreadStatus, number>> = {
  waiting_input: 0,
  running: 1,
  queued: 2,
  failed: 3,
  completed: 4,
  archived: 5,
  canceled: 6,
  expired: 7,
};

export function resolveThreadTargetLabel(
  binding: Pick<AdeThreadBinding, "target" | "targetTitle">,
): string {
  return binding.targetTitle?.trim() || binding.target.entityId;
}

export function resolveThreadStatusLabelKey(status: AdeThreadStatus): ThreadStatusLabelKey {
  switch (status) {
    case ADE_THREAD_STATUSES.byKey.Queued:
      return "common.statusQueued";
    case ADE_THREAD_STATUSES.byKey.Running:
      return "common.statusRunning";
    case ADE_THREAD_STATUSES.byKey.WaitingInput:
      return "common.statusWaitingInput";
    case ADE_THREAD_STATUSES.byKey.Completed:
      return "common.statusCompleted";
    case ADE_THREAD_STATUSES.byKey.Failed:
      return "common.statusFailed";
    case ADE_THREAD_STATUSES.byKey.Archived:
      return "common.statusArchived";
    case ADE_THREAD_STATUSES.byKey.Canceled:
      return "editor.adeStatusCanceled";
    case ADE_THREAD_STATUSES.byKey.Expired:
      return "editor.adeStatusExpired";
  }
}

export function resolveThreadFilterLabelKey(tab: ThreadFilterTab): ThreadFilterLabelKey {
  switch (tab) {
    case "waiting":
      return "mobile.threads.filterWaiting";
    case "running":
      return "mobile.threads.filterRunning";
    case "done":
      return "mobile.threads.filterDone";
    case "all":
      return "mobile.threads.filterAll";
  }
}

/** Returns true when the binding has an active approval request that has not yet been decided. */
export function hasPendingActionableApproval(
  binding: Pick<AdeThreadBinding, "pendingApproval">,
): boolean {
  return Boolean(binding.pendingApproval && binding.pendingApproval.decision == null);
}

/** Steering is available while a thread is queued, running, or waiting for human input. */
export function isThreadSteerable(status: AdeThreadStatus): boolean {
  return status === ADE_THREAD_STATUSES.byKey.Queued || status === ADE_THREAD_STATUSES.byKey.Running || status === ADE_THREAD_STATUSES.byKey.WaitingInput;
}

/** Failed threads expose a retry action that requeues the binding. */
export function canRetryThreadBinding(binding: Pick<AdeThreadBinding, "status">): boolean {
  return binding.status === ADE_THREAD_STATUSES.byKey.Failed;
}

export type BindingEndActionKind = "stop" | "remove";

/**
 * Resolves mutually exclusive end action semantics: active bindings stop (`cancel`),
 * finished bindings remove their record (`archive`), and archived bindings expose neither.
 */
export function resolveBindingEndActionKind(status: AdeThreadStatus): BindingEndActionKind | null {
  if (isThreadSteerable(status)) return "stop";
  if (status === ADE_THREAD_STATUSES.byKey.Archived) return null;
  return "remove";
}

/** Archived threads no longer expose the archive action. */
export function canArchiveThreadBinding(binding: Pick<AdeThreadBinding, "status">): boolean {
  return resolveBindingEndActionKind(binding.status) === "remove" || isThreadSteerable(binding.status);
}

/** Maps an ADE binding status into the mobile Threads filter tabs. */
export function matchesThreadFilter(status: AdeThreadStatus, filter: ThreadFilterTab): boolean {
  switch (filter) {
    case "waiting":
      return status === ADE_THREAD_STATUSES.byKey.WaitingInput || status === ADE_THREAD_STATUSES.byKey.Queued;
    case "running":
      return status === ADE_THREAD_STATUSES.byKey.Running;
    case "done":
      return (
        status === ADE_THREAD_STATUSES.byKey.Completed ||
        status === ADE_THREAD_STATUSES.byKey.Failed ||
        status === ADE_THREAD_STATUSES.byKey.Archived ||
        status === ADE_THREAD_STATUSES.byKey.Canceled ||
        status === ADE_THREAD_STATUSES.byKey.Expired
      );
    case "all":
      return true;
  }
}

/** Counts bindings per filter tab for chip badges. */
export function countThreadsByFilter(
  bindings: readonly AdeThreadBinding[],
): Readonly<Record<ThreadFilterTab, number>> {
  let waiting = 0;
  let running = 0;
  let done = 0;
  for (const item of bindings) {
    if (matchesThreadFilter(item.status, "waiting")) waiting += 1;
    if (matchesThreadFilter(item.status, "running")) running += 1;
    if (matchesThreadFilter(item.status, "done")) done += 1;
  }
  return { waiting, running, done, all: bindings.length };
}

/** Filters and sorts ADE thread bindings (waiting/unread surface first, then most recently synced). */
export function filterAndSortThreadBindings(
  bindings: readonly AdeThreadBinding[],
  filter: ThreadFilterTab,
  adeKindFilter?: string | null,
): readonly AdeThreadBinding[] {
  const normalizedAde = adeKindFilter?.trim().toLowerCase() ?? "";
  return bindings
    .filter((item) => {
      if (normalizedAde && item.adeKind.toLowerCase() !== normalizedAde) return false;
      return matchesThreadFilter(item.status, filter);
    })
    .slice()
    .sort((a, b) => {
      const rankDiff = STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status];
      if (rankDiff !== 0) return rankDiff;
      if (a.unreadResult !== b.unreadResult) return a.unreadResult ? -1 : 1;
      return b.lastSyncedAt.localeCompare(a.lastSyncedAt);
    });
}

/** Resolves a deep-link `?threadId=` optionally narrowed by `?ade=`. */
export function findThreadBindingByDeepLink(
  bindings: readonly AdeThreadBinding[],
  threadId: string | undefined,
  adeKind?: string,
): AdeThreadBinding | undefined {
  const cleanThreadId = threadId?.trim();
  if (!cleanThreadId) return undefined;
  const cleanAde = adeKind?.trim().toLowerCase() ?? "";

  const exactWithAde = cleanAde
    ? bindings.find(
        (b) =>
          b.adeKind.toLowerCase() === cleanAde &&
          (b.id === cleanThreadId || b.externalThreadId === cleanThreadId),
      )
    : undefined;
  return exactWithAde ?? bindings.find((b) => b.id === cleanThreadId || b.externalThreadId === cleanThreadId);
}

/** Classifies a thread binding into its Linear-style avatar status micro-badge state. */
export function resolveThreadStatusBadgeKind(binding: AdeThreadBinding): ThreadStatusBadgeKind {
  if (hasPendingActionableApproval(binding) || binding.status === ADE_THREAD_STATUSES.byKey.WaitingInput) {
    return "waiting_approval";
  }
  switch (binding.status) {
    case ADE_THREAD_STATUSES.byKey.Running:
      return "running";
    case ADE_THREAD_STATUSES.byKey.Completed:
      return "completed";
    case ADE_THREAD_STATUSES.byKey.Failed:
      return "failed";
    case ADE_THREAD_STATUSES.byKey.Archived:
      return "archived";
    case ADE_THREAD_STATUSES.byKey.Canceled:
      return "canceled";
    case ADE_THREAD_STATUSES.byKey.Expired:
      return "expired";
    default:
      return "queued";
  }
}

/** Determines title luminance and weight hierarchy for active vs completed threads. */
export function resolveThreadTitleHierarchy(binding: AdeThreadBinding): ThreadTitleHierarchy {
  const isAttention =
    binding.unreadResult ||
    hasPendingActionableApproval(binding) ||
    binding.status === ADE_THREAD_STATUSES.byKey.WaitingInput ||
    binding.status === ADE_THREAD_STATUSES.byKey.Running ||
    binding.status === ADE_THREAD_STATUSES.byKey.Queued ||
    binding.status === ADE_THREAD_STATUSES.byKey.Failed;

  return isAttention
    ? { emphasized: true, fontWeight: "600", tone: "foreground" }
    : { emphasized: false, fontWeight: "500", tone: "recessed" };
}

/**
 * Classifies an external thread binding's 3-state scope posture strictly from
 * server-projected `binding.tokenScopeSummary` (returns `null` when unavailable).
 */
export function resolveThreadScopePosture(
  binding: Pick<AdeThreadBinding, "tokenScopeSummary" | "status" | "pendingApproval">,
): ThreadScopePosture | null {
  const summary = binding.tokenScopeSummary;
  if (!summary) return null;
  if (summary.readOnly || summary.permission === TOKEN_PERMISSIONS.byKey.Read || summary.permission === TOKEN_PERMISSIONS.byKey.Append) {
    return "read_only";
  }
  if (hasPendingActionableApproval(binding) || binding.status === ADE_THREAD_STATUSES.byKey.WaitingInput) {
    return "approval_gated";
  }
  return "writable";
}

function resolveScopePostureLabelKey(posture: ThreadScopePosture): ThreadScopePostureLabelKey {
  if (posture === "read_only") return "mobile.threads.scopeReadOnly";
  if (posture === "approval_gated") return "mobile.threads.scopeApprovalGated";
  return "mobile.threads.scopeWritable";
}

/** Resolves the Scope Permission Shield summary strictly from `binding.tokenScopeSummary`. */
export function resolveThreadScopeSummary(
  binding: AdeThreadBinding,
  spaces: readonly Space[],
  options: ResolveThreadScopeOptions = {},
): ThreadScopeSummary | null {
  const summary = binding.tokenScopeSummary;
  const posture = resolveThreadScopePosture(binding);
  if (!summary || !posture) {
    return null;
  }
  const activeSpaces = spaces.filter((space) => !space.archivedAt);
  const resolvedSpaceId = options.targetSpaceId ?? binding.spaceId;
  let spaceTitle: string | null = null;
  if (!summary.allSpaces) {
    if (resolvedSpaceId) {
      const matched =
        activeSpaces.find((space) => space.id === resolvedSpaceId) ??
        spaces.find((space) => space.id === resolvedSpaceId);
      spaceTitle = matched?.name ?? null;
    }
    if (!spaceTitle && summary.spaceCount === 1 && activeSpaces.length === 1) {
      spaceTitle = activeSpaces[0]!.name;
    }
  }

  return {
    posture,
    postureLabelKey: resolveScopePostureLabelKey(posture),
    spaceTitle,
    allSpaces: summary.allSpaces,
    spaceCount: summary.allSpaces ? null : summary.spaceCount,
    denyHardDelete: summary.denyHardDelete,
    spaceFallbackKey: "mobile.threads.scopeAllSpaces",
  };
}

/** Formats the quiet Line 2 metadata string for Style 1 borderless Thread rows. */
export function buildThreadRowMetadataLine(input: ThreadRowMetadataInput): string {
  const parts: string[] = [];
  const host = input.hostDisplayName.trim();
  const status = input.statusLabel.trim();
  const target = input.targetLabel.trim();
  const space = input.spaceTitle?.trim() ?? "";

  if (host) parts.push(host);
  if (status && input.badgeKind !== "completed" && input.badgeKind !== "archived") {
    parts.push(status);
  }
  if (target) parts.push(target);
  else if (space) parts.push(space);
  return parts.join(" · ");
}
