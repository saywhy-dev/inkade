import { isPlainRecord } from "@inkade/core/pure";
import type {
  ClipperOfflineQueueItem,
  ClipperOfflineQueueItemError,
  ClipperOfflineQueueItemStatus,
} from "./types.ts";

/**
 * Single-source queue action kind & status sets and normalizers shared by
 * `shared/storage/offline-queue.ts`, `core/offline-queue/storage-migration.ts`,
 * and `core/scope-quarantine.ts`. Kept free of `core/` imports to avoid cycles.
 */
const CLIPPER_QUEUE_KINDS = [
  "clip-page",
  "save-highlight",
  "append-daily",
  "dispatch-ade",
  "ingest-url",
] as const;

export const VALID_CLIPPER_QUEUE_KINDS: ReadonlySet<string> = new Set<string>(
  CLIPPER_QUEUE_KINDS,
);

export const VALID_CLIPPER_QUEUE_STATUSES: ReadonlySet<string> = new Set<string>([
  "pending",
  "retry_wait",
  "dead_letter",
  "evicted",
]);

function isClipperQueueKind(value: unknown): value is ClipperOfflineQueueItem["kind"] {
  return typeof value === "string" && VALID_CLIPPER_QUEUE_KINDS.has(value);
}

function isClipperQueueStatus(value: unknown): value is ClipperOfflineQueueItemStatus {
  return typeof value === "string" && VALID_CLIPPER_QUEUE_STATUSES.has(value);
}

export function normalizeClipperQueueError(
  raw: unknown,
  fallbackAt: string,
): ClipperOfflineQueueItemError | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string") {
    return raw.trim().length > 0 ? { message: raw, at: fallbackAt } : null;
  }
  if (!isPlainRecord(raw)) return null;
  if (typeof raw.message !== "string" || raw.message.trim().length === 0) return null;
  return {
    ...(typeof raw.status === "number" ? { status: raw.status } : {}),
    ...(typeof raw.code === "string" ? { code: raw.code } : {}),
    message: raw.message,
    at: typeof raw.at === "string" && raw.at.length > 0 ? raw.at : fallbackAt,
  };
}

export function normalizeClipperOfflineQueueItem(
  value: unknown,
  fallbackCreatedAt: string = new Date().toISOString(),
): ClipperOfflineQueueItem | null {
  if (!isPlainRecord(value)) return null;
  if (typeof value.id !== "string" || value.id.length === 0) return null;
  if (!isClipperQueueKind(value.kind)) return null;
  if (!isPlainRecord(value.payload)) return null;

  const createdAt =
    typeof value.createdAt === "string" && value.createdAt.length > 0
      ? value.createdAt
      : fallbackCreatedAt;
  const status: ClipperOfflineQueueItemStatus = isClipperQueueStatus(value.status)
    ? value.status
    : "pending";
  const lastError =
    normalizeClipperQueueError(value.lastError, createdAt) ??
    normalizeClipperQueueError(value.lastErrorDetail, createdAt);

  const targetScope =
    typeof value.targetScope === "string" && value.targetScope.trim().length > 0
      ? value.targetScope.trim()
      : undefined;
  const storageVersion =
    typeof value.storageVersion === "number" &&
    Number.isSafeInteger(value.storageVersion) &&
    value.storageVersion > 0
      ? value.storageVersion
      : undefined;
  const protocolVersion =
    typeof value.protocolVersion === "number" &&
    Number.isSafeInteger(value.protocolVersion) &&
    value.protocolVersion > 0
      ? value.protocolVersion
      : undefined;

  const payload: object = value.payload;
  return {
    id: value.id,
    kind: value.kind,
    payload,
    label: typeof value.label === "string" && value.label.length > 0 ? value.label : value.kind,
    createdAt,
    attempts:
      typeof value.attempts === "number" && Number.isFinite(value.attempts) ? value.attempts : 0,
    status,
    nextRetryAt:
      typeof value.nextRetryAt === "string" || value.nextRetryAt === null
        ? value.nextRetryAt
        : null,
    lastError,
    ...(targetScope !== undefined ? { targetScope } : {}),
    ...(storageVersion !== undefined ? { storageVersion } : {}),
    ...(protocolVersion !== undefined ? { protocolVersion } : {}),
  } as ClipperOfflineQueueItem;
}
