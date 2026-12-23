import type { ClipperOfflineQueueItem } from "../../shared/storage/types.ts";
import { formatRedactedDiagnostic, getWebExt } from "../../shared/webext.ts";
import { requiresOutboundConfirmation } from "../offline-action-registry.ts";
import { clipperQueueItemPartitionKey } from "./replay-shared.ts";

/** Alarm name waking the MV3 service worker when the earliest `retry_wait` backoff expires. */
export const OFFLINE_QUEUE_RETRY_ALARM_NAME = "inkade-offline-queue-retry";

const MIN_RETRY_ALARM_LEAD_MS = 1_000;
const ALARM_DEDUPE_TOLERANCE_MS = 1_000;

/**
 * Returns the earliest finite `nextRetryAt` timestamp (ms) across actionable partition-head
 * `retry_wait` entries (excluding items waiting on manual outbound confirmation or blocked behind
 * an earlier item in the same partition), or `null` when no queued item awaits backoff wake-up.
 */
export function findEarliestRetryAtMs(
  items: readonly ClipperOfflineQueueItem[],
): number | null {
  let earliest: number | null = null;
  const blockedPartitions = new Set<string>();
  for (const item of items) {
    if (item.status === "dead_letter" || item.status === "evicted") continue;
    // Match `flush-runner.ts`: unconfirmed outbound entries are skipped without blocking siblings.
    if (requiresOutboundConfirmation(item)) continue;
    const partition = clipperQueueItemPartitionKey(item);
    if (blockedPartitions.has(partition)) continue;
    if (item.status !== "retry_wait" || !item.nextRetryAt) continue;
    const retryAtMs = Date.parse(item.nextRetryAt);
    if (!Number.isFinite(retryAtMs)) continue;
    blockedPartitions.add(partition);
    if (earliest === null || retryAtMs < earliest) {
      earliest = retryAtMs;
    }
  }
  return earliest;
}

/**
 * Idempotently reconciles the `chrome.alarms` retry wakeup with `items`' earliest `retry_wait`.
 * Clears the alarm when no retry is pending and skips redundant `create` calls when an existing
 * alarm is already scheduled within 1s of the target timestamp.
 */
export async function syncOfflineQueueRetryAlarm(
  items: readonly ClipperOfflineQueueItem[],
  nowMs: number = Date.now(),
): Promise<void> {
  const alarms = getWebExt()?.alarms;
  if (!alarms) return;

  const earliestMs = findEarliestRetryAtMs(items);
  if (earliestMs === null) {
    if (typeof alarms.clear === "function") {
      try {
        await alarms.clear(OFFLINE_QUEUE_RETRY_ALARM_NAME);
      } catch (err) {
        console.warn(
          "[Inkade Clipper] failed to clear offline queue retry alarm:",
          formatRedactedDiagnostic(err),
        );
      }
    }
    return;
  }

  const targetWhen = Math.max(nowMs + MIN_RETRY_ALARM_LEAD_MS, earliestMs);
  if (typeof alarms.get === "function") {
    try {
      const existing = await alarms.get(OFFLINE_QUEUE_RETRY_ALARM_NAME);
      if (
        existing?.scheduledTime !== undefined &&
        Math.abs(existing.scheduledTime - targetWhen) < ALARM_DEDUPE_TOLERANCE_MS
      ) {
        return;
      }
    } catch (err) {
      console.warn(
        "[Inkade Clipper] failed to inspect offline queue retry alarm:",
        formatRedactedDiagnostic(err),
      );
    }
  }

  if (typeof alarms.create !== "function") return;
  try {
    await alarms.create(OFFLINE_QUEUE_RETRY_ALARM_NAME, { when: targetWhen });
  } catch (err) {
    console.warn(
      "[Inkade Clipper] failed to schedule offline queue retry alarm:",
      formatRedactedDiagnostic(err),
    );
  }
}
