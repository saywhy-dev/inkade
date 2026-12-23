import {
  CLIPPER_OFFLINE_QUEUE_REVISION_KEY,
  getLocalOnlyArea,
  readStored,
  writeStored,
} from "../../shared/storage/area.ts";
import { loadOfflineQueueItems, saveOfflineQueueItems } from "../../shared/storage/offline-queue.ts";
import {
  loadActiveClipperScopeKey,
  matchesClipperQueueScope,
} from "../../shared/storage/scope.ts";
import type {
  ClipperOfflineQueueItem,
  SaveOfflineQueueResult,
} from "../../shared/storage/types.ts";
import { getOfflineQueueBadgeCount, updateOfflineBadge } from "../offline-queue-policy.ts";
import { withOfflineQueueLock } from "./lock.ts";
import { syncOfflineQueueRetryAlarm } from "./retry-alarm.ts";

/**
 * Authoritative, scope-filtered projection of the offline queue.
 *
 * `revision` is the ordering token of the background single writer: it strictly increases on every
 * queue/scope write, so a surface can drop a snapshot that was produced before the state it already
 * holds (a late `storage.onChanged` re-read, an out-of-order acknowledgement, or a read that raced
 * a write) instead of rolling the badge back.
 */
export interface ClipperQueueSnapshot {
  readonly revision: number;
  readonly scopeKey: string | null;
  readonly items: readonly ClipperOfflineQueueItem[];
  readonly counts: ClipperQueueSnapshotCounts;
}

export interface ClipperQueueSnapshotCounts {
  readonly pending: number;
  readonly retryWait: number;
  readonly deadLetter: number;
  readonly evicted: number;
  readonly total: number;
}

/** Queue items belong solely to their scope; unscoped items are hidden when a real scope is active. */
function isScopeVisibleQueueItem(
  item: ClipperOfflineQueueItem,
  scopeKey: string | null,
): boolean {
  return matchesClipperQueueScope(item.targetScope, scopeKey);
}

function summarizeClipperQueueItems(
  items: readonly ClipperOfflineQueueItem[],
): ClipperQueueSnapshotCounts {
  let pending = 0;
  let retryWait = 0;
  let deadLetter = 0;
  let evicted = 0;
  for (const item of items) {
    if (item.status === "pending") pending += 1;
    else if (item.status === "retry_wait") retryWait += 1;
    else if (item.status === "dead_letter") deadLetter += 1;
    else evicted += 1;
  }
  return { pending, retryWait, deadLetter, evicted, total: items.length };
}

function parseRevision(raw: unknown): number | null {
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
}

async function readClipperQueueRevision(): Promise<number> {
  const stored = await readStored(
    getLocalOnlyArea(),
    CLIPPER_OFFLINE_QUEUE_REVISION_KEY,
    parseRevision,
  );
  return stored ?? 0;
}

/**
 * Advances the revision. Must run inside `withOfflineQueueLock`.
 *
 * The value is a hybrid logical clock (`max(previous + 1, Date.now())`) rather than a plain
 * counter: it stays strictly increasing across worker restarts, and it keeps increasing even if
 * extension storage is cleared, so a surface holding an older revision can never reject a fresh
 * snapshot forever.
 */
export async function bumpClipperQueueRevision(): Promise<number> {
  const next = Math.max((await readClipperQueueRevision()) + 1, Date.now());
  await writeStored(getLocalOnlyArea(), CLIPPER_OFFLINE_QUEUE_REVISION_KEY, next);
  return next;
}

/** Reads the authoritative snapshot. Must run inside `withOfflineQueueLock`. */
export async function readClipperQueueSnapshotLocked(): Promise<ClipperQueueSnapshot> {
  const [scopeKey, items, revision] = await Promise.all([
    loadActiveClipperScopeKey(),
    loadOfflineQueueItems(),
    readClipperQueueRevision(),
  ]);
  const visible = items.filter((item) => isScopeVisibleQueueItem(item, scopeKey));
  return { revision, scopeKey, items: visible, counts: summarizeClipperQueueItems(visible) };
}

/** Authoritative snapshot of the active connection scope, taken under the queue lock. */
export async function readClipperQueueSnapshot(): Promise<ClipperQueueSnapshot> {
  return withOfflineQueueLock(() => readClipperQueueSnapshotLocked());
}

/**
 * Persists the queue, advances the revision and refreshes the toolbar badge in one critical
 * section. Must run inside `withOfflineQueueLock`; returns the post-write authoritative snapshot.
 *
 * Callers keep their own failure policy (`assertSavedOfflineQueue` throws, the flush runner reports
 * a storage error), so the raw save result is handed back untouched.
 */
export async function commitClipperQueueItemsLocked(
  next: readonly ClipperOfflineQueueItem[],
): Promise<{ readonly save: SaveOfflineQueueResult; readonly snapshot: ClipperQueueSnapshot }> {
  const save = await saveOfflineQueueItems(next);
  if (save.ok) {
    await bumpClipperQueueRevision();
    await updateOfflineBadge(getOfflineQueueBadgeCount(next));
  }
  const snapshot = await readClipperQueueSnapshotLocked();
  if (save.ok) {
    await syncOfflineQueueRetryAlarm(snapshot.items);
  }
  return { save, snapshot };
}

/**
 * Narrows an untrusted message/storage payload to a snapshot. `counts` is always recomputed from
 * `items` through the same summarizer the writer uses, so a payload can never carry a badge number
 * that disagrees with the items it ships.
 */
export function parseClipperQueueSnapshot(raw: unknown): ClipperQueueSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as { readonly revision?: unknown; readonly scopeKey?: unknown; readonly items?: unknown };
  const revision = parseRevision(candidate.revision);
  if (revision === null || !Array.isArray(candidate.items)) return null;
  const items = candidate.items as readonly ClipperOfflineQueueItem[];
  return {
    revision,
    scopeKey: typeof candidate.scopeKey === "string" ? candidate.scopeKey : null,
    items,
    counts: summarizeClipperQueueItems(items),
  };
}
