import type { InkadeClient } from "@inkade/sdk";
import { loadOfflineQueueItems, saveOfflineQueueItems } from "../shared/storage/offline-queue.ts";
import { generateNonce } from "../shared/storage/pairing.ts";
import type {
  ClipperOfflineQueueItem,
  ClipperOfflineQueueItemStatus,
} from "../shared/storage/types.ts";
import { formatErrorMessage } from "../shared/webext.ts";
import {
  executeOfflineQueueItem,
  type ClipperOfflineActionKind,
} from "./offline-action-registry.ts";
import {
  assertSavedOfflineQueue,
  buildFailedQueueItemPatch,
  buildInitialQueueError,
  capClipperQueueItems,
  combineQueueErrors,
  countClipperQueueBuckets,
  finalizeQueueSave,
  getOfflineQueueBadgeCount,
  MAX_DEAD_LETTER_ITEMS,
  updateOfflineBadge,
  type OfflineFlushOptions,
  type OfflineFlushResult,
  type OfflineRetryItemResult,
} from "./offline-queue-policy.ts";

export type EnqueueOfflineActionInput = {
  readonly [K in ClipperOfflineActionKind]: {
    readonly kind: K;
    readonly payload: Extract<ClipperOfflineQueueItem, { readonly kind: K }>["payload"];
  };
}[ClipperOfflineActionKind] & { readonly label: string; readonly error?: unknown };

let offlineQueueWriteChain: Promise<void> = Promise.resolve();

/** Single-flight mutex serializing every read-modify-write sequence on `CLIPPER_OFFLINE_QUEUE_KEY`. */
function withOfflineQueueLock<T>(operation: () => Promise<T>): Promise<T> {
  const run = offlineQueueWriteChain.then(operation, operation);
  offlineQueueWriteChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function persistQueueAndBadge(next: ClipperOfflineQueueItem[]): Promise<void> {
  assertSavedOfflineQueue(await saveOfflineQueueItems(next));
  await updateOfflineBadge(getOfflineQueueBadgeCount(next));
}

export async function enqueueOfflineAction(
  input: EnqueueOfflineActionInput,
): Promise<ClipperOfflineQueueItem> {
  return withOfflineQueueLock(async () => {
    const existing = await loadOfflineQueueItems();
    const createdAt = new Date().toISOString();
    const entry = {
      id: `oq_${generateNonce()}`,
      kind: input.kind,
      payload: input.payload,
      label: input.label.trim() || input.kind,
      createdAt,
      attempts: 0,
      status: "pending" as const,
      nextRetryAt: null,
      lastError: buildInitialQueueError(input.error, createdAt),
    } as ClipperOfflineQueueItem;
    const next = capClipperQueueItems([...existing, entry]);
    await persistQueueAndBadge(next);
    return entry;
  });
}

export async function listClipperDeadLetterItems(options?: {
  readonly includeEvicted?: boolean | undefined;
}): Promise<ClipperOfflineQueueItem[]> {
  return (await loadOfflineQueueItems()).filter(
    (item) => item.status === "dead_letter" || (options?.includeEvicted === true && item.status === "evicted"),
  );
}

export async function listClipperEvictedItems(): Promise<ClipperOfflineQueueItem[]> {
  return (await loadOfflineQueueItems()).filter((item) => item.status === "evicted");
}

export async function retryClipperDeadLetterItem(
  id: string,
): Promise<ClipperOfflineQueueItem | null> {
  return withOfflineQueueLock(async () => {
    const items = await loadOfflineQueueItems();
    const target = items.find((item) => item.id === id);
    if (!target) return null;
    const reset: ClipperOfflineQueueItem = {
      ...target,
      status: "pending",
      attempts: 0,
      nextRetryAt: null,
      lastError: null,
    };
    const next = items.map((item) => (item.id === id ? reset : item));
    await persistQueueAndBadge(next);
    return reset;
  });
}

export async function removeOfflineQueueItem(id: string): Promise<ClipperOfflineQueueItem[]> {
  return withOfflineQueueLock(async () => {
    const next = (await loadOfflineQueueItems()).filter((item) => item.id !== id);
    await persistQueueAndBadge(next);
    return next;
  });
}

export function discardClipperDeadLetterItem(id: string): Promise<ClipperOfflineQueueItem[]> {
  return removeOfflineQueueItem(id);
}

export async function clearOfflineQueue(): Promise<void> {
  return withOfflineQueueLock(() =>
    persistQueueAndBadge([]),
  );
}

export async function retryOfflineQueueItem(
  client: InkadeClient,
  id: string,
): Promise<OfflineRetryItemResult> {
  return withOfflineQueueLock(async () => {
    const items = await loadOfflineQueueItems();
    const target = items.find((item) => item.id === id);
    if (!target) {
      const counts = countClipperQueueBuckets(items);
      return { synced: false, remaining: counts.activeCount, deadLetterCount: counts.deadLetterCount };
    }
    let next: ClipperOfflineQueueItem[];
    let synced = false;
    let status: ClipperOfflineQueueItemStatus | undefined;
    let errMsg: string | undefined;
    try {
      await executeOfflineQueueItem(client, target);
      next = items.filter((item) => item.id !== id);
      synced = true;
    } catch (err) {
      const updated = buildFailedQueueItemPatch(target, err, Date.now());
      next = capClipperQueueItems(items.map((item) => (item.id === id ? updated : item)));
      status = updated.status;
      errMsg = updated.lastError?.message ?? formatErrorMessage(err);
    }
    const summary = await finalizeQueueSave(items, next, await saveOfflineQueueItems(next));
    const combinedErr = combineQueueErrors(errMsg, summary.storageError);
    return {
      synced: summary.saved && synced,
      remaining: summary.remaining,
      deadLetterCount: summary.deadLetterCount,
      ...(status ? { status } : {}),
      ...(combinedErr ? { error: combinedErr } : {}),
    };
  });
}

export async function flushOfflineQueue(
  client: InkadeClient,
  options?: OfflineFlushOptions,
): Promise<OfflineFlushResult> {
  return withOfflineQueueLock(async () => {
    const items = await loadOfflineQueueItems();
    if (items.length === 0) {
      await updateOfflineBadge(0);
      return { synced: 0, remaining: 0 };
    }
    const nowMs = options?.now ?? Date.now();
    // Background/interval flushes respect retry_wait backoff; retryOfflineQueueItem bypasses it.
    const respectBackoff = options?.respectBackoff ?? true;
    const requestedDeadCap = options?.maxDeadLetterItems ?? MAX_DEAD_LETTER_ITEMS;
    const maxDeadLetterItems = requestedDeadCap > 0 ? requestedDeadCap : MAX_DEAD_LETTER_ITEMS;
    let synced = 0;
    let lastError: string | undefined;
    const remaining: ClipperOfflineQueueItem[] = [];

    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      if (item.status === "dead_letter" || item.status === "evicted") {
        remaining.push(item);
        continue;
      }
      if (respectBackoff && item.status === "retry_wait" && item.nextRetryAt) {
        const retryAtMs = Date.parse(item.nextRetryAt);
        if (Number.isFinite(retryAtMs) && retryAtMs > nowMs) {
          remaining.push(...items.slice(i));
          break;
        }
      }
      try {
        await executeOfflineQueueItem(client, item);
        synced += 1;
      } catch (err) {
        const updated = buildFailedQueueItemPatch(item, err, nowMs);
        lastError = updated.lastError?.message;
        remaining.push(updated);
        if (updated.status !== "dead_letter") {
          remaining.push(...items.slice(i + 1));
          break;
        }
      }
    }

    const capped = capClipperQueueItems(remaining, maxDeadLetterItems);
    const summary = await finalizeQueueSave(items, capped, await saveOfflineQueueItems(capped));
    const combinedErr = combineQueueErrors(lastError, summary.storageError);
    return {
      synced,
      remaining: summary.remaining,
      ...(summary.deadLetterCount > 0 ? { deadLetterCount: summary.deadLetterCount } : {}),
      ...(combinedErr ? { lastError: combinedErr } : {}),
    };
  });
}
