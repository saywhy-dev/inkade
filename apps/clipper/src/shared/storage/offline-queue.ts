import {
  CLIPPER_OFFLINE_QUEUE_KEY,
  getLocalOnlyArea,
  readStored,
  writeStored,
} from "./area.ts";
import type {
  ClipperOfflineQueueItem,
  SaveOfflineQueueResult,
} from "./types.ts";

const VALID_QUEUE_KINDS = new Set<ClipperOfflineQueueItem["kind"]>([
  "clip-page",
  "save-highlight",
  "append-daily",
  "dispatch-ade",
  "ingest-url",
]);

function isValidOfflineQueueItem(value: unknown): value is ClipperOfflineQueueItem {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ClipperOfflineQueueItem>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.kind === "string" &&
    VALID_QUEUE_KINDS.has(candidate.kind) &&
    typeof candidate.payload === "object" &&
    candidate.payload !== null
  );
}

function parseQueue(raw: unknown): ClipperOfflineQueueItem[] | null {
  return Array.isArray(raw) ? raw.filter(isValidOfflineQueueItem) : null;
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
