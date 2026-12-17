import { MOBILE_KV_KEYS } from "./keys.ts";
import { readKvString, removeKvKey, writeKvString } from "./kv.ts";

export const MAX_READING_PROGRESS_ENTRIES = 200;
const MIN_VISIBLE_READING_PROGRESS = 0.05;
const MAX_VISIBLE_READING_PROGRESS = 0.98;
const MIN_PERSISTED_READING_PROGRESS = 0.02;
const COMPLETE_READING_PROGRESS_THRESHOLD = 0.99;

export type ReadingProgressListener = (map: Readonly<Record<string, number>>) => void;

type ProgressEntry = readonly [docId: string, progress: number];

const listeners = new Set<ReadingProgressListener>();
const cancelFlushListeners = new Set<() => void>();
let cachedEntries: ProgressEntry[] | null = null;
let cachedMap: Readonly<Record<string, number>> | null = null;

function normalizeProgressValue(raw: number): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  const clamped = Math.min(1, Math.max(0, raw));
  if (clamped <= MIN_PERSISTED_READING_PROGRESS) return null;
  if (clamped >= COMPLETE_READING_PROGRESS_THRESHOLD) return 1;
  return Math.round(clamped * 10_000) / 10_000;
}

function buildFrozenMap(entries: readonly ProgressEntry[]): Readonly<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const [docId, progress] of entries) {
    out[docId] = progress;
  }
  return Object.freeze(out);
}

function parsePersistedEntries(raw: string | null): ProgressEntry[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    const deduped = new Map<string, number>();

    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (!Array.isArray(item) || item.length < 2) continue;
        const docId = typeof item[0] === "string" ? item[0].trim() : "";
        const val = typeof item[1] === "number" ? normalizeProgressValue(item[1]) : null;
        if (!docId || val === null) continue;
        deduped.delete(docId);
        deduped.set(docId, val);
      }
    } else if (parsed && typeof parsed === "object") {
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        const docId = key.trim();
        const val = typeof value === "number" ? normalizeProgressValue(value) : null;
        if (!docId || val === null) continue;
        deduped.delete(docId);
        deduped.set(docId, val);
      }
    }

    const entries = [...deduped.entries()];
    return entries.length > MAX_READING_PROGRESS_ENTRIES
      ? entries.slice(entries.length - MAX_READING_PROGRESS_ENTRIES)
      : entries;
  } catch {
    // intentional-fallback: best-effort collection failed; empty result is a safe fallback
    return [];
  }
}

function ensureLoaded(): {
  readonly entries: ProgressEntry[];
  readonly map: Readonly<Record<string, number>>;
} {
  if (cachedEntries === null || cachedMap === null) {
    cachedEntries = parsePersistedEntries(readKvString(MOBILE_KV_KEYS.readingProgress));
    cachedMap = buildFrozenMap(cachedEntries);
  }
  return { entries: cachedEntries, map: cachedMap };
}

function notifyListeners(nextMap: Readonly<Record<string, number>>): void {
  for (const listener of listeners) {
    listener(nextMap);
  }
}

/**
 * Returns true when a document's reading progress should render an in-progress indicator
 * (past initial glance > 5% and not yet finished < 98%).
 */
export function isVisibleReadingProgress(progress: number): boolean {
  return (
    typeof progress === "number" &&
    Number.isFinite(progress) &&
    progress > MIN_VISIBLE_READING_PROGRESS &&
    progress < MAX_VISIBLE_READING_PROGRESS
  );
}

/**
 * Returns a stable readonly snapshot of persisted reading progress keyed by document ID.
 */
export function readReadingProgressMap(): Readonly<Record<string, number>> {
  return ensureLoaded().map;
}

/**
 * Returns the persisted reading progress `[0, 1]` for a document, or `0` if none is stored.
 */
export function getDocumentReadingProgress(docId: string): number {
  const trimmed = docId.trim();
  if (!trimmed) return 0;
  return ensureLoaded().map[trimmed] ?? 0;
}

/**
 * Persists a document's reading progress clamped to `[0, 1]` with bounded LRU eviction (200 docs).
 * Entries `<= 0.02` are cleared; entries `>= 0.99` are stored cleanly as `1`.
 */
export function saveDocumentReadingProgress(
  docId: string,
  progress: number,
): Readonly<Record<string, number>> {
  const trimmed = docId.trim();
  const current = ensureLoaded();
  if (!trimmed || typeof progress !== "number" || !Number.isFinite(progress)) {
    return current.map;
  }

  const normalized = normalizeProgressValue(progress);
  const existingIdx = current.entries.findIndex(([id]) => id === trimmed);
  const existingVal = existingIdx >= 0 ? current.entries[existingIdx]?.[1] : undefined;

  if (normalized === null) {
    if (existingIdx === -1) return current.map;
    const nextEntries = current.entries.filter(([id]) => id !== trimmed);
    cachedEntries = nextEntries;
    cachedMap = buildFrozenMap(nextEntries);
    if (nextEntries.length === 0) {
      removeKvKey(MOBILE_KV_KEYS.readingProgress);
    } else {
      writeKvString(MOBILE_KV_KEYS.readingProgress, JSON.stringify(nextEntries));
    }
    notifyListeners(cachedMap);
    return cachedMap;
  }

  if (existingIdx === current.entries.length - 1 && existingVal === normalized) {
    return current.map;
  }

  const withoutDoc =
    existingIdx >= 0 ? current.entries.filter(([id]) => id !== trimmed) : [...current.entries];
  withoutDoc.push([trimmed, normalized]);
  const bounded =
    withoutDoc.length > MAX_READING_PROGRESS_ENTRIES
      ? withoutDoc.slice(withoutDoc.length - MAX_READING_PROGRESS_ENTRIES)
      : withoutDoc;

  cachedEntries = bounded;
  cachedMap = buildFrozenMap(bounded);
  writeKvString(MOBILE_KV_KEYS.readingProgress, JSON.stringify(bounded));
  notifyListeners(cachedMap);
  return cachedMap;
}

/**
 * Registers an active reading-progress tracker so session purge can cancel pending debounce timers
 * and buffered entries before wiping KV, preventing unmount flushes from writing stale progress back.
 */
export function registerReadingProgressCancelListener(listener: () => void): () => void {
  cancelFlushListeners.add(listener);
  return () => {
    cancelFlushListeners.delete(listener);
  };
}

/**
 * Cancels all pending throttled/unmount reading-progress flushes across mounted trackers.
 */
function cancelAllPendingReadingProgressFlushes(): void {
  for (const cancel of [...cancelFlushListeners]) {
    cancel();
  }
}

/**
 * Clears all persisted mobile reading progress entries and notifies subscribers.
 */
export function clearReadingProgress(): void {
  cancelAllPendingReadingProgressFlushes();
  removeKvKey(MOBILE_KV_KEYS.readingProgress);
  cachedEntries = [];
  cachedMap = Object.freeze({});
  notifyListeners(cachedMap);
}

/**
 * Subscribes to reading progress changes; returns an unsubscribe function.
 */
export function subscribeReadingProgress(listener: ReadingProgressListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
