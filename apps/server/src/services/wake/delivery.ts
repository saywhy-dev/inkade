import {
  InkadeError,
  resolveAllowedSpaceIds,
  type AckWakeEventInput,
  type PollWakeEventsInput,
  type Space,
  type WakeEnvelope,
  type WakeEventId,
  type WorkspaceId,
} from "@inkade/core";
import type { TransactionRunner } from "@inkade/db";
import type { BridgeRequestContext } from "../../application/execution-context.ts";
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
} from "./target-auth.ts";
import {
  DEFAULT_WAIT_TIMEOUT_MS,
  MAX_WAIT_TIMEOUT_MS,
  WAKE_PENDING_MAX_AGE_MS,
  type WakeServiceRepos,
} from "./types.ts";

interface MaybeReadTxRunner {
  readonly runInReadTx?: <T>(fn: () => Promise<T>) => Promise<T>;
}

async function resolveCachedWorkspaceSpaces(
  spaceRepo: WakeServiceRepos["spaceRepo"],
  spaceCache: BoundedLruCache<WorkspaceId, readonly Space[]>,
  workspaceId: WorkspaceId,
  forceRefresh = false,
): Promise<readonly Space[]> {
  if (!forceRefresh) {
    const cached = spaceCache.get(workspaceId);
    if (cached) return cached;
  }
  const fresh = await getAllWorkspaceSpaces(spaceRepo, workspaceId);
  spaceCache.set(workspaceId, fresh);
  return fresh;
}

function runReadStep<T>(tx: TransactionRunner, fn: () => Promise<T>): Promise<T> {
  const maybeTx = tx as TransactionRunner & MaybeReadTxRunner;
  if (typeof maybeTx.runInReadTx === "function") {
    return maybeTx.runInReadTx(fn);
  }
  return fn();
}

export async function pollWakeEventsOp(
  repos: WakeServiceRepos,
  spaceCache: BoundedLruCache<WorkspaceId, readonly Space[]>,
  principal: Principal,
  input: PollWakeEventsInput = {},
  bridgeContext?: BridgeRequestContext,
): Promise<readonly WakeEnvelope[]> {
  let allSpaces = await resolveCachedWorkspaceSpaces(
    repos.spaceRepo,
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
      repos,
      principal,
      { entityType: input.targetType, entityId: input.targetId },
      "read",
      { allSpaces },
    );
  }

  if (input.bindingId) {
    const binding = await repos.threadBindingRepo.getThreadBindingById(
      principal.workspaceId,
      input.bindingId,
    );
    if (!binding) {
      throw new InkadeError("NOT_FOUND", `Thread binding "${input.bindingId}" not found`);
    }
    await authorizeTargetEntity(repos, principal, binding.target, "read", { allSpaces });
  }

  const resolvedExternalThreadId = input.externalThreadId ?? bridgeContext?.sessionId;
  if (await isForeignSessionOp(repos, principal, resolvedExternalThreadId)) {
    return [];
  }

  const allowedSpaces = resolveAllowedSpaceIds(principal.scope, allSpaces);
  const pageOptions = {
    adeKind: input.adeKind ?? bridgeContext?.host,
    externalThreadId: resolvedExternalThreadId,
    workspacePath: input.workspacePath ?? bridgeContext?.workspacePath,
    bindingId: input.bindingId,
    targetType: input.targetType,
    targetId: input.targetId,
    excludeTrashedEntities: true,
    ...(allowedSpaces === "*" ? {} : { allowedSpaceIds: [...allowedSpaces] }),
    limit: input.limit ?? 50,
  };

  const staleBeforeIso = new Date(Date.now() - WAKE_PENDING_MAX_AGE_MS).toISOString();
  const loadCandidateBatch = () =>
    runReadStep(repos.tx, async () => {
      const pages = await Promise.all(
        principal.kind === "token"
          ? [
              repos.wakeRepo.listPendingWakeEvents(principal.workspaceId, {
                ...pageOptions,
                targetTokenId: principal.tokenId,
              }),
              repos.wakeRepo.listPendingWakeEvents(principal.workspaceId, {
                ...pageOptions,
                targetTokenId: null,
              }),
            ]
          : [repos.wakeRepo.listPendingWakeEvents(principal.workspaceId, pageOptions)],
      );

      const sortedCandidates = pages
        .flat()
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .slice(0, pageOptions.limit);
      const freshCandidates = sortedCandidates.filter((w) => w.createdAt >= staleBeforeIso);
      const sawStale = freshCandidates.length < sortedCandidates.length;
      const wasPageFull = sortedCandidates.length >= pageOptions.limit;

      if (freshCandidates.length === 0) {
        return {
          candidates: freshCandidates,
          targetCache: new Map<string, LoadedEntityTarget>(),
          sawStale,
          wasPageFull,
        };
      }

      const loadedMap = await batchLoadEntityTargets(
        repos,
        principal.workspaceId,
        freshCandidates.map((w) => w.target),
      );
      return { candidates: freshCandidates, targetCache: loadedMap, sawStale, wasPageFull };
    });

  const initialBatch = await loadCandidateBatch();
  let { candidates, targetCache } = initialBatch;
  if (initialBatch.sawStale) {
    await repos.wakeRepo.expireStalePendingWakeEvents(principal.workspaceId, staleBeforeIso);
    if (candidates.length === 0 && initialBatch.wasPageFull) {
      ({ candidates, targetCache } = await loadCandidateBatch());
    }
  }

  if (candidates.length === 0) {
    return [];
  }

  // Refresh the cached space hierarchy if a newly created space appears inside a candidate target.
  const knownSpaceIds = new Set(allSpaces.map((s) => s.id));
  const hasUnknownSpace = [...targetCache.values()].some((t) => !knownSpaceIds.has(t.spaceId));
  if (hasUnknownSpace) {
    allSpaces = await resolveCachedWorkspaceSpaces(
      repos.spaceRepo,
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

  if (authorizedIds.length === 0) {
    return [];
  }

  return repos.wakeRepo.claimPendingWakeEvents(principal.workspaceId, authorizedIds, {
    markDelivered: input.markDelivered,
  });
}

export async function waitWakeEventsOp(params: {
  readonly repos: WakeServiceRepos;
  readonly spaceCache: BoundedLruCache<WorkspaceId, readonly Space[]>;
  readonly workspaceWaiters: Map<string, Set<() => void>>;
  readonly principal: Principal;
  readonly input?: PollWakeEventsInput | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly bridgeContext?: BridgeRequestContext | undefined;
  readonly isDisposed?: (() => boolean) | undefined;
}): Promise<readonly WakeEnvelope[]> {
  const {
    repos,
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
  const immediate = await pollWakeEventsOp(repos, spaceCache, principal, input, bridgeContext);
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

    await new Promise<void>((resolve) => {
      let settled = false;
      const existingWaiterSet = workspaceWaiters.get(principal.workspaceId);
      const waiterSet = existingWaiterSet ?? new Set<() => void>();
      if (!existingWaiterSet) {
        workspaceWaiters.set(principal.workspaceId, waiterSet);
      }

      const cleanup = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        waiterSet.delete(cleanup);
        if (waiterSet.size === 0) {
          workspaceWaiters.delete(principal.workspaceId);
        }
        signal?.removeEventListener("abort", cleanup);
        resolve();
      };

      const timer = setTimeout(cleanup, remaining);
      waiterSet.add(cleanup);
      signal?.addEventListener("abort", cleanup, { once: true });
    });

    if (signal?.aborted || isDisposed?.()) {
      return [];
    }

    const polled = await pollWakeEventsOp(repos, spaceCache, principal, input, bridgeContext);
    if (polled.length > 0) {
      return polled;
    }
  }

  return [];
}

export async function ackWakeEventOp(
  repos: WakeServiceRepos,
  sseHub: SseHub,
  principal: Principal,
  wakeId: WakeEventId,
  input: AckWakeEventInput,
): Promise<WakeEnvelope> {
  const existing = await repos.wakeRepo.getWakeEventById(principal.workspaceId, wakeId);
  if (!existing) {
    throw new InkadeError("NOT_FOUND", `Wake event "${wakeId}" not found`);
  }

  const { loaded } = await authorizeTargetEntity(repos, principal, existing.target, "read");
  const acked = await repos.wakeRepo.ackWakeEvent(principal.workspaceId, wakeId, input);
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
  return acked;
}
