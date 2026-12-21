import {
  CLIPPER_OFFLINE_QUEUE_KEY,
  getLocalOnlyArea,
  readStored,
  writeStored,
} from "./area.ts";
import { normalizeClipperOfflineQueueItem } from "./offline-queue-normalize.ts";
import type { ClipperOfflineQueueItem, SaveOfflineQueueResult } from "./types.ts";

function parseQueue(raw: unknown): ClipperOfflineQueueItem[] | null {
  if (!Array.isArray(raw)) return null;
  const out: ClipperOfflineQueueItem[] = [];
  for (const item of raw) {
    const normalized = normalizeClipperOfflineQueueItem(item);
    if (normalized) out.push(normalized);
  }
  return out;
}

export async function loadOfflineQueueItems(): Promise<ClipperOfflineQueueItem[]> {
  const items = await readStored(getLocalOnlyArea(), CLIPPER_OFFLINE_QUEUE_KEY, parseQueue);
  return items ?? [];
}

export async function saveOfflineQueueItems(
  items: readonly ClipperOfflineQueueItem[],
): Promise<SaveOfflineQueueResult> {
  const error = await writeStored(getLocalOnlyArea(), CLIPPER_OFFLINE_QUEUE_KEY, [...items]);
  return error === null ? { ok: true } : { ok: false, error };
}
