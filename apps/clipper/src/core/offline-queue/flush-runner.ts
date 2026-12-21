import { type InkadeClient } from "@inkade/sdk";
import { loadOfflineQueueItems } from "../../shared/storage/offline-queue.ts";
import type { ClipperOfflineQueueItem, ClipperOfflineQueueItemStatus } from "../../shared/storage/types.ts";
import { formatErrorMessage } from "../../shared/webext.ts";
import { executeOfflineQueueItem } from "../offline-action-registry.ts";
import {
  buildFailedQueueItemPatch,
  capClipperQueueItems,
  combineQueueErrors,
  countClipperQueueBuckets,
  finalizeQueueSave,
  MAX_DEAD_LETTER_ITEMS,
  updateOfflineBadge,
  type OfflineFlushOptions,
  type OfflineFlushResult,
  type OfflineRetryItemResult,
} from "../offline-queue-policy.ts";
import { hasSyncPushSupport } from "../sync-protocol.ts";
import { clipperQueueItemPartitionKey, isSyncPushBatchEligible } from "./replay-shared.ts";
import {
  CLIPPER_OFFLINE_QUEUE_REVISION_KEY,
  getLocalOnlyArea,
} from "../../shared/storage/area.ts";
import {
  assertClipperQueueRevisionCurrent,
  ensureClipperStorageMigrated,
  inspectClipperMigrationQuarantine,
} from "./storage-migration.ts";
import { flushSyncEligibleRun } from "./flush.ts";
import { commitClipperQueueItemsLocked } from "./snapshot.ts";
import {
  isForeignScopeQueueItem,
  resolveClientFlushScopeKey,
  withOfflineQueueLock,
} from "./storage.ts";

async function readQueueRevisionForFence(): Promise<number | null> {
  const area = getLocalOnlyArea();
  if (!area) return null;
  const raw = (await area.get(CLIPPER_OFFLINE_QUEUE_REVISION_KEY))[
    CLIPPER_OFFLINE_QUEUE_REVISION_KEY
  ];
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 ? raw : 0;
}

export async function retryOfflineQueueItem(
  client: InkadeClient,
  id: string,
): Promise<OfflineRetryItemResult> {
  await ensureClipperStorageMigrated();
  return withOfflineQueueLock(async () => {
    const items = await loadOfflineQueueItems();
    const quarantine = await inspectClipperMigrationQuarantine();
    if (quarantine.blockedByQuarantine) {
      const counts = countClipperQueueBuckets(items);
      return {
        synced: false,
        remaining: counts.activeCount,
        deadLetterCount: counts.deadLetterCount,
        blockedByQuarantine: true,
        error: `Offline queue blocked by ${quarantine.quarantinedCount} quarantined migration item(s)`,
      };
    }
    const expectedRevision = await readQueueRevisionForFence();
    const target = items.find((item) => item.id === id);
    if (!target) {
      const counts = countClipperQueueBuckets(items);
      return { synced: false, remaining: counts.activeCount, deadLetterCount: counts.deadLetterCount };
    }

    const activeScope = await resolveClientFlushScopeKey(client);
    if (isForeignScopeQueueItem(target, activeScope)) {
      const counts = countClipperQueueBuckets(items);
      return {
        synced: false,
        remaining: counts.activeCount,
        deadLetterCount: counts.deadLetterCount,
        status: target.status,
        error: "Queued item belongs to a different Inkade server or account",
      };
    }

    let next: ClipperOfflineQueueItem[];
    let synced = false;
    let status: ClipperOfflineQueueItemStatus | undefined;
    let errMsg: string | undefined;

    if (hasSyncPushSupport(client) && isSyncPushBatchEligible(target)) {
      const aliasMap = new Map<string, string>();
      const res = await flushSyncEligibleRun(client, [target], items, Date.now(), aliasMap);
      if (res.synced === 1 && res.remaining.length === 0) {
        next = items.filter((item) => item.id !== id);
        synced = true;
      } else {
        const patched = res.remaining[0] ?? target;
        next = capClipperQueueItems(items.map((item) => (item.id === id ? patched : item)));
        status = patched.status;
        errMsg = patched.lastError?.message ?? res.lastError;
      }
    } else {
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
    }

    if (expectedRevision !== null) {
      await assertClipperQueueRevisionCurrent(expectedRevision);
    }
    const { save } = await commitClipperQueueItemsLocked(next);
    const summary = finalizeQueueSave(items, next, save);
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

function collectSyncEligibleRun(
  items: readonly ClipperOfflineQueueItem[],
  startIndex: number,
  activeScope: string | null,
  respectBackoff: boolean,
  nowMs: number,
  blockedPartitions: ReadonlySet<string>,
): { readonly run: ClipperOfflineQueueItem[]; readonly endIndex: number } {
  const run: ClipperOfflineQueueItem[] = [items[startIndex]!];
  let j = startIndex + 1;
  while (j < items.length) {
    const nextItem = items[j]!;
    if (isForeignScopeQueueItem(nextItem, activeScope)) break;
    if (nextItem.status === "dead_letter" || nextItem.status === "evicted") break;
    if (blockedPartitions.has(clipperQueueItemPartitionKey(nextItem))) break;
    if (respectBackoff && nextItem.status === "retry_wait" && nextItem.nextRetryAt) {
      const retryAtMs = Date.parse(nextItem.nextRetryAt);
      if (Number.isFinite(retryAtMs) && retryAtMs > nowMs) break;
    }
    if (!isSyncPushBatchEligible(nextItem)) break;
    run.push(nextItem);
    j += 1;
  }
  return { run, endIndex: j };
}

function shouldDeferToBackoff(
  item: ClipperOfflineQueueItem,
  respectBackoff: boolean,
  nowMs: number,
): boolean {
  if (!respectBackoff || item.status !== "retry_wait" || !item.nextRetryAt) return false;
  const retryAtMs = Date.parse(item.nextRetryAt);
  return Number.isFinite(retryAtMs) && retryAtMs > nowMs;
}

export async function flushOfflineQueue(
  client: InkadeClient,
  options?: OfflineFlushOptions,
): Promise<OfflineFlushResult> {
  await ensureClipperStorageMigrated();
  return withOfflineQueueLock(async () => {
    const items = await loadOfflineQueueItems();
    const quarantine = await inspectClipperMigrationQuarantine();
    if (quarantine.blockedByQuarantine) {
      const counts = countClipperQueueBuckets(items);
      return {
        synced: 0,
        remaining: counts.activeCount,
        deadLetterCount: counts.deadLetterCount,
        blockedByQuarantine: true,
        quarantinedCount: quarantine.quarantinedCount,
        lastError: `Offline queue blocked by ${quarantine.quarantinedCount} quarantined migration item(s)`,
      };
    }
    if (items.length === 0) {
      await updateOfflineBadge(0);
      return { synced: 0, remaining: 0 };
    }
    const expectedRevision = await readQueueRevisionForFence();
    const nowMs = options?.now ?? Date.now();
    const respectBackoff = options?.respectBackoff ?? true;
    const requestedDeadCap = options?.maxDeadLetterItems ?? MAX_DEAD_LETTER_ITEMS;
    const maxDeadLetterItems = requestedDeadCap > 0 ? requestedDeadCap : MAX_DEAD_LETTER_ITEMS;
    const activeScope = await resolveClientFlushScopeKey(client);
    let synced = 0;
    let lastError: string | undefined;
    const remaining: ClipperOfflineQueueItem[] = [];
    const useSyncPushBatch = hasSyncPushSupport(client);
    const aliasMap = new Map<string, string>();
    // Partitions whose head is still inside its retry window (or just failed). Same-entity items
    // stay behind it, unrelated partitions keep flushing instead of being starved.
    const blockedPartitions = new Set<string>();

    let i = 0;
    while (i < items.length) {
      const item = items[i]!;
      if (
        isForeignScopeQueueItem(item, activeScope) ||
        item.status === "dead_letter" ||
        item.status === "evicted"
      ) {
        remaining.push(item);
        i += 1;
        continue;
      }
      const partitionKey = clipperQueueItemPartitionKey(item);
      if (blockedPartitions.has(partitionKey)) {
        remaining.push(item);
        i += 1;
        continue;
      }
      if (shouldDeferToBackoff(item, respectBackoff, nowMs)) {
        blockedPartitions.add(partitionKey);
        remaining.push(item);
        i += 1;
        continue;
      }

      if (useSyncPushBatch && isSyncPushBatchEligible(item)) {
        const { run, endIndex } = collectSyncEligibleRun(
          items,
          i,
          activeScope,
          respectBackoff,
          nowMs,
          blockedPartitions,
        );
        const batchOutcome = await flushSyncEligibleRun(client, run, items, nowMs, aliasMap);
        synced += batchOutcome.synced;
        remaining.push(...batchOutcome.remaining);
        if (batchOutcome.lastError) lastError = batchOutcome.lastError;
        if (batchOutcome.stoppedOnRetryWait) {
          for (const failed of batchOutcome.remaining) {
            if (failed.status !== "dead_letter") {
              blockedPartitions.add(clipperQueueItemPartitionKey(failed));
            }
          }
        }
        i = endIndex;
        continue;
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
      i += 1;
    }

    if (expectedRevision !== null) {
      await assertClipperQueueRevisionCurrent(expectedRevision);
    }
    const capped = capClipperQueueItems(remaining, maxDeadLetterItems);
    const { save } = await commitClipperQueueItemsLocked(capped);
    const summary = finalizeQueueSave(items, capped, save);
    const combinedErr = combineQueueErrors(lastError, summary.storageError);
    return {
      synced,
      remaining: summary.remaining,
      ...(summary.deadLetterCount > 0 ? { deadLetterCount: summary.deadLetterCount } : {}),
      ...(combinedErr ? { lastError: combinedErr } : {}),
    };
  });
}
