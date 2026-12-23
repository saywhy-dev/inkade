import {
  markdownToPlainText,
  type CustomObjectLifecycleOp,
  type CustomObjectPatchOp,
  type CustomObjectUpsertOp,
  type OpenEntityType,
  type SyncChecksumBucket,
  type SyncMutationOp,
} from "@inkade/core";
import {
  asDocumentId,
  asSpaceId,
  createClientDeterministicId,
  DOCUMENT_VISIBILITIES,
  ID_PREFIXES,
  isCustomEntityType,
  LOCAL_SYNC_STORAGE_VERSION,
  PROTOCOL_VERSION_MISMATCH,
  SYNC_OP_NAMES,
} from "@inkade/core/pure";
import type {
  ReplicaSyncMeta,
  SyncEngineState,
  SyncSearchDocInput,
} from "../types/index.ts";
import type {
  DiscardMutationPreview,
  EngineMutableState,
  EngineRuntimeContext,
} from "./engine-types.ts";
import type {
  ProtocolMismatchBlockedReason,
  ProtocolMismatchNamespaceReport,
  ProtocolMismatchReport,
} from "./protocol-mismatch-guard.ts";
import { isQuotaExceededError as isCoreQuotaExceededError } from "./quota.ts";

export const DEFAULT_LOCAL_DEBOUNCE_MS = 250;
export const DEFAULT_REQUEST_TIMEOUT_MS = 8_000;
export const DEFAULT_FALLBACK_PULL_INTERVAL_MS = 60_000;
export const DEFAULT_CHECKSUM_COOLDOWN_MS = 15 * 60 * 1000;
const MAX_RETRY_BACKOFF_MS = 30_000;
export const MAX_BOOTSTRAP_RESTARTS = 2;
export const SINGLE_MUTATION_413_DLQ_MIN_BYTES = 16 * 1024;

export { SyncEngineOperationError } from "../errors.ts";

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

export function isCustomObjectUpsertOp(op: SyncMutationOp): op is CustomObjectUpsertOp {
  return op.op === SYNC_OP_NAMES.byKey.ObjectUpsert && isCustomEntityType(op.entityType);
}

export function isCustomObjectPatchOp(op: SyncMutationOp): op is CustomObjectPatchOp {
  return op.op === SYNC_OP_NAMES.byKey.ObjectPatch && isCustomEntityType(op.entityType);
}

export function isCustomObjectLifecycleOp(op: SyncMutationOp): op is CustomObjectLifecycleOp {
  return op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle && isCustomEntityType(op.entityType);
}

/**
 * Returns the container/root entity ID for a sync mutation op: for `prose.patch`, `op.documentId`;
 * for `daily.append`, `op.entityId` (the parent daily document ID or `daily:YYYY-MM-DD` placeholder,
 * NOT the created outline node `op.nodeId`); otherwise `op.entityId`.
 * Use `extractOpAffectedEntityId` on the server when the affected child node ID is needed.
 */
export function getSyncOpContainerEntityId(op: SyncMutationOp): string {
  return op.op === SYNC_OP_NAMES.byKey.ProsePatch ? op.documentId : op.entityId;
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
  return code !== "TOKEN_REVOKED" && (code === "SESSION_EXPIRED" || extractErrorStatus(err) === 401);
}

export function isPayloadTooLargeError(err: unknown): boolean {
  return extractErrorStatus(err) === 413 || extractErrorCode(err) === "PAYLOAD_TOO_LARGE";
}

export function isValidationBadRequestError(err: unknown): boolean {
  return extractErrorStatus(err) === 400 || extractErrorCode(err) === "VALIDATION_ERROR";
}

export function readDiscardPreviewStaleFromError(error: unknown): {
  readonly isStale: boolean;
  readonly latestPreview: DiscardMutationPreview | null;
} {
  if (
    typeof error !== "object" ||
    error === null ||
    !("code" in error) ||
    (error as { readonly code?: unknown }).code !== "DISCARD_PREVIEW_STALE"
  ) {
    return { isStale: false, latestPreview: null };
  }
  const details = (error as { readonly details?: { readonly latestPreview?: unknown } }).details;
  const candidate = details?.latestPreview;
  if (
    typeof candidate === "object" &&
    candidate !== null &&
    "affectedMutationIds" in candidate &&
    "targetMutationId" in candidate
  ) {
    return { isStale: true, latestPreview: candidate as DiscardMutationPreview };
  }
  return { isStale: true, latestPreview: null };
}

export function isProtocolVersionMismatchError(err: unknown): boolean {
  if (extractErrorCode(err) === PROTOCOL_VERSION_MISMATCH) return true;
  if (extractErrorStatus(err) === 426) return true;
  if (err && typeof err === "object" && "details" in err) {
    const details = (err as { readonly details?: unknown }).details;
    if (details && typeof details === "object") {
      const rec = details as Record<string, unknown>;
      const nested =
        rec.error && typeof rec.error === "object"
          ? (rec.error as Record<string, unknown>)
          : null;
      if (nested?.code === PROTOCOL_VERSION_MISMATCH) return true;
      if (rec.code === PROTOCOL_VERSION_MISMATCH) return true;
    }
  }
  return false;
}

function extractDetectedProtocolVersion(err: unknown): number | null {
  if (!err || typeof err !== "object") return null;
  const detailsRaw = (err as { readonly details?: unknown }).details;
  const details =
    detailsRaw && typeof detailsRaw === "object"
      ? (detailsRaw as Record<string, unknown>)
      : null;
  const candidate = details?.protocolVersion;
  return typeof candidate === "number" && Number.isInteger(candidate) && candidate > 0
    ? candidate
    : null;
}

export function validateWorkspaceSchemaVersion(
  incoming: unknown,
  localVersion: number | null | undefined,
): string | null {
  if (incoming === undefined) return null;
  if (typeof incoming !== "number" || !Number.isInteger(incoming) || incoming < 0) {
    const rendered =
      typeof incoming === "string" ? incoming : JSON.stringify(incoming) ?? "undefined";
    return `Invalid workspaceSchemaVersion from server: ${rendered}`;
  }
  if (
    typeof localVersion === "number" &&
    Number.isInteger(localVersion) &&
    incoming < localVersion
  ) {
    return `Server workspaceSchemaVersion regressed (${localVersion} -> ${incoming})`;
  }
  return null;
}

export interface ProtocolMismatchBlockDetails {
  readonly expectedWorkspaceSchemaVersion?: number | null | undefined;
  readonly actualWorkspaceSchemaVersion?: unknown;
}

function normalizeActualWorkspaceSchemaVersion(value: unknown): number | string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") return value;
  return JSON.stringify(value) ?? "unknown";
}

export async function blockEngineForProtocolVersionMismatch(
  ctx: EngineRuntimeContext,
  source: "push" | "pull" | "bootstrap" | "checksum" | "storage",
  errOrMessage: unknown,
  reason: ProtocolMismatchBlockedReason = "protocol_version_mismatch",
  details?: ProtocolMismatchBlockDetails,
): Promise<void> {
  const message = typeof errOrMessage === "string" ? errOrMessage : extractErrorMessage(errOrMessage);
  const isSchemaRegression = reason === "workspace_schema_regression";
  const detected = isSchemaRegression ? null : extractDetectedProtocolVersion(errOrMessage);
  const expectedWorkspaceSchemaVersion = isSchemaRegression
    ? (details?.expectedWorkspaceSchemaVersion ?? null)
    : undefined;
  const actualWorkspaceSchemaVersion = isSchemaRegression
    ? normalizeActualWorkspaceSchemaVersion(details?.actualWorkspaceSchemaVersion)
    : undefined;
  const report: ProtocolMismatchReport = {
    blocked: true,
    expectedProtocolVersion: isSchemaRegression ? null : LOCAL_SYNC_STORAGE_VERSION,
    ...(isSchemaRegression
      ? {
          expectedWorkspaceSchemaVersion,
          actualWorkspaceSchemaVersion,
        }
      : {}),
    primaryReason: reason,
    totalIncompatibleMutations: 0,
    totalIncompatibleConflicts: 0,
    totalUncommittedDrafts: 0,
    totalPendingBlobs: 0,
    namespaces: [
      {
        namespace: ctx.namespace,
        active: true,
        detectedProtocolVersion: detected,
        incompatibleMutationCount: 0,
        incompatibleConflictCount: 0,
        uncommittedDraftCount: 0,
        pendingBlobCount: 0,
        blockedReasons: [reason],
      },
    ],
    recoveryActions: [
      "sync_with_legacy_client",
      "export_escape_bundle",
      "confirm_discard_and_reset_replica",
    ],
    needsDisposableReplicaReset: false,
  };
  ctx.state.protocolMismatchBlocked = true;
  ctx.state.blockedReason = reason;
  ctx.state.protocolMismatchReport = report;
  ctx.state.lastError = `Sync blocked (${reason}): ${message}`;
  await ctx.recordDiagnostic("error", source, ctx.state.lastError, {
    primaryReason: reason,
    ...(isSchemaRegression
      ? {
          expectedWorkspaceSchemaVersion: expectedWorkspaceSchemaVersion ?? null,
          actualWorkspaceSchemaVersion: actualWorkspaceSchemaVersion ?? null,
        }
      : detected !== null
        ? { detectedProtocolVersion: detected }
        : {}),
  });
  await ctx.refreshState();
}

export function isQuotaExceededError(err: unknown): boolean {
  return isCoreQuotaExceededError(err);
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
  const visibility = data.visibility;
  if (
    typeof data.id !== "string" ||
    typeof data.spaceId !== "string" ||
    (DOCUMENT_VISIBILITIES.is(visibility) &&
      visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden)
  ) {
    return null;
  }
  if (typeof data.trashedAt === "string" && data.trashedAt.length > 0) return null;
  const title = typeof data.title === "string" ? data.title : "";
  const contentMarkdown = typeof data.contentMarkdown === "string" ? data.contentMarkdown : "";
  const contentText =
    typeof data.contentText === "string"
      ? data.contentText
      : markdownToPlainText(contentMarkdown);
  const tags = Array.isArray(data.tags)
    ? data.tags.filter((t): t is string => typeof t === "string")
    : [];
  const updatedAt = typeof data.updatedAt === "string" ? data.updatedAt : new Date().toISOString();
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
): Map<OpenEntityType, number[]> {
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

  const driftedByType = new Map<OpenEntityType, Set<number>>();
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

  const out = new Map<OpenEntityType, number[]>();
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
    protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    workspaceSchemaVersion: null,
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

type EngineMutableStateWithInactiveDiagnostics = EngineMutableState & {
  readonly inactiveNamespaceDiagnostics?: readonly ProtocolMismatchNamespaceReport[] | undefined;
};

const EMPTY_INACTIVE_NAMESPACE_DIAGNOSTICS: readonly ProtocolMismatchNamespaceReport[] = [];

export function buildEngineStateSnapshot(
  namespace: string,
  clientId: string,
  state: EngineMutableState,
): SyncEngineState {
  const serverInstanceId = state.cachedMeta?.serverInstanceId ?? null;
  const syncEpoch = state.cachedMeta?.syncEpoch ?? null;
  const lastSeq = state.cachedMeta?.lastSeq ?? 0;
  const bootstrapComplete = state.cachedMeta?.bootstrapComplete ?? false;
  const inactiveNamespaceDiagnostics =
    (state as EngineMutableStateWithInactiveDiagnostics).inactiveNamespaceDiagnostics ??
    EMPTY_INACTIVE_NAMESPACE_DIAGNOSTICS;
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
    (prev.blockedCount ?? 0) === (state.cachedCounts.blockedCount ?? 0) &&
    prev.deadLetterCount === state.cachedCounts.deadLetterCount &&
    prev.pendingBlobCount === state.cachedCounts.pendingBlobCount &&
    prev.mergeReviewCount === state.cachedCounts.mergeReviewCount &&
    prev.lastSyncAt === state.lastSyncAt &&
    prev.lastError === state.lastError &&
    prev.quotaDegradedLevel === state.quotaDegradedLevel &&
    prev.droppedLegacyMutationsCount === state.droppedLegacyMutationsCount &&
    prev.protocolMismatchBlocked === state.protocolMismatchBlocked &&
    prev.blockedReason === state.blockedReason &&
    prev.protocolMismatch === state.protocolMismatchReport &&
    prev.inactiveNamespaceDiagnostics === inactiveNamespaceDiagnostics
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
    blockedCount: state.cachedCounts.blockedCount ?? 0,
    deadLetterCount: state.cachedCounts.deadLetterCount,
    pendingBlobCount: state.cachedCounts.pendingBlobCount,
    mergeReviewCount: state.cachedCounts.mergeReviewCount,
    lastSyncAt: state.lastSyncAt,
    lastError: state.lastError,
    quotaDegradedLevel: state.quotaDegradedLevel,
    droppedLegacyMutationsCount: state.droppedLegacyMutationsCount,
    protocolMismatchBlocked: state.protocolMismatchBlocked,
    blockedReason: state.blockedReason,
    protocolMismatch: state.protocolMismatchReport,
    inactiveNamespaceDiagnostics,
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
