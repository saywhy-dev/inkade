import { VALID_QUEUE_KINDS } from "../../core/offline-action-registry.ts";
import {
  CLIPPER_OFFLINE_QUEUE_KEY,
  getLocalOnlyArea,
  readStored,
  writeStored,
} from "./area.ts";
import type {
  ClipperOfflineQueueItem,
  ClipperOfflineQueueItemError,
  ClipperOfflineQueueItemStatus,
  SaveOfflineQueueResult,
} from "./types.ts";

const VALID_STATUSES = new Set<ClipperOfflineQueueItemStatus>([
  "pending",
  "retry_wait",
  "dead_letter",
  "evicted",
]);

function normalizeStructuredError(
  raw: unknown,
  fallbackAt: string,
): ClipperOfflineQueueItemError | null {
  if (typeof raw === "string") {
    return raw.trim() ? { message: raw, at: fallbackAt } : null;
  }
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<ClipperOfflineQueueItemError>;
  if (typeof candidate.message !== "string" || !candidate.message.trim()) return null;
  return {
    ...(typeof candidate.status === "number" ? { status: candidate.status } : {}),
    ...(typeof candidate.code === "string" ? { code: candidate.code } : {}),
    message: candidate.message,
    at: typeof candidate.at === "string" ? candidate.at : fallbackAt,
  };
}

interface LegacyOfflineQueueShape {
  readonly id?: unknown;
  readonly kind?: unknown;
  readonly label?: unknown;
  readonly createdAt?: unknown;
  readonly attempts?: unknown;
  readonly status?: unknown;
  readonly nextRetryAt?: unknown;
  readonly lastError?: unknown;
  readonly lastErrorDetail?: unknown;
  readonly targetScope?: unknown;
  readonly storageVersion?: unknown;
  readonly protocolVersion?: unknown;
  readonly payload?: unknown;
}

function normalizeOfflineQueueItem(value: unknown): ClipperOfflineQueueItem | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as LegacyOfflineQueueShape;
  if (
    typeof raw.id !== "string" ||
    typeof raw.kind !== "string" ||
    !VALID_QUEUE_KINDS.has(raw.kind as ClipperOfflineQueueItem["kind"]) ||
    typeof raw.payload !== "object" ||
    raw.payload === null
  ) {
    return null;
  }

  const createdAt =
    typeof raw.createdAt === "string" && raw.createdAt ? raw.createdAt : new Date().toISOString();
  const status: ClipperOfflineQueueItemStatus =
    typeof raw.status === "string" && VALID_STATUSES.has(raw.status as ClipperOfflineQueueItemStatus)
      ? (raw.status as ClipperOfflineQueueItemStatus)
      : "pending";
  const lastError =
    normalizeStructuredError(raw.lastError, createdAt) ??
    normalizeStructuredError(raw.lastErrorDetail, createdAt);

  const targetScope =
    typeof raw.targetScope === "string" && raw.targetScope.trim().length > 0
      ? raw.targetScope.trim()
      : undefined;
  const storageVersion =
    typeof raw.storageVersion === "number" &&
    Number.isSafeInteger(raw.storageVersion) &&
    raw.storageVersion > 0
      ? raw.storageVersion
      : undefined;
  const protocolVersion =
    typeof raw.protocolVersion === "number" &&
    Number.isSafeInteger(raw.protocolVersion) &&
    raw.protocolVersion > 0
      ? raw.protocolVersion
      : undefined;

  return {
    id: raw.id,
    kind: raw.kind as ClipperOfflineQueueItem["kind"],
    payload: raw.payload,
    label: typeof raw.label === "string" && raw.label ? raw.label : raw.kind,
    createdAt,
    attempts: typeof raw.attempts === "number" && Number.isFinite(raw.attempts) ? raw.attempts : 0,
    status,
    nextRetryAt:
      typeof raw.nextRetryAt === "string" || raw.nextRetryAt === null ? raw.nextRetryAt : null,
    lastError,
    ...(targetScope !== undefined ? { targetScope } : {}),
    ...(storageVersion !== undefined ? { storageVersion } : {}),
    ...(protocolVersion !== undefined ? { protocolVersion } : {}),
  } as ClipperOfflineQueueItem;
}

function parseQueue(raw: unknown): ClipperOfflineQueueItem[] | null {
  if (!Array.isArray(raw)) return null;
  const out: ClipperOfflineQueueItem[] = [];
  for (const item of raw) {
    const normalized = normalizeOfflineQueueItem(item);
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
