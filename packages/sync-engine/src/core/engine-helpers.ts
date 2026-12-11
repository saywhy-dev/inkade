import {
  asDocumentId,
  asSpaceId,
  createClientDeterministicId,
  ID_PREFIXES,
  markdownToPlainText,
  SYNC_ENTITY_TYPES,
  type SyncChecksumBucket,
  type SyncEntityType,
} from "@inkade/core";
import type {
  ReplicaSyncMeta,
  SyncEngineState,
  SyncSearchDocInput,
} from "../types/index.ts";
import type { EngineMutableState, SyncEngineOperationErrorCode } from "./engine-types.ts";

export const DEFAULT_LOCAL_DEBOUNCE_MS = 250;
export const DEFAULT_REQUEST_TIMEOUT_MS = 8_000;
export const DEFAULT_FALLBACK_PULL_INTERVAL_MS = 60_000;
export const DEFAULT_CHECKSUM_COOLDOWN_MS = 15 * 60 * 1000;
export const MAX_RETRY_BACKOFF_MS = 30_000;
export const MAX_BOOTSTRAP_RESTARTS = 2;
export const SINGLE_MUTATION_413_DLQ_MIN_BYTES = 16 * 1024;
export const KNOWN_ENTITY_TYPES = new Set<string>(SYNC_ENTITY_TYPES);

/** Typed failure for explicit engine operations that must not be silently swallowed. */
export class SyncEngineOperationError extends Error {
  readonly code: SyncEngineOperationErrorCode;

  constructor(code: SyncEngineOperationErrorCode, message: string) {
    super(message);
    this.name = "SyncEngineOperationError";
    this.code = code;
  }
}

/** Raised when pull/bootstrap payload contains an entity type missing from the client registry. */
export class UnknownSyncEntityTypeError extends Error {
  readonly entityType: string;
  readonly entityId: string;

  constructor(entityType: string, entityId: string) {
    super(`Unknown sync entity type "${entityType}" for entity ${entityId}`);
    this.name = "UnknownSyncEntityTypeError";
    this.entityType = entityType;
    this.entityId = entityId;
  }
}

export function createDiagnosticId(): string {
  return `diag_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`;
}

export function createDefaultClientId(): string {
  return `cli_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`;
}

export function createResolutionMutationId(): string {
  return `mut_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`;
}

export function measureJsonUtf8Bytes(value: unknown): number {
  const serialized = JSON.stringify(value);
  if (typeof TextEncoder === "function") {
    return new TextEncoder().encode(serialized).byteLength;
  }
  return serialized.length;
}

export function extractErrorStatus(err: unknown): number | null {
  if (!err || typeof err !== "object") return null;
  const rec = err as { readonly status?: unknown; readonly httpStatus?: unknown };
  if (typeof rec.status === "number" && Number.isFinite(rec.status)) return rec.status;
  if (typeof rec.httpStatus === "number" && Number.isFinite(rec.httpStatus)) return rec.httpStatus;
  return null;
}

export function extractErrorCode(err: unknown): string | null {
  if (!err || typeof err !== "object") return null;
  const code = (err as { readonly code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

export function extractErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function isTokenRevokedError(err: unknown): boolean {
  return extractErrorCode(err) === "TOKEN_REVOKED";
}

export function isSessionExpiredError(err: unknown): boolean {
  const code = extractErrorCode(err);
  if (code === "TOKEN_REVOKED") return false;
  return code === "SESSION_EXPIRED" || extractErrorStatus(err) === 401;
}

export function isPayloadTooLargeError(err: unknown): boolean {
  return extractErrorStatus(err) === 413 || extractErrorCode(err) === "PAYLOAD_TOO_LARGE";
}

export function isValidationBadRequestError(err: unknown): boolean {
  return extractErrorStatus(err) === 400 || extractErrorCode(err) === "VALIDATION_ERROR";
}

export function isQuotaExceededError(err: unknown): boolean {
  if (err instanceof Error && err.name === "QuotaExceededError") return true;
  return extractErrorCode(err) === "QuotaExceededError";
}

export function isTimeoutOrAbortError(err: unknown): boolean {
  if (err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError")) {
    return true;
  }
  const msg = extractErrorMessage(err);
  return /timed out|timeout|aborted/i.test(msg);
}

export function computePushBackoffMs(retryCount: number): number {
  const exponent = Math.max(0, retryCount - 1);
  return Math.min(MAX_RETRY_BACKOFF_MS, 1_000 * 2 ** exponent);
}

export function buildSearchDocInputFromRecord(
  data: Record<string, unknown>,
): SyncSearchDocInput | null {
  if (typeof data.id !== "string" || typeof data.spaceId !== "string") {
    return null;
  }
  if (data.visibility === "system_hidden") {
    return null;
  }
  if (typeof data.trashedAt === "string" && data.trashedAt.length > 0) {
    return null;
  }
  const title = typeof data.title === "string" ? data.title : "";
  const contentMarkdown = typeof data.contentMarkdown === "string" ? data.contentMarkdown : "";
  const contentText =
    typeof data.contentText === "string"
      ? data.contentText
      : markdownToPlainText(contentMarkdown);
  const tags = Array.isArray(data.tags)
    ? data.tags.filter((t): t is string => typeof t === "string")
    : [];
  const updatedAt =
    typeof data.updatedAt === "string" ? data.updatedAt : new Date().toISOString();

  return {
    id: asDocumentId(data.id),
    spaceId: asSpaceId(data.spaceId),
    title,
    contentText,
    tags,
    updatedAt,
  };
}

export function extractBucketDrift(
  localBuckets: readonly SyncChecksumBucket[],
  serverBuckets: readonly SyncChecksumBucket[],
): Map<SyncEntityType, number[]> {
  const localMap = new Map<string, SyncChecksumBucket>();
  const serverMap = new Map<string, SyncChecksumBucket>();
  const allKeys = new Set<string>();

  for (const b of localBuckets) {
    const k = `${b.entityType}:${b.bucket}`;
    localMap.set(k, b);
    allKeys.add(k);
  }
  for (const b of serverBuckets) {
    const k = `${b.entityType}:${b.bucket}`;
    serverMap.set(k, b);
    allKeys.add(k);
  }

  const driftedByType = new Map<SyncEntityType, Set<number>>();
  for (const k of allKeys) {
    const l = localMap.get(k);
    const s = serverMap.get(k);
    const matches =
      l !== undefined &&
      s !== undefined &&
      l.count === s.count &&
      l.hashHiSum === s.hashHiSum &&
      l.hashLoSum === s.hashLoSum;
    if (matches) continue;

    const sample = s ?? l;
    if (!sample) continue;
    const set = driftedByType.get(sample.entityType) ?? new Set<number>();
    set.add(sample.bucket);
    driftedByType.set(sample.entityType, set);
  }

  const out = new Map<SyncEntityType, number[]>();
  for (const [entityType, buckets] of driftedByType) {
    out.set(
      entityType,
      [...buckets].sort((a, b) => a - b),
    );
  }
  return out;
}

export function createInitialMeta(): ReplicaSyncMeta {
  return {
    key: "primary",
    syncEpoch: null,
    lastSeq: 0,
    scopeHash: null,
    bootstrapComplete: false,
    bootstrapPhase: "idle",
    bootstrapStartSeq: null,
    bootstrapCursor: null,
    lastChecksumAt: null,
    lastPullAt: null,
    lastPushAt: null,
    serverInstanceId: null,
  };
}

export function resolveInitialOnline(explicitOnline: boolean | undefined): boolean {
  if (explicitOnline !== undefined) return explicitOnline;
  if (typeof navigator !== "undefined") {
    const maybeOnline = (navigator as { readonly onLine?: unknown }).onLine;
    if (typeof maybeOnline === "boolean") {
      return maybeOnline;
    }
  }
  return true;
}

export function buildEngineStateSnapshot(
  namespace: string,
  clientId: string,
  state: EngineMutableState,
): SyncEngineState {
  const serverInstanceId = state.cachedMeta?.serverInstanceId ?? null;
  const syncEpoch = state.cachedMeta?.syncEpoch ?? null;
  const lastSeq = state.cachedMeta?.lastSeq ?? 0;
  const bootstrapComplete = state.cachedMeta?.bootstrapComplete ?? false;
  const prev = state.cachedStateSnapshot;
  if (
    prev !== null &&
    prev.phase === state.phase &&
    prev.online === state.online &&
    prev.isLeader === state.isLeader &&
    prev.namespace === namespace &&
    prev.clientId === clientId &&
    prev.serverInstanceId === serverInstanceId &&
    prev.syncEpoch === syncEpoch &&
    prev.lastSeq === lastSeq &&
    prev.bootstrapComplete === bootstrapComplete &&
    prev.pendingCount === state.cachedCounts.pendingCount &&
    prev.inFlightCount === state.cachedCounts.inFlightCount &&
    prev.conflictCount === state.cachedCounts.conflictCount &&
    prev.deadLetterCount === state.cachedCounts.deadLetterCount &&
    prev.pendingBlobCount === state.cachedCounts.pendingBlobCount &&
    prev.mergeReviewCount === state.cachedCounts.mergeReviewCount &&
    prev.lastSyncAt === state.lastSyncAt &&
    prev.lastError === state.lastError &&
    prev.quotaDegradedLevel === state.quotaDegradedLevel &&
    prev.droppedLegacyMutationsCount === state.droppedLegacyMutationsCount
  ) {
    return prev;
  }
  const next: SyncEngineState = {
    phase: state.phase,
    online: state.online,
    isLeader: state.isLeader,
    namespace,
    clientId,
    serverInstanceId,
    syncEpoch,
    lastSeq,
    bootstrapComplete,
    pendingCount: state.cachedCounts.pendingCount,
    inFlightCount: state.cachedCounts.inFlightCount,
    conflictCount: state.cachedCounts.conflictCount,
    deadLetterCount: state.cachedCounts.deadLetterCount,
    pendingBlobCount: state.cachedCounts.pendingBlobCount,
    mergeReviewCount: state.cachedCounts.mergeReviewCount,
    lastSyncAt: state.lastSyncAt,
    lastError: state.lastError,
    quotaDegradedLevel: state.quotaDegradedLevel,
    droppedLegacyMutationsCount: state.droppedLegacyMutationsCount,
  };
  state.cachedStateSnapshot = next;
  return next;
}

export async function callWithEngineTimeout<T>(
  stopSignal: AbortSignal,
  onlineSignal: AbortSignal,
  requestTimeoutMs: number,
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (stopSignal.aborted) {
    throw stopSignal.reason instanceof Error
      ? stopSignal.reason
      : new Error("SyncEngine stopped");
  }
  if (onlineSignal.aborted) {
    throw onlineSignal.reason instanceof Error
      ? onlineSignal.reason
      : new Error("SyncEngine went offline");
  }

  const timeoutController = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let signal: AbortSignal = timeoutController.signal;
  let onStopAbort: (() => void) | undefined;
  let onOfflineAbort: (() => void) | undefined;

  const nativeTimeout =
    typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
      ? AbortSignal.timeout(requestTimeoutMs)
      : null;

  if (nativeTimeout && typeof AbortSignal.any === "function") {
    signal = AbortSignal.any([nativeTimeout, stopSignal, onlineSignal]);
  } else {
    onStopAbort = () => timeoutController.abort(stopSignal.reason);
    onOfflineAbort = () => timeoutController.abort(onlineSignal.reason);
    stopSignal.addEventListener("abort", onStopAbort, { once: true });
    onlineSignal.addEventListener("abort", onOfflineAbort, { once: true });
    timer = setTimeout(() => {
      timeoutController.abort(
        new Error(`Sync request timed out after ${requestTimeoutMs}ms`),
      );
    }, requestTimeoutMs);
  }

  let onRaceAbort: (() => void) | undefined;
  const abortRace = new Promise<never>((_, reject) => {
    onRaceAbort = () => {
      if (signal.reason instanceof Error) {
        reject(signal.reason);
        return;
      }
      reject(
        new Error(`Sync request aborted or timed out after ${requestTimeoutMs}ms`),
      );
    };
    if (signal.aborted) {
      onRaceAbort();
    } else {
      signal.addEventListener("abort", onRaceAbort, { once: true });
    }
  });

  try {
    return await Promise.race([fn(signal), abortRace]);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
    if (onStopAbort) {
      stopSignal.removeEventListener("abort", onStopAbort);
    }
    if (onOfflineAbort) {
      onlineSignal.removeEventListener("abort", onOfflineAbort);
    }
    if (onRaceAbort) {
      signal.removeEventListener("abort", onRaceAbort);
    }
  }
}
