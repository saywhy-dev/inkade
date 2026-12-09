import { loadOfflineQueueItems, saveOfflineQueueItems } from "../../shared/storage/offline-queue.ts";
import { generateNonce } from "../../shared/storage/pairing.ts";
import { loadActiveClipperScopeKey } from "../../shared/storage/scope.ts";
import type { ClipperOfflineQueueItem } from "../../shared/storage/types.ts";
import { computeClipperConnectionScopeKey } from "../../shared/storage/scope.ts";
import type { InkadeClient } from "@inkade/sdk";
import { attachSyncMetaToPayload, readSyncMetaFromPayload } from "../offline-action-registry.ts";
import {
  assertSavedOfflineQueue,
  buildInitialQueueError,
  capClipperQueueItems,
  getOfflineQueueBadgeCount,
  updateOfflineBadge,
} from "../offline-queue-policy.ts";
import { buildQueuedSyncMeta, decorateQueuedSyncItem } from "./metadata.ts";
import { consumeAttemptedSyncMeta } from "../sync-protocol.ts";
import type { ClipperQueuedSyncMeta } from "../sync-protocol.ts";
import type { EnqueueOfflineActionInput } from "./types.ts";

let offlineQueueWriteChain: Promise<void> = Promise.resolve();

/** Single-flight mutex serializing every read-modify-write sequence on CLIPPER_OFFLINE_QUEUE_KEY. */
export function withOfflineQueueLock<T>(operation: () => Promise<T>): Promise<T> {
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
  return item.targetScope !== undefined && activeScope !== null && item.targetScope !== activeScope;
}

export async function enqueueOfflineAction(
  input: EnqueueOfflineActionInput,
): Promise<import("./types.ts").ClipperQueuedSyncItem> {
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
      ...(targetScope !== null ? { targetScope } : {}),
    } as ClipperOfflineQueueItem;
    const next = capClipperQueueItems([...existing, entry]);
    await persistQueueAndBadge(next);
    return decorateQueuedSyncItem(entry, syncMeta);
  });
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
  return withOfflineQueueLock(() => persistQueueAndBadge([]));
}
