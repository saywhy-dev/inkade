import {
  computeExponentialBackoffMs,
  isInkadeApiError,
  isRetryableOfflineStatus,
} from "@inkade/sdk";
import type {
  ClipperOfflineQueueItem,
  ClipperOfflineQueueItemBase,
  ClipperOfflineQueueItemError,
  ClipperOfflineQueueItemStatus,
  SaveOfflineQueueError,
  SaveOfflineQueueResult,
} from "../shared/storage/types.ts";
import { getWebExt } from "../shared/webext.ts";

export const DEFAULT_OFFLINE_MAX_RETRY_ATTEMPTS = 10;
export const DEFAULT_OFFLINE_MAX_DEAD_LETTER_ITEMS = 200;
const INITIAL_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 5 * 60 * 1_000;
const MAX_OFFLINE_QUEUE_ITEMS = 100;
export const MAX_DEAD_LETTER_ITEMS = DEFAULT_OFFLINE_MAX_DEAD_LETTER_ITEMS;

type OfflineErrorClassification = "retryable" | "dead_letter";

interface ClassifiedOfflineError {
  readonly classification: OfflineErrorClassification;
  readonly status?: number | undefined;
  readonly code?: string | undefined;
  readonly message: string;
}

function extractOfflineErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (typeof error === "number" || typeof error === "boolean" || typeof error === "bigint") {
    return String(error);
  }
  if (typeof error === "object" && error !== null && "message" in error) {
    const msg = error.message;
    if (typeof msg === "string" && msg.trim().length > 0) return msg;
  }
  try {
    return JSON.stringify(error) ?? "Unknown offline error";
  } catch {
    // intentional-fallback: best-effort error formatting failed; return safe fallback message
    return "Unknown offline error";
  }
}

export function classifyOfflineMutationError(error: unknown): ClassifiedOfflineError {
  if (isInkadeApiError(error)) {
    return {
      classification: isRetryableOfflineStatus(error.status) ? "retryable" : "dead_letter",
      status: error.status,
      code: error.code,
      message: error.message,
    };
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof error.status === "number"
  ) {
    const status = error.status;
    const code = "code" in error && typeof error.code === "string" ? error.code : undefined;
    return {
      classification: isRetryableOfflineStatus(status) ? "retryable" : "dead_letter",
      status,
      ...(code ? { code } : {}),
      message: extractOfflineErrorMessage(error),
    };
  }
  return {
    classification: "retryable",
    message: extractOfflineErrorMessage(error),
  };
}

export function computeOfflineRetryBackoffMs(
  attempts: number,
  baseMs = INITIAL_BACKOFF_MS,
  maxMs = MAX_BACKOFF_MS,
): number {
  return computeExponentialBackoffMs(attempts, {
    initialDelayMs: baseMs,
    maxDelayMs: maxMs,
    maxExponent: 10,
  });
}

export function computeOfflineNextRetryAt(attempts: number, nowMs = Date.now()): string {
  return new Date(nowMs + computeOfflineRetryBackoffMs(attempts)).toISOString();
}

export interface OfflineFlushOptions {
  readonly respectBackoff?: boolean | undefined;
  readonly maxDeadLetterItems?: number | undefined;
  readonly now?: number | undefined;
}

export interface OfflineFlushResult {
  readonly synced: number;
  readonly remaining: number;
  readonly deadLetterCount?: number | undefined;
  readonly blockedByQuarantine?: boolean | undefined;
  readonly quarantinedCount?: number | undefined;
  readonly lastError?: string | undefined;
}

export interface OfflineRetryItemResult {
  readonly synced: boolean;
  readonly remaining: number;
  readonly deadLetterCount: number;
  readonly blockedByQuarantine?: boolean | undefined;
  readonly status?: ClipperOfflineQueueItemStatus | undefined;
  readonly error?: string | undefined;
}

class OfflineQueueStorageError extends Error {
  readonly code: SaveOfflineQueueError;

  constructor(code: SaveOfflineQueueError) {
    super(
      code === "quota_exceeded"
        ? "Offline queue storage quota exceeded"
        : "Failed to persist offline queue",
    );
    this.name = "OfflineQueueStorageError";
    this.code = code;
  }
}

export function assertSavedOfflineQueue(result: SaveOfflineQueueResult): void {
  if (!result.ok) throw new OfflineQueueStorageError(result.error);
}

export function countClipperQueueBuckets(items: readonly ClipperOfflineQueueItem[]): {
  readonly activeCount: number;
  readonly deadLetterCount: number;
  readonly evictedCount: number;
  readonly deadLetterItems: readonly ClipperOfflineQueueItem[];
} {
  const deadLetterItems = items.filter((item) => item.status === "dead_letter");
  const evictedCount = items.filter((item) => item.status === "evicted").length;
  return {
    activeCount: items.length - deadLetterItems.length - evictedCount,
    deadLetterCount: deadLetterItems.length,
    evictedCount,
    deadLetterItems,
  };
}

export function getOfflineQueueBadgeCount(items: readonly ClipperOfflineQueueItem[]): number {
  const counts = countClipperQueueBuckets(items);
  return counts.activeCount + counts.deadLetterCount;
}

/**
 * Caps active and dead-letter buckets independently. Overflow items in *both* buckets transition
 * to `"evicted"` instead of being deleted, so user-captured content always stays recoverable
 * (previously the oldest active actions beyond the cap were silently dropped).
 */
export function capClipperQueueItems(
  items: readonly ClipperOfflineQueueItem[],
  maxDeadLetterItems: number = MAX_DEAD_LETTER_ITEMS,
): ClipperOfflineQueueItem[] {
  const effectiveMaxDead = maxDeadLetterItems > 0 ? maxDeadLetterItems : MAX_DEAD_LETTER_ITEMS;
  const active = items.filter((item) => item.status !== "dead_letter" && item.status !== "evicted");
  const dead = items.filter((item) => item.status === "dead_letter");
  const evictActiveIds = new Set(
    active.slice(0, Math.max(0, active.length - MAX_OFFLINE_QUEUE_ITEMS)).map((item) => item.id),
  );
  const evictDeadIds = new Set(
    dead.length > effectiveMaxDead
      ? [...dead]
          .sort((a, b) =>
            (a.lastError?.at ?? a.createdAt).localeCompare(b.lastError?.at ?? b.createdAt),
          )
          .slice(0, dead.length - effectiveMaxDead)
          .map((item) => item.id)
      : [],
  );
  if (evictActiveIds.size === 0 && evictDeadIds.size === 0) return [...items];
  return items.map((item) => {
    if (evictActiveIds.has(item.id) || evictDeadIds.has(item.id)) {
      return { ...item, status: "evicted" as const, nextRetryAt: null };
    }
    return item;
  });
}

const NETWORK_ERROR_RE =
  /failed to fetch|networkerror|network request failed|fetch failed|load failed|econnrefused|enotfound|etimedout|econnreset|timeout|offline/i;

function isOfflineNavigator(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

export function isOfflineAuthFailureError(error: unknown): boolean {
  let status: number | undefined;
  if (isInkadeApiError(error)) {
    status = error.status;
  } else if (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof error.status === "number"
  ) {
    status = error.status;
  }
  return status === 401 || status === 403;
}

export function isRetryableNetworkError(error: unknown): boolean {
  if (isInkadeApiError(error)) return isRetryableOfflineStatus(error.status);
  if (error instanceof TypeError) {
    return NETWORK_ERROR_RE.test(error.message) || isOfflineNavigator();
  }
  const msg = error instanceof Error ? error.message : String(error);
  return NETWORK_ERROR_RE.test(msg) || isOfflineNavigator();
}

export function buildInitialQueueError(
  err: unknown,
  at: string,
): ClipperOfflineQueueItemError | null {
  if (err === undefined || err === null) return null;
  const classified = classifyOfflineMutationError(err);
  return {
    ...(classified.status !== undefined ? { status: classified.status } : {}),
    ...(classified.code !== undefined ? { code: classified.code } : {}),
    message: classified.message,
    at,
  };
}

export function buildFailedQueueItemPatch(
  item: ClipperOfflineQueueItem,
  err: unknown,
  nowMs: number,
): ClipperOfflineQueueItem {
  const classified = classifyOfflineMutationError(err);
  const nextAttempts = item.attempts + 1;
  const at = new Date(nowMs).toISOString();
  const lastError: ClipperOfflineQueueItemError = {
    ...(classified.status !== undefined ? { status: classified.status } : {}),
    ...(classified.code !== undefined ? { code: classified.code } : {}),
    message: classified.message,
    at,
  };
  const isDead =
    classified.classification === "dead_letter" || nextAttempts >= DEFAULT_OFFLINE_MAX_RETRY_ATTEMPTS;
  const status: ClipperOfflineQueueItemStatus = isDead ? "dead_letter" : "retry_wait";

  return {
    ...item,
    attempts: nextAttempts,
    status,
    nextRetryAt: isDead ? null : computeOfflineNextRetryAt(nextAttempts, nowMs),
    lastError,
  };
}

/** Single canonical formatter for offline queue item error banners and Markdown exports. */
export function formatQueueItemErrorText(
  item: Pick<ClipperOfflineQueueItemBase, "lastError">,
  options?: { readonly includeHttpPrefix?: boolean | undefined; readonly includeCode?: boolean | undefined },
): string | null {
  const err = item.lastError;
  if (!err) return null;
  const statusPart =
    err.status !== undefined ? (options?.includeHttpPrefix ? `HTTP ${err.status}` : String(err.status)) : null;
  const parts = [statusPart, options?.includeCode ? err.code : null, err.message].filter(
    (part): part is string => Boolean(part),
  );
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function combineQueueErrors(
  actionError: string | undefined,
  storageError: string | undefined,
): string | undefined {
  if (!storageError) return actionError;
  return actionError ? `${actionError}; ${storageError}` : storageError;
}

export async function updateOfflineBadge(count: number): Promise<void> {
  const action = getWebExt()?.action;
  if (!action) return;
  try {
    if (count > 0) {
      await action.setBadgeBackgroundColor({ color: "#d97706" });
      await action.setBadgeText({ text: String(count) });
    } else {
      await action.setBadgeText({ text: "" });
    }
  } catch {
    // intentional-fallback: badge APIs are unavailable in headless/test contexts; the queue is
    // already persisted, so badge failure must not roll back the write.
  }
}

/**
 * Summarizes a flush save for the caller. The badge itself is refreshed by the queue commit point
 * (`commitClipperQueueItemsLocked`), so this stays a pure result projection.
 */
export function finalizeQueueSave(
  prevItems: readonly ClipperOfflineQueueItem[],
  nextItems: readonly ClipperOfflineQueueItem[],
  saveRes: SaveOfflineQueueResult,
): { readonly saved: boolean; readonly remaining: number; readonly deadLetterCount: number; readonly storageError?: string } {
  if (!saveRes.ok) {
    const prev = countClipperQueueBuckets(prevItems);
    return {
      saved: false,
      remaining: prev.activeCount,
      deadLetterCount: prev.deadLetterCount,
      storageError: new OfflineQueueStorageError(saveRes.error).message,
    };
  }
  const counts = countClipperQueueBuckets(nextItems);
  return { saved: true, remaining: counts.activeCount, deadLetterCount: counts.deadLetterCount };
}
