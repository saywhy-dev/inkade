import type { DocumentRecord } from "@inkade/core";
import { InkadeApiError } from "./errors.ts";
import {
  OFFLINE_MUTATION_HANDLERS,
  stripMutationStateFields,
  type OfflineMutationHandler,
} from "./offline-queue-handlers.ts";
import {
  classifyOfflineMutationError,
  computeOfflineNextRetryAt,
  DEFAULT_OFFLINE_MAX_DEAD_LETTER_ITEMS,
  DEFAULT_OFFLINE_MAX_RETRY_ATTEMPTS,
  isDeadLetterOfflineMutation,
  isEvictedOfflineMutation,
  isRetryWaitOfflineMutation,
  type DeadLetterOfflineMutation,
  type EvictedOfflineMutation,
  type FlushOfflineQueueOptions,
  type FlushOfflineQueueResult,
  type OfflineMutationBackend,
  type OfflineMutationConflict,
  type OfflineMutationFailure,
  type OfflineMutationGateway,
  type OfflineMutationLastError,
  type OfflineMutationPayload,
  type OfflineMutationQueueBackend,
  type OfflineQueuedMutation,
  type PendingOfflineMutation,
  type RetryWaitOfflineMutation,
} from "./offline-queue-types.ts";

const enqueueClockByBackend = new WeakMap<
  OfflineMutationBackend,
  { lastMs: number; seq: number }
>();
const activeFlushByBackend = new WeakMap<OfflineMutationBackend, Promise<void>>();

function nextMonotonicEnqueueMeta(backend: OfflineMutationBackend): {
  readonly queuedAt: string;
  readonly sequence: number;
} {
  const state = enqueueClockByBackend.get(backend) ?? { lastMs: 0, seq: 0 };
  const nowMs = Date.now();
  const nextMs = nowMs > state.lastMs ? nowMs : state.lastMs + 1;
  const nextSeq = state.seq + 1;
  enqueueClockByBackend.set(backend, { lastMs: nextMs, seq: nextSeq });
  return { queuedAt: new Date(nextMs).toISOString(), sequence: nextSeq };
}

function transitionToDeadLetter(
  mutation: OfflineQueuedMutation,
  attempts: number,
  lastError: OfflineMutationLastError,
): DeadLetterOfflineMutation {
  return {
    ...stripMutationStateFields(mutation),
    attempts,
    status: "dead_letter",
    nextRetryAt: null,
    lastError,
  };
}

function transitionToRetryWait(
  mutation: OfflineQueuedMutation,
  attempts: number,
  nextRetryAt: string,
  lastError: OfflineMutationLastError,
): RetryWaitOfflineMutation {
  return {
    ...stripMutationStateFields(mutation),
    attempts,
    status: "retry_wait",
    nextRetryAt,
    lastError,
  };
}

/**
 * Entity/document partition of one queued mutation. Mutations sharing a partition are strictly
 * ordered FIFO against each other; different partitions are independent, so a poisoned item must
 * never stall the whole queue (see {@link flushOfflineMutationQueue}).
 */
export function offlineMutationPartitionKey(mutation: OfflineQueuedMutation): string {
  switch (mutation.kind) {
    case "update_document":
    case "batch_outline":
      return `document:${mutation.documentId}`;
    case "create_document":
      // A follow-up offline edit of the just-created draft carries the same client temp id.
      return `document:${mutation.clientTempId ?? mutation.id}`;
    case "daily_append":
      return `daily:${mutation.date}`;
  }
}

export async function enqueueOfflineMutationWithCache(
  backend: OfflineMutationBackend,
  payload: OfflineMutationPayload,
  mutationId: string,
): Promise<PendingOfflineMutation> {
  const { queuedAt, sequence } = nextMonotonicEnqueueMeta(backend);
  const mutation: PendingOfflineMutation = {
    ...payload,
    id: mutationId,
    queuedAt,
    sequence,
    attempts: 0,
    status: "pending",
    nextRetryAt: null,
  };
  await backend.putMutation(mutation);

  if (payload.kind === "update_document" && backend.getDocument && backend.putDocument) {
    const cached = await backend.getDocument(payload.documentId);
    if (cached) {
      await backend.putDocument({
        ...cached,
        ...(payload.input.title !== undefined ? { title: payload.input.title } : {}),
        ...(payload.input.contentMarkdown !== undefined
          ? { contentMarkdown: payload.input.contentMarkdown }
          : {}),
        ...(payload.input.tags !== undefined ? { tags: payload.input.tags } : {}),
        ...(payload.input.pinned !== undefined ? { pinned: payload.input.pinned } : {}),
        updatedAt: mutation.queuedAt,
      });
    }
  }

  return mutation;
}

async function enforceDeadLetterLimit(
  backend: OfflineMutationQueueBackend,
  maxDeadLetterItems: number,
): Promise<readonly EvictedOfflineMutation[]> {
  if (maxDeadLetterItems <= 0) return [];
  const all = await backend.listMutations();
  const deadLetters = all.filter(isDeadLetterOfflineMutation);
  if (deadLetters.length <= maxDeadLetterItems) return [];

  const sortedOldestFirst = [...deadLetters].sort((a, b) =>
    (a.lastError?.at ?? a.queuedAt).localeCompare(b.lastError?.at ?? b.queuedAt),
  );
  const excess = sortedOldestFirst.length - maxDeadLetterItems;
  const evicted: EvictedOfflineMutation[] = [];
  for (let i = 0; i < excess; i++) {
    const oldest = sortedOldestFirst[i];
    if (!oldest) continue;
    const evictedMutation: EvictedOfflineMutation = {
      ...stripMutationStateFields(oldest),
      status: "evicted",
      nextRetryAt: null,
      ...(oldest.lastError !== undefined ? { lastError: oldest.lastError } : {}),
    };
    await backend.putMutation(evictedMutation);
    evicted.push(evictedMutation);
  }
  return evicted;
}

async function executeQueuedMutation(
  mutation: OfflineQueuedMutation,
  client: OfflineMutationGateway,
  backend: OfflineMutationBackend,
): Promise<void> {
  const handler = OFFLINE_MUTATION_HANDLERS[mutation.kind] as OfflineMutationHandler<
    typeof mutation.kind
  >;
  await handler.execute(mutation, client, backend);
}

interface FlushContext {
  readonly backend: OfflineMutationBackend;
  readonly client: OfflineMutationGateway;
  readonly options: FlushOfflineQueueOptions | undefined;
  readonly nowMs: number;
  readonly nowIso: string;
  readonly maxRetryAttempts: number;
  readonly maxDeadLetterItems: number;
  readonly conflicts: OfflineMutationConflict[];
  readonly failed: OfflineMutationFailure[];
  readonly deadLetters: OfflineQueuedMutation[];
}

async function evictOverflowDeadLetters(ctx: FlushContext): Promise<void> {
  const evicted = await enforceDeadLetterLimit(ctx.backend, ctx.maxDeadLetterItems);
  for (const mutation of evicted) {
    ctx.options?.onDeadLetterEvicted?.(mutation);
  }
}

async function handleConflictFailure(
  ctx: FlushContext,
  mutation: OfflineQueuedMutation,
  error: InkadeApiError,
  nextAttempts: number,
): Promise<void> {
  let serverDocument: DocumentRecord | null = null;
  if (mutation.kind === "update_document" || mutation.kind === "batch_outline") {
    try {
      serverDocument = await ctx.client.documents.get(mutation.documentId);
    } catch {
      serverDocument = null;
    }
    if (serverDocument) {
      await ctx.backend.putDocument?.(serverDocument);
    }
  }
  const deadMutation = transitionToDeadLetter(mutation, nextAttempts, {
    status: 409,
    code: error.code,
    message: error.message,
    at: ctx.nowIso,
    serverDocument,
  });
  await ctx.backend.putMutation(deadMutation);
  await evictOverflowDeadLetters(ctx);

  const conflict: OfflineMutationConflict = {
    mutation: deadMutation,
    status: 409,
    code: error.code,
    message: error.message,
    details: error.details,
    serverDocument,
  };
  ctx.conflicts.push(conflict);
  ctx.deadLetters.push(deadMutation);
  ctx.options?.onConflict?.(conflict);
  ctx.options?.onDeadLetter?.(deadMutation);
}

async function handleNonConflictFailure(
  ctx: FlushContext,
  mutation: OfflineQueuedMutation,
  error: unknown,
  nextAttempts: number,
): Promise<"continue" | "break"> {
  const classified = classifyOfflineMutationError(error);
  const lastError: OfflineMutationLastError = {
    ...(classified.status !== undefined ? { status: classified.status } : {}),
    ...(classified.code !== undefined ? { code: classified.code } : {}),
    message: classified.message,
    at: ctx.nowIso,
  };

  if (classified.classification === "dead_letter" || nextAttempts >= ctx.maxRetryAttempts) {
    const deadMutation = transitionToDeadLetter(mutation, nextAttempts, lastError);
    await ctx.backend.putMutation(deadMutation);
    await evictOverflowDeadLetters(ctx);
    ctx.failed.push({ mutation: deadMutation, error, retryable: false });
    ctx.deadLetters.push(deadMutation);
    ctx.options?.onDeadLetter?.(deadMutation);
    return "continue";
  }

  const retryMutation = transitionToRetryWait(
    mutation,
    nextAttempts,
    computeOfflineNextRetryAt(nextAttempts, ctx.nowMs),
    lastError,
  );
  await ctx.backend.putMutation(retryMutation);
  ctx.failed.push({ mutation: retryMutation, error, retryable: true });
  return "break";
}

/**
 * Replays active queued offline mutations in FIFO order against `OfflineMutationGateway`.
 * Retryable errors (408/429/5xx/network) preserve the item in `retry_wait` with exponential
 * backoff and halt FIFO immediately; 401 pauses FIFO via `onAuthRequired` without burning
 * retry attempts unless `retryOnUnauthorized` is explicitly `true`.
 *
 * Backoff deferral is partitioned per entity/document: an item still inside its `retry_wait`
 * window only blocks its own partition, so unrelated healthy mutations are never head-of-line
 * blocked by one poison item while same-entity order is preserved.
 */
export function flushOfflineMutationQueue(
  backend: OfflineMutationBackend,
  client: OfflineMutationGateway,
  options?: FlushOfflineQueueOptions,
): Promise<FlushOfflineQueueResult> {
  const previous = activeFlushByBackend.get(backend) ?? Promise.resolve();
  const run = previous.then(() => flushOfflineMutationQueueInner(backend, client, options));
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  const tail = settled.finally(() => {
    if (activeFlushByBackend.get(backend) === tail) {
      activeFlushByBackend.delete(backend);
    }
  });
  activeFlushByBackend.set(backend, tail);
  return run;
}

async function flushOfflineMutationQueueInner(
  backend: OfflineMutationBackend,
  client: OfflineMutationGateway,
  options?: FlushOfflineQueueOptions,
): Promise<FlushOfflineQueueResult> {
  const queue = await backend.listMutations();
  const applied: string[] = [];
  const nowMs = options?.now ?? Date.now();
  const requestedCap = options?.maxDeadLetterItems ?? DEFAULT_OFFLINE_MAX_DEAD_LETTER_ITEMS;
  const ctx: FlushContext = {
    backend,
    client,
    options,
    nowMs,
    nowIso: new Date(nowMs).toISOString(),
    maxRetryAttempts: options?.maxRetryAttempts ?? DEFAULT_OFFLINE_MAX_RETRY_ATTEMPTS,
    maxDeadLetterItems: requestedCap > 0 ? requestedCap : DEFAULT_OFFLINE_MAX_DEAD_LETTER_ITEMS,
    conflicts: [],
    failed: [],
    deadLetters: [],
  };
  const respectBackoff = options?.respectBackoff ?? true;
  const retryOnUnauthorized = options?.retryOnUnauthorized ?? false;
  // Entity/document partitions whose head is still waiting for its backoff window. Later
  // mutations of the same entity stay behind it (strict per-entity FIFO), while unrelated
  // healthy mutations keep flushing instead of being starved by one poison item.
  const blockedPartitions = new Set<string>();

  for (const mutation of queue) {
    if (isDeadLetterOfflineMutation(mutation) || isEvictedOfflineMutation(mutation)) continue;
    const partitionKey = offlineMutationPartitionKey(mutation);
    if (blockedPartitions.has(partitionKey)) continue;
    if (respectBackoff && isRetryWaitOfflineMutation(mutation) && mutation.nextRetryAt) {
      const retryAtMs = Date.parse(mutation.nextRetryAt);
      if (Number.isFinite(retryAtMs) && retryAtMs > nowMs) {
        blockedPartitions.add(partitionKey);
        continue;
      }
    }

    try {
      await executeQueuedMutation(mutation, client, backend);
      await backend.deleteMutation(mutation.id);
      applied.push(mutation.id);
    } catch (error) {
      const classified = classifyOfflineMutationError(error);
      if (classified.status === 401 && !retryOnUnauthorized) {
        await options?.onAuthRequired?.({ mutation, error });
        ctx.failed.push({ mutation, error, retryable: true });
        break;
      }
      const nextAttempts = mutation.attempts + 1;
      if (error instanceof InkadeApiError && error.status === 409) {
        await handleConflictFailure(ctx, mutation, error, nextAttempts);
        continue;
      }
      const action = await handleNonConflictFailure(ctx, mutation, error, nextAttempts);
      if (action === "break") break;
    }
  }

  const allAfter = await backend.listMutations();
  const deadLetterCount = allAfter.filter(isDeadLetterOfflineMutation).length;
  const remaining = allAfter.filter(
    (m) => !isDeadLetterOfflineMutation(m) && !isEvictedOfflineMutation(m),
  ).length;
  return {
    applied,
    conflicts: ctx.conflicts,
    failed: ctx.failed,
    deadLetters: ctx.deadLetters,
    remaining,
    deadLetterCount,
  };
}
