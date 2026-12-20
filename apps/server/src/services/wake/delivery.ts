import {
  AUDIT_PRINCIPAL_KINDS,
  InkadeError,
  resolveAllowedSpaceIds,
  type AckWakeEventInput,
  type PollWakeEventsInput,
  type Space,
  type WakeEnvelope,
  type WakeEventId,
  type WorkspaceId,
} from "@inkade/core";
import type { BridgeRequestContext, ExecutionContext } from "../../application/execution-context.ts";
import type { BoundedLruCache } from "../../lib/bounded-cache.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import { getAllWorkspaceSpaces } from "../scope-guard.ts";
import { isForeignSessionOp } from "./sessions.ts";
import {
  authorizeTargetEntity,
  batchLoadEntityTargets,
  evaluateLoadedTargetAccess,
  formatEntityRefKey,
  type LoadedEntityTarget,
} from "../entity-target-auth.ts";
import {
  DEFAULT_WAIT_TIMEOUT_MS,
  MAX_WAIT_TIMEOUT_MS,
  WAKE_PENDING_MAX_AGE_MS,
  type WakeServiceKernel,
} from "./types.ts";

interface MaybeReadTxRunner {
  readonly runInReadTx?: <T>(fn: () => Promise<T>) => Promise<T>;
}

async function resolveCachedWorkspaceSpaces(
  kernel: WakeServiceKernel,
  spaceCache: BoundedLruCache<WorkspaceId, readonly Space[]>,
  workspaceId: WorkspaceId,
  forceRefresh = false,
): Promise<readonly Space[]> {
  if (!forceRefresh) {
    const cached = spaceCache.get(workspaceId);
    if (cached) return cached;
  }
  const fresh = await getAllWorkspaceSpaces(kernel, workspaceId);
  spaceCache.set(workspaceId, fresh);
  return fresh;
}

function runReadStep<T>(tx: WakeServiceKernel["tx"], fn: () => Promise<T>): Promise<T> {
  const readCapable = tx as WakeServiceKernel["tx"] & MaybeReadTxRunner;
  if (typeof readCapable.runInReadTx === "function") {
    return readCapable.runInReadTx(fn);
  }
  return fn();
}

type WakePageOptions = NonNullable<Parameters<WakeServiceKernel["object"]["listPendingWakeEvents"]>[1]>;

type WakeScopeResolution =
  | { readonly foreign: true }
  | {
      readonly foreign: false;
      readonly allSpaces: readonly Space[];
      readonly pageOptions: WakePageOptions;
    };

async function validateAndLoadWakeScope(
  kernel: WakeServiceKernel,
  spaceCache: BoundedLruCache<WorkspaceId, readonly Space[]>,
  principal: Principal,
  input: PollWakeEventsInput,
  bridgeContext?: BridgeRequestContext,
): Promise<WakeScopeResolution> {
  const allSpaces = await resolveCachedWorkspaceSpaces(
    kernel,
    spaceCache,
    principal.workspaceId,
  );

  if (input.targetId && !input.targetType) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "targetType is required when filtering wake events by targetId",
    );
  }
  if (input.targetType && input.targetId) {
    await authorizeTargetEntity(
      kernel,
      principal,
      { entityType: input.targetType, entityId: input.targetId },
      "read",
      { allSpaces },
    );
  }

  if (input.bindingId) {
    const binding = await kernel.object.getThreadBindingById(
      principal.workspaceId,
      input.bindingId,
    );
    if (!binding) {
      throw new InkadeError("NOT_FOUND", `Thread binding "${input.bindingId}" not found`);
    }
    await authorizeTargetEntity(kernel, principal, binding.target, "read", { allSpaces });
  }

  const resolvedExternalThreadId = input.externalThreadId ?? bridgeContext?.sessionId;
  if (await isForeignSessionOp(kernel, principal, resolvedExternalThreadId)) {
    return { foreign: true };
  }

  const allowedSpaces = resolveAllowedSpaceIds(principal.scope, allSpaces);
  return {
    foreign: false,
    allSpaces,
    pageOptions: {
      adeKind: input.adeKind ?? bridgeContext?.host,
      externalThreadId: resolvedExternalThreadId,
      workspacePath: input.workspacePath ?? bridgeContext?.workspacePath,
      bindingId: input.bindingId,
      targetType: input.targetType,
      targetId: input.targetId,
      excludeTrashedEntities: true,
      ...(allowedSpaces === "*" ? {} : { allowedSpaceIds: [...allowedSpaces] }),
      limit: input.limit ?? 50,
    },
  };
}

function loadWakeCandidateBatch(
  kernel: WakeServiceKernel,
  principal: Principal,
  pageOptions: WakePageOptions,
  staleBeforeIso: string,
) {
  return runReadStep(kernel.tx, async () => {
    const pages = await Promise.all(
      principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token
        ? [
            kernel.object.listPendingWakeEvents(principal.workspaceId, {
              ...pageOptions,
              targetTokenId: principal.tokenId,
            }),
            kernel.object.listPendingWakeEvents(principal.workspaceId, {
              ...pageOptions,
              targetTokenId: null,
            }),
          ]
        : [kernel.object.listPendingWakeEvents(principal.workspaceId, pageOptions)],
    );

    const limit = pageOptions.limit ?? 50;
    const sortedCandidates = pages
      .flat()
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(0, limit);
    const freshCandidates = sortedCandidates.filter((w) => w.createdAt >= staleBeforeIso);
    const sawStale = freshCandidates.length < sortedCandidates.length;
    const wasPageFull = sortedCandidates.length >= limit;

    if (freshCandidates.length === 0) {
      return {
        candidates: freshCandidates,
        targetCache: new Map<string, LoadedEntityTarget>(),
        sawStale,
        wasPageFull,
      };
    }

    const loadedMap = await batchLoadEntityTargets(
      kernel,
      principal.workspaceId,
      freshCandidates.map((w) => w.target),
    );
    return { candidates: freshCandidates, targetCache: loadedMap, sawStale, wasPageFull };
  });
}

async function filterAuthorizedWakeIds(
  kernel: WakeServiceKernel,
  spaceCache: BoundedLruCache<WorkspaceId, readonly Space[]>,
  principal: Principal,
  initialSpaces: readonly Space[],
  candidates: readonly WakeEnvelope[],
  targetCache: Map<string, LoadedEntityTarget>,
): Promise<readonly WakeEventId[]> {
  let allSpaces = initialSpaces;
  // Refresh the cached space hierarchy if a newly created space appears inside a candidate target.
  const knownSpaceIds = new Set(allSpaces.map((s) => s.id));
  const hasUnknownSpace = [...targetCache.values()].some((t) => !knownSpaceIds.has(t.spaceId));
  if (hasUnknownSpace) {
    allSpaces = await resolveCachedWorkspaceSpaces(
      kernel,
      spaceCache,
      principal.workspaceId,
      true,
    );
  }

  const authorizedIds: WakeEventId[] = [];
  for (const wake of candidates) {
    const loaded = targetCache.get(formatEntityRefKey(wake.target));
    if (evaluateLoadedTargetAccess(principal, loaded, "read", allSpaces)) {
      authorizedIds.push(wake.id);
    }
  }
  return authorizedIds;
}

type WakeCandidateAvailability = "foreign" | "ready" | "empty";

async function findWakeCandidateAvailabilityOp(
  kernel: WakeServiceKernel,
  spaceCache: BoundedLruCache<WorkspaceId, readonly Space[]>,
  principal: Principal,
  input: PollWakeEventsInput,
  bridgeContext?: BridgeRequestContext,
): Promise<WakeCandidateAvailability> {
  const scope = await validateAndLoadWakeScope(kernel, spaceCache, principal, input, bridgeContext);
  if (scope.foreign) {
    return "foreign";
  }

  const staleBeforeIso = new Date(Date.now() - WAKE_PENDING_MAX_AGE_MS).toISOString();
  const batch = await loadWakeCandidateBatch(kernel, principal, scope.pageOptions, staleBeforeIso);
  if (batch.candidates.length === 0) {
    // Hand a stale-only full page off to the transactional commit so it can expire and inspect past it.
    return batch.sawStale && batch.wasPageFull ? "ready" : "empty";
  }

  const authorizedIds = await filterAuthorizedWakeIds(
    kernel,
    spaceCache,
    principal,
    scope.allSpaces,
    batch.candidates,
    batch.targetCache,
  );
  return authorizedIds.length > 0 ? "ready" : "empty";
}

function waitForWorkspaceWakeSignal(
  workspaceWaiters: Map<string, Set<() => void>>,
  workspaceId: WorkspaceId,
  remainingMs: number,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    const existingWaiterSet = workspaceWaiters.get(workspaceId);
    const waiterSet = existingWaiterSet ?? new Set<() => void>();
    if (!existingWaiterSet) {
      workspaceWaiters.set(workspaceId, waiterSet);
    }

    const cleanup = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      waiterSet.delete(cleanup);
      if (waiterSet.size === 0) {
        workspaceWaiters.delete(workspaceId);
      }
      signal?.removeEventListener("abort", cleanup);
      resolve();
    };

    const timer = setTimeout(cleanup, remainingMs);
    waiterSet.add(cleanup);
    signal?.addEventListener("abort", cleanup, { once: true });
  });
}

export async function pollWakeEventsOp(
  kernel: WakeServiceKernel,
  spaceCache: BoundedLruCache<WorkspaceId, readonly Space[]>,
  principal: Principal,
  input: PollWakeEventsInput = {},
  bridgeContext?: BridgeRequestContext,
): Promise<readonly WakeEnvelope[]> {
  const scope = await validateAndLoadWakeScope(kernel, spaceCache, principal, input, bridgeContext);
  if (scope.foreign) {
    return [];
  }

  const staleBeforeIso = new Date(Date.now() - WAKE_PENDING_MAX_AGE_MS).toISOString();
  const initialBatch = await loadWakeCandidateBatch(
    kernel,
    principal,
    scope.pageOptions,
    staleBeforeIso,
  );
  let { candidates, targetCache } = initialBatch;
  if (initialBatch.sawStale) {
    await kernel.object.expireStalePendingWakeEvents(principal.workspaceId, staleBeforeIso);
    if (candidates.length === 0 && initialBatch.wasPageFull) {
      ({ candidates, targetCache } = await loadWakeCandidateBatch(
        kernel,
        principal,
        scope.pageOptions,
        staleBeforeIso,
      ));
    }
  }

  if (candidates.length === 0) {
    return [];
  }

  const authorizedIds = await filterAuthorizedWakeIds(
    kernel,
    spaceCache,
    principal,
    scope.allSpaces,
    candidates,
    targetCache,
  );
  if (authorizedIds.length === 0) {
    return [];
  }

  return kernel.object.claimPendingWakeEvents(principal.workspaceId, authorizedIds, {
    markDelivered: input.markDelivered,
  });
}

/**
 * Pure read-only long poll used in lock-free `prepare` phases: checks authorized non-stale
 * candidates in memory and awaits `workspaceWaiters` with zero DB writes (never expires stale
 * rows and never claims pending wakes).
 */
export async function waitForWakeCandidatesOp(params: {
  readonly kernel: WakeServiceKernel;
  readonly spaceCache: BoundedLruCache<WorkspaceId, readonly Space[]>;
  readonly workspaceWaiters: Map<string, Set<() => void>>;
  readonly principal: Principal;
  readonly input?: PollWakeEventsInput | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly bridgeContext?: BridgeRequestContext | undefined;
  readonly isDisposed?: (() => boolean) | undefined;
}): Promise<boolean> {
  const {
    kernel,
    spaceCache,
    workspaceWaiters,
    principal,
    input = {},
    signal,
    bridgeContext,
    isDisposed,
  } = params;
  if (signal?.aborted || isDisposed?.()) {
    return false;
  }
  const initial = await findWakeCandidateAvailabilityOp(
    kernel,
    spaceCache,
    principal,
    input,
    bridgeContext,
  );
  if (initial !== "empty") {
    return initial === "ready";
  }

  const timeoutMs = Math.min(
    Math.max(input.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS, 0),
    MAX_WAIT_TIMEOUT_MS,
  );
  if (timeoutMs <= 0 || signal?.aborted || isDisposed?.()) {
    return false;
  }

  const deadline = Date.now() + timeoutMs;
  while (!signal?.aborted && !isDisposed?.()) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      break;
    }

    await waitForWorkspaceWakeSignal(workspaceWaiters, principal.workspaceId, remaining, signal);
    if (signal?.aborted || isDisposed?.()) {
      return false;
    }

    const next = await findWakeCandidateAvailabilityOp(
      kernel,
      spaceCache,
      principal,
      input,
      bridgeContext,
    );
    if (next !== "empty") {
      return next === "ready";
    }
  }

  return false;
}

export async function waitWakeEventsOp(params: {
  readonly kernel: WakeServiceKernel;
  readonly spaceCache: BoundedLruCache<WorkspaceId, readonly Space[]>;
  readonly workspaceWaiters: Map<string, Set<() => void>>;
  readonly principal: Principal;
  readonly input?: PollWakeEventsInput | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly bridgeContext?: BridgeRequestContext | undefined;
  readonly isDisposed?: (() => boolean) | undefined;
}): Promise<readonly WakeEnvelope[]> {
  const {
    kernel,
    spaceCache,
    workspaceWaiters,
    principal,
    input = {},
    signal,
    bridgeContext,
    isDisposed,
  } = params;
  if (signal?.aborted || isDisposed?.()) {
    return [];
  }
  const immediate = await pollWakeEventsOp(kernel, spaceCache, principal, input, bridgeContext);
  if (immediate.length > 0) {
    return immediate;
  }

  const timeoutMs = Math.min(
    Math.max(input.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS, 0),
    MAX_WAIT_TIMEOUT_MS,
  );
  if (timeoutMs <= 0 || signal?.aborted || isDisposed?.()) {
    return [];
  }

  const deadline = Date.now() + timeoutMs;
  while (!signal?.aborted && !isDisposed?.()) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      break;
    }

    await waitForWorkspaceWakeSignal(workspaceWaiters, principal.workspaceId, remaining, signal);
    if (signal?.aborted || isDisposed?.()) {
      return [];
    }

    const polled = await pollWakeEventsOp(kernel, spaceCache, principal, input, bridgeContext);
    if (polled.length > 0) {
      return polled;
    }
  }

  return [];
}

export async function ackWakeEventOp(
  kernel: WakeServiceKernel,
  sseHub: SseHub,
  principal: Principal,
  wakeId: WakeEventId,
  input: AckWakeEventInput,
  ctx?: ExecutionContext,
): Promise<WakeEnvelope> {
  const existing = await kernel.object.getWakeEventById(principal.workspaceId, wakeId);
  if (!existing) {
    throw new InkadeError("NOT_FOUND", `Wake event "${wakeId}" not found`);
  }

  const { loaded } = await authorizeTargetEntity(kernel, principal, existing.target, "read");
  const acked = await kernel.object.ackWakeEvent(principal.workspaceId, wakeId, input);
  const publish = () =>
    sseHub.publish({
      type: "wake.acked",
      workspaceId: principal.workspaceId,
      spaceId: loaded.spaceId,
      entityType: loaded.target.entityType,
      entityId: loaded.target.entityId,
      ...(loaded.document
        ? {
            documentId: loaded.document.id,
            documentKind: loaded.document.kind,
          }
        : {}),
      tags: loaded.tags,
      actorType: principal.actorType,
      payload: {
        wakeId: acked.id,
        bindingId: acked.bindingId,
        target: acked.target,
        ...(loaded.document ? { documentId: loaded.document.id } : {}),
        deliveryStatus: acked.deliveryStatus,
        ackedAt: acked.ackedAt,
      },
    });
  const postCommit = ctx?.postCommit;
  if (postCommit !== undefined) {
    postCommit.enqueueSse(publish);
  } else {
    publish();
  }
  return acked;
}
