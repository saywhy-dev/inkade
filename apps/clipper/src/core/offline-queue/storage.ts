import {
  LOCAL_SYNC_STORAGE_VERSION,
  PROTOCOL_LITE_SYNC_PROTOCOL_VERSION,
} from "@inkade/core/protocol-lite";
import { loadOfflineQueueItems } from "../../shared/storage/offline-queue.ts";
import { generateNonce } from "../../shared/storage/pairing.ts";
import {
  computeClipperConnectionScopeKey,
  loadActiveClipperScopeKey,
  matchesClipperQueueScope,
} from "../../shared/storage/scope.ts";
import type { ClipperOfflineQueueItem } from "../../shared/storage/types.ts";
import type { InkadeClient } from "@inkade/sdk";
import {
  attachSyncMetaToPayload,
  readSyncMetaFromPayload,
} from "../offline-action-registry.ts";
import { assertSavedOfflineQueue, buildInitialQueueError, capClipperQueueItems } from "../offline-queue-policy.ts";
import {
  commitClipperQueueItemsLocked,
  type ClipperQueueSnapshot,
} from "./snapshot.ts";
import { buildQueuedSyncMeta, decorateQueuedSyncItem } from "./metadata.ts";
import { consumeAttemptedSyncMeta } from "../sync-protocol.ts";
import type { ClipperQueuedSyncMeta } from "../sync-protocol.ts";
import type { EnqueueOfflineActionInput } from "./types.ts";
import { withOfflineQueueLock } from "./lock.ts";

export { withOfflineQueueLock };

/**
 * Persists the queue through the single commit point (items + revision + badge) and applies the
 * queue writer's failure policy.
 */
async function persistQueueAndBadge(
  next: ClipperOfflineQueueItem[],
): Promise<ClipperQueueSnapshot> {
  const { save, snapshot } = await commitClipperQueueItemsLocked(next);
  assertSavedOfflineQueue(save);
  return snapshot;
}

export async function resolveClientFlushScopeKey(client: InkadeClient): Promise<string | null> {
  if (typeof client.getConnectionConfig === "function") {
    const cfg = client.getConnectionConfig();
    if (cfg && typeof cfg.baseUrl === "string" && cfg.baseUrl.trim().length > 0) {
      return computeClipperConnectionScopeKey(cfg.baseUrl, cfg.token ?? "");
    }
  }
  return loadActiveClipperScopeKey();
}

export function isForeignScopeQueueItem(
  item: ClipperOfflineQueueItem,
  activeScope: string | null,
): boolean {
  return !matchesClipperQueueScope(item.targetScope, activeScope);
}

export async function enqueueOfflineActionWithSnapshot(
  input: EnqueueOfflineActionInput,
): Promise<{
  readonly item: import("./types.ts").ClipperQueuedSyncItem;
  readonly snapshot: ClipperQueueSnapshot;
}> {
  return withOfflineQueueLock(async () => {
    const existing = await loadOfflineQueueItems();
    const targetScope = await loadActiveClipperScopeKey();
    const createdAt = new Date().toISOString();
    const attempted = consumeAttemptedSyncMeta(input.error);
    const existingOnPayload = readSyncMetaFromPayload(input.payload);
    const mergedOverrides: Partial<ClipperQueuedSyncMeta> | undefined =
      attempted || existingOnPayload || input.syncMeta
        ? { ...existingOnPayload, ...attempted, ...input.syncMeta }
        : undefined;
    const syncMeta = await buildQueuedSyncMeta(
      input.kind,
      input.payload,
      existing,
      mergedOverrides,
    );
    const payloadWithMeta = attachSyncMetaToPayload(input.payload, syncMeta);
    const entry = {
      id: `oq_${generateNonce()}`,
      kind: input.kind,
      payload: payloadWithMeta,
      label: input.label.trim() || input.kind,
      createdAt,
      attempts: 0,
      status: "pending" as const,
      nextRetryAt: null,
      lastError:
        input.initialError !== undefined
          ? input.initialError
          : buildInitialQueueError(input.error, createdAt),
      storageVersion: LOCAL_SYNC_STORAGE_VERSION,
      protocolVersion: PROTOCOL_LITE_SYNC_PROTOCOL_VERSION,
      ...(targetScope !== null ? { targetScope } : {}),
    } as ClipperOfflineQueueItem;
    const next = capClipperQueueItems([...existing, entry]);
    const snapshot = await persistQueueAndBadge(next);
    return { item: decorateQueuedSyncItem(entry, syncMeta), snapshot };
  });
}

export async function enqueueOfflineAction(
  input: EnqueueOfflineActionInput,
): Promise<import("./types.ts").ClipperQueuedSyncItem> {
  return (await enqueueOfflineActionWithSnapshot(input)).item;
}

export async function listClipperDeadLetterItems(options?: {
  readonly includeEvicted?: boolean | undefined;
}): Promise<ClipperOfflineQueueItem[]> {
  return (await loadOfflineQueueItems()).filter(
    (item) =>
      item.status === "dead_letter" ||
      (options?.includeEvicted === true && item.status === "evicted"),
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

export async function removeOfflineQueueItemWithSnapshot(id: string): Promise<{
  readonly items: ClipperOfflineQueueItem[];
  readonly snapshot: ClipperQueueSnapshot;
}> {
  return withOfflineQueueLock(async () => {
    const next = (await loadOfflineQueueItems()).filter((item) => item.id !== id);
    const snapshot = await persistQueueAndBadge(next);
    return { items: next, snapshot };
  });
}

export async function removeOfflineQueueItem(id: string): Promise<ClipperOfflineQueueItem[]> {
  return (await removeOfflineQueueItemWithSnapshot(id)).items;
}

export function discardClipperDeadLetterItem(id: string): Promise<ClipperOfflineQueueItem[]> {
  return removeOfflineQueueItem(id);
}

export async function clearOfflineQueueWithSnapshot(): Promise<ClipperQueueSnapshot> {
  return withOfflineQueueLock(() => persistQueueAndBadge([]));
}

export async function clearOfflineQueue(): Promise<void> {
  await clearOfflineQueueWithSnapshot();
}
