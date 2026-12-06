import {
  evaluateScopeAccess,
  InkadeError,
  resolveAllowedSpaceIds,
  type AckWakeEventInput,
  type PollWakeEventsInput,
  type WakeEnvelope,
  type WakeEventId,
  type WorkspaceId,
} from "@inkade/core";
import type { BridgeRequestContext } from "../../application/execution-context.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import {
  getAllWorkspaceSpaces,
  loadAuthorizedActiveDocument,
  loadDocumentMapByIds,
} from "../scope-guard.ts";
import { isForeignSessionOp } from "./sessions.ts";
import {
  DEFAULT_WAIT_TIMEOUT_MS,
  MAX_WAIT_TIMEOUT_MS,
  WAKE_PENDING_MAX_AGE_MS,
  WAKE_TRASHED_SWEEP_LIMIT,
  type WakeServiceRepos,
} from "./types.ts";

async function evictDeadPendingWakeEvents(
  repos: Pick<WakeServiceRepos, "wakeRepo">,
  workspaceId: WorkspaceId,
): Promise<void> {
  await repos.wakeRepo.skipPendingWakeEventsOnTrashedDocuments(
    workspaceId,
    WAKE_TRASHED_SWEEP_LIMIT,
  );
  await repos.wakeRepo.expireStalePendingWakeEvents(
    workspaceId,
    new Date(Date.now() - WAKE_PENDING_MAX_AGE_MS).toISOString(),
  );
}

export async function pollWakeEventsOp(
  repos: WakeServiceRepos,
  principal: Principal,
  input: PollWakeEventsInput = {},
  bridgeContext?: BridgeRequestContext,
): Promise<readonly WakeEnvelope[]> {
  const authDeps = { documentRepo: repos.documentRepo, spaceRepo: repos.spaceRepo };
  const allSpaces = await getAllWorkspaceSpaces(repos.spaceRepo, principal.workspaceId);

  if (input.documentId) {
    await loadAuthorizedActiveDocument(authDeps, principal, input.documentId, "read", {
      allSpaces,
    });
  }

  if (input.bindingId) {
    const binding = await repos.threadBindingRepo.getThreadBindingById(
      principal.workspaceId,
      input.bindingId,
    );
    if (!binding) {
      throw new InkadeError("NOT_FOUND", `Thread binding "${input.bindingId}" not found`);
    }
    await loadAuthorizedActiveDocument(authDeps, principal, binding.documentId, "read", {
      allSpaces,
    });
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
    documentId: input.documentId,
    excludeTrashedDocuments: true,
    ...(allowedSpaces === "*" ? {} : { allowedSpaceIds: [...allowedSpaces] }),
    limit: input.limit ?? 50,
  };

  return repos.tx.runInTx(async () => {
    await evictDeadPendingWakeEvents(repos, principal.workspaceId);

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

    const candidates = pages
      .flat()
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(0, pageOptions.limit);

    if (candidates.length === 0) {
      return [];
    }

    const docCache = await loadDocumentMapByIds(
      repos.documentRepo,
      principal.workspaceId,
      candidates.map((w) => w.documentId),
    );

    const authorizedIds: WakeEventId[] = [];
    for (const wake of candidates) {
      const doc = docCache.get(wake.documentId);
      if (!doc || doc.trashedAt !== null) continue;
      const access = evaluateScopeAccess(
        principal.scope,
        "read",
        { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
        allSpaces,
      );
      if (access.allowed) {
        authorizedIds.push(wake.id);
      }
    }

    if (authorizedIds.length === 0) {
      return [];
    }

    return repos.wakeRepo.claimPendingWakeEvents(principal.workspaceId, authorizedIds, {
      markDelivered: input.markDelivered,
    });
  });
}

export async function waitWakeEventsOp(params: {
  readonly repos: WakeServiceRepos;
  readonly workspaceWaiters: Map<string, Set<() => void>>;
  readonly principal: Principal;
  readonly input?: PollWakeEventsInput | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly bridgeContext?: BridgeRequestContext | undefined;
  readonly isDisposed?: (() => boolean) | undefined;
}): Promise<readonly WakeEnvelope[]> {
  const { repos, workspaceWaiters, principal, input = {}, signal, bridgeContext, isDisposed } =
    params;
  if (signal?.aborted || isDisposed?.()) {
    return [];
  }
  const immediate = await pollWakeEventsOp(repos, principal, input, bridgeContext);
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

    const polled = await pollWakeEventsOp(repos, principal, input, bridgeContext);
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

  const { doc } = await loadAuthorizedActiveDocument(
    { documentRepo: repos.documentRepo, spaceRepo: repos.spaceRepo },
    principal,
    existing.documentId,
    "read",
  );

  const acked = await repos.wakeRepo.ackWakeEvent(principal.workspaceId, wakeId, input);
  sseHub.publish({
    type: "wake.acked",
    workspaceId: principal.workspaceId,
    spaceId: doc.spaceId,
    documentId: doc.id,
    documentKind: doc.kind,
    tags: doc.tags,
    actorType: principal.actorType,
    payload: {
      wakeId: acked.id,
      bindingId: acked.bindingId,
      documentId: acked.documentId,
      deliveryStatus: acked.deliveryStatus,
      ackedAt: acked.ackedAt,
    },
  });

  return acked;
}
