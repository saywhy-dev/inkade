import { sha256Hex } from "@inkade/core/clipper-lite";
import {
  ignoreExpectedError,
  isNonEmptyStringPure,
  isNonNegSafeIntPure,
  isPlainRecordPure,
  isStorageMigrationTerminalComplete,
  LEGACY_LOCAL_SYNC_STORAGE_VERSION,
  LOCAL_SYNC_STORAGE_VERSION,
  parseStorageMigrationRecord,
  serializeStorageMigrationRecord,
  shouldResumeStorageMigrationForward,
  STORAGE_MIGRATION_RECORD_SCHEMA_VERSION,
  type StorageMigrationRecord,
} from "@inkade/core/worker-safe";
import {
  CLIPPER_OFFLINE_QUEUE_KEY,
  CLIPPER_OFFLINE_QUEUE_QUARANTINE_KEY,
  CLIPPER_OFFLINE_QUEUE_REVISION_KEY,
  CLIPPER_OFFLINE_QUEUE_V3_BACKUP_KEY,
  CLIPPER_STORAGE_MIGRATION_KEY,
  CLIPPER_SYNC_CLIENT_STATE_KEY,
  CLIPPER_SYNC_CLIENT_V3_BACKUP_KEY,
  getLocalOnlyArea,
  mirrorKeyToLocalStorage,
  removeMirrorKeyFromLocalStorage,
} from "../../shared/storage/area.ts";
import {
  normalizeClipperQueueError,
  VALID_CLIPPER_QUEUE_KINDS,
  VALID_CLIPPER_QUEUE_STATUSES,
} from "../../shared/storage/offline-queue-normalize.ts";
import type {
  ClipperOfflineQueueItemError,
  ClipperOfflineQueueItemStatus,
} from "../../shared/storage/types.ts";
import type { WebExtStorageArea } from "../../shared/webext.ts";
import { withOfflineQueueLock } from "./lock.ts";

const QUEUE_V4_STAGING_KEY = `${CLIPPER_OFFLINE_QUEUE_KEY}-v4-staging`;
const SYNC_CLIENT_V4_STAGING_KEY = `${CLIPPER_SYNC_CLIENT_STATE_KEY}-v4-staging`;
const QUARANTINE_V4_STAGING_KEY = `${CLIPPER_OFFLINE_QUEUE_QUARANTINE_KEY}-v4-staging`;
const DEFAULT_TARGET_PROTOCOL_VERSION = 4;

export type ClipperStorageMigrationErrorCode =
  | "STALE_WRITER"
  | "CORRUPT_MIGRATION_RECORD"
  | "QUOTA_EXCEEDED"
  | "RECONCILIATION_FAILED"
  | "STRICT_VERIFY_FAILED"
  | "MIGRATION_STEP_FAILED";

export class ClipperStorageMigrationError extends Error {
  readonly code: ClipperStorageMigrationErrorCode;

  constructor(code: ClipperStorageMigrationErrorCode, message: string, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = "ClipperStorageMigrationError";
    this.code = code;
  }
}

export type ClipperStorageMigrationStageHookEvent =
  | "after_prepare"
  | "after_copy"
  | "after_reconcile"
  | "after_commit_record"
  | "after_pointer_switch"
  | "after_verify"
  | "after_cleanup";

export interface ClipperSyncClientState {
  readonly clientId: string;
  readonly nextSeq: number;
}

export interface ClipperMigratedQueueItem {
  readonly id: string;
  readonly kind: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly label: string;
  readonly createdAt: string;
  readonly attempts: number;
  readonly status: ClipperOfflineQueueItemStatus;
  readonly nextRetryAt: string | null;
  readonly lastError: ClipperOfflineQueueItemError | null;
  readonly targetScope?: string | undefined;
  readonly storageVersion: number;
  readonly protocolVersion: number;
}

export interface ClipperMigrationQuarantineEntry {
  readonly index: number;
  readonly rawItem: unknown;
  readonly reason: string;
  readonly detectedAt: string;
  readonly recoverable: true;
}

export interface ClipperMigrationRecoveryManifest {
  readonly schemaVersion: 1;
  readonly exportedAt: string;
  readonly source: "clipper";
  readonly entries: readonly ClipperMigrationQuarantineEntry[];
}

export interface RunClipperStorageMigrationInput {
  readonly area?: WebExtStorageArea | null | undefined;
  readonly fromStorageVersion?: number | undefined;
  readonly toStorageVersion?: number | undefined;
  readonly toProtocolVersion?: number | undefined;
  readonly expectedRevision?: number | undefined;
  readonly onStage?: ((stage: ClipperStorageMigrationStageHookEvent) => Promise<void> | void) | undefined;
  readonly nowIso?: (() => string) | undefined;
}

export interface ClipperStorageMigrationResult {
  readonly status: "noop" | "migrated" | "resumed_completed" | "already_completed";
  readonly record: StorageMigrationRecord | null;
  readonly revision: number;
  readonly migratedCount: number;
  readonly quarantinedCount: number;
  readonly blockedByQuarantine: boolean;
  readonly syncClient: ClipperSyncClientState | null;
  readonly recoveryManifest: ClipperMigrationRecoveryManifest | null;
}

function isQuotaError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const record = err as { readonly name?: unknown; readonly code?: unknown; readonly message?: unknown };
  if (
    record.name === "QuotaExceededError" ||
    record.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    record.code === "ENOSPC" ||
    record.code === 22
  ) {
    return true;
  }
  return (
    typeof record.message === "string" &&
    /QuotaExceededError|ENOSPC|quota|no space left|disk full/i.test(record.message)
  );
}

async function readRaw(area: WebExtStorageArea, key: string): Promise<unknown> {
  const data = await area.get(key);
  return data[key];
}

async function setChecked(area: WebExtStorageArea, values: Record<string, unknown>): Promise<void> {
  try {
    await area.set(values);
    for (const [key, value] of Object.entries(values)) {
      mirrorKeyToLocalStorage(area, key, value);
    }
  } catch (err) {
    if (isQuotaError(err)) {
      throw new ClipperStorageMigrationError(
        "QUOTA_EXCEEDED",
        err instanceof Error ? err.message : "Clipper storage quota exceeded",
        err,
      );
    }
    throw err;
  }
}

async function removeBestEffort(area: WebExtStorageArea, keys: readonly string[]): Promise<void> {
  for (const key of keys) {
    try {
      if (area.remove) {
        await area.remove(key);
      } else {
        await area.set({ [key]: null });
      }
      removeMirrorKeyFromLocalStorage(area, key);
    } catch (err) {
      ignoreExpectedError(err, "cleanup_best_effort");
    }
  }
}

async function readRevision(area: WebExtStorageArea): Promise<number> {
  const raw = await readRaw(area, CLIPPER_OFFLINE_QUEUE_REVISION_KEY);
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 ? raw : 0;
}

async function bumpRevision(area: WebExtStorageArea): Promise<number> {
  const next = Math.max((await readRevision(area)) + 1, Date.now());
  await setChecked(area, { [CLIPPER_OFFLINE_QUEUE_REVISION_KEY]: next });
  return next;
}

export async function assertClipperQueueRevisionCurrent(
  expectedRevision: number,
  area: WebExtStorageArea | null = getLocalOnlyArea(),
): Promise<void> {
  if (!area) return;
  const current = await readRevision(area);
  if (current !== expectedRevision) {
    throw new ClipperStorageMigrationError(
      "STALE_WRITER",
      `Clipper offline-queue-revision ${expectedRevision} is stale (current ${current})`,
    );
  }
}

function parseSyncClient(raw: unknown): ClipperSyncClientState | null {
  if (raw === undefined || raw === null) return null;
  if (!isPlainRecordPure(raw)) return null;
  if (!isNonEmptyStringPure(raw.clientId) || raw.clientId.trim().length === 0) return null;
  if (!Number.isSafeInteger(raw.nextSeq) || Number(raw.nextSeq) < 1) return null;
  return { clientId: raw.clientId.trim(), nextSeq: Number(raw.nextSeq) };
}

function validatePayloadShape(kind: string, payload: Readonly<Record<string, unknown>>): string | null {
  if (payload.legacyOp !== undefined) {
    return "contains incompatible legacyOp payload";
  }
  switch (kind) {
    case "ingest-url":
      return isNonEmptyStringPure(payload.url) ? null : "ingest-url missing url";
    case "append-daily":
      return isNonEmptyStringPure(payload.title) && isNonEmptyStringPure(payload.url)
        ? null
        : "append-daily missing title or url";
    case "clip-page": {
      const extracted = payload.extracted;
      return isPlainRecordPure(extracted) && isNonEmptyStringPure(extracted.url)
        ? null
        : "clip-page missing extracted.url";
    }
    case "save-highlight": {
      const anchor = payload.anchor;
      return isNonEmptyStringPure(payload.url) &&
        isPlainRecordPure(anchor) &&
        isNonEmptyStringPure(anchor.quote)
        ? null
        : "save-highlight missing url or anchor.quote";
    }
    case "dispatch-ade":
      return isNonEmptyStringPure(payload.url) && isNonEmptyStringPure(payload.prompt)
        ? null
        : "dispatch-ade missing url or prompt";
    default:
      return `unsupported queue kind "${kind}"`;
  }
}

function upgradeOrQuarantineItem(params: {
  readonly raw: unknown;
  readonly index: number;
  readonly toStorageVersion: number;
  readonly toProtocolVersion: number;
  readonly detectedAt: string;
}):
  | { readonly ok: true; readonly item: ClipperMigratedQueueItem; readonly clientSeq: number | null }
  | { readonly ok: false; readonly entry: ClipperMigrationQuarantineEntry } {
  const { raw, index, detectedAt } = params;
  if (!isPlainRecordPure(raw)) {
    return {
      ok: false,
      entry: { index, rawItem: raw, reason: "queue item is not an object", detectedAt, recoverable: true },
    };
  }
  if (!isNonEmptyStringPure(raw.id) || typeof raw.kind !== "string" || !VALID_CLIPPER_QUEUE_KINDS.has(raw.kind)) {
    return {
      ok: false,
      entry: {
        index,
        rawItem: raw,
        reason: `invalid id or unsupported queue kind "${String(raw.kind)}"`,
        detectedAt,
        recoverable: true,
      },
    };
  }
  if (!isPlainRecordPure(raw.payload)) {
    return {
      ok: false,
      entry: { index, rawItem: raw, reason: "queue item payload is not an object", detectedAt, recoverable: true },
    };
  }
  const payloadIssue = validatePayloadShape(raw.kind, raw.payload);
  if (payloadIssue !== null) {
    return {
      ok: false,
      entry: { index, rawItem: raw, reason: payloadIssue, detectedAt, recoverable: true },
    };
  }

  let clientSeq: number | null = null;
  const syncMeta = raw.payload.__inkadeSync;
  if (syncMeta !== undefined) {
    if (
      !isPlainRecordPure(syncMeta) ||
      !isNonEmptyStringPure(syncMeta.clientId) ||
      !Number.isSafeInteger(syncMeta.clientSeq) ||
      Number(syncMeta.clientSeq) < 1
    ) {
      return {
        ok: false,
        entry: { index, rawItem: raw, reason: "invalid __inkadeSync metadata", detectedAt, recoverable: true },
      };
    }
    clientSeq = Number(syncMeta.clientSeq);
  }

  const createdAt =
    typeof raw.createdAt === "string" && raw.createdAt.length > 0 ? raw.createdAt : detectedAt;
  const rawStatus = typeof raw.status === "string" ? raw.status : "pending";
  const status: ClipperOfflineQueueItemStatus = VALID_CLIPPER_QUEUE_STATUSES.has(rawStatus)
    ? (rawStatus as ClipperOfflineQueueItemStatus)
    : "pending";
  const lastError =
    normalizeClipperQueueError(raw.lastError, createdAt) ??
    normalizeClipperQueueError(raw.lastErrorDetail, createdAt);
  const nextRetryAt =
    typeof raw.nextRetryAt === "string" && raw.nextRetryAt.length > 0 ? raw.nextRetryAt : null;
  const targetScope =
    typeof raw.targetScope === "string" && raw.targetScope.trim().length > 0
      ? raw.targetScope.trim()
      : undefined;

  return {
    ok: true,
    clientSeq,
    item: {
      id: raw.id,
      kind: raw.kind,
      payload: raw.payload,
      label: typeof raw.label === "string" && raw.label.length > 0 ? raw.label : raw.kind,
      createdAt,
      attempts: isNonNegSafeIntPure(raw.attempts) ? raw.attempts : 0,
      status,
      nextRetryAt,
      lastError,
      ...(targetScope !== undefined ? { targetScope } : {}),
      storageVersion: params.toStorageVersion,
      protocolVersion: params.toProtocolVersion,
    },
  };
}

function verifyStrictV4LiveQueueLenient(
  rawQueue: unknown,
  toStorageVersion: number,
  toProtocolVersion: number,
): number {
  if (!Array.isArray(rawQueue)) {
    throw new ClipperStorageMigrationError(
      "STRICT_VERIFY_FAILED",
      "Migrated offline queue is not an array",
    );
  }
  for (const item of rawQueue) {
    if (
      !isPlainRecordPure(item) ||
      item.storageVersion !== toStorageVersion ||
      item.protocolVersion !== toProtocolVersion ||
      !isNonEmptyStringPure(item.id) ||
      typeof item.kind !== "string" ||
      !VALID_CLIPPER_QUEUE_KINDS.has(item.kind) ||
      !isPlainRecordPure(item.payload) ||
      !(item.nextRetryAt === null || typeof item.nextRetryAt === "string") ||
      !(item.lastError === null || isPlainRecordPure(item.lastError))
    ) {
      throw new ClipperStorageMigrationError(
        "STRICT_VERIFY_FAILED",
        "Migrated queue item failed strict v4 readability check",
      );
    }
  }
  return rawQueue.length;
}

function readQuarantineEntries(raw: unknown): readonly ClipperMigrationQuarantineEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: ClipperMigrationQuarantineEntry[] = [];
  for (const item of raw) {
    if (
      isPlainRecordPure(item) &&
      isNonNegSafeIntPure(item.index) &&
      isNonEmptyStringPure(item.reason) &&
      isNonEmptyStringPure(item.detectedAt)
    ) {
      entries.push({
        index: item.index,
        rawItem: item.rawItem,
        reason: item.reason,
        detectedAt: item.detectedAt,
        recoverable: true,
      });
    }
  }
  return entries;
}

export async function exportClipperMigrationRecoveryManifest(
  area: WebExtStorageArea | null = getLocalOnlyArea(),
  nowIso: () => string = () => new Date().toISOString(),
): Promise<ClipperMigrationRecoveryManifest> {
  const entries = area
    ? readQuarantineEntries(await readRaw(area, CLIPPER_OFFLINE_QUEUE_QUARANTINE_KEY))
    : [];
  return {
    schemaVersion: 1,
    exportedAt: nowIso(),
    source: "clipper",
    entries,
  };
}

function withRecordPatch(
  base: StorageMigrationRecord,
  patch: Partial<StorageMigrationRecord>,
): StorageMigrationRecord {
  return { ...base, ...patch };
}

async function commitStagingToLive(area: WebExtStorageArea): Promise<number> {
  const stagedQueue = await readRaw(area, QUEUE_V4_STAGING_KEY);
  const stagedClient = await readRaw(area, SYNC_CLIENT_V4_STAGING_KEY);
  const stagedQuarantine = await readRaw(area, QUARANTINE_V4_STAGING_KEY);
  const writes: Record<string, unknown> = {};
  if (stagedQueue !== undefined) {
    writes[CLIPPER_OFFLINE_QUEUE_KEY] = stagedQueue;
  }
  if (stagedClient !== undefined && stagedClient !== null) {
    writes[CLIPPER_SYNC_CLIENT_STATE_KEY] = stagedClient;
  }
  if (Array.isArray(stagedQuarantine) && stagedQuarantine.length > 0) {
    writes[CLIPPER_OFFLINE_QUEUE_QUARANTINE_KEY] = stagedQuarantine;
  }
  if (Object.keys(writes).length > 0) {
    await setChecked(area, writes);
  }
  return bumpRevision(area);
}

interface ClipperMigrationContext {
  readonly area: WebExtStorageArea;
  readonly input: RunClipperStorageMigrationInput;
  readonly nowIso: () => string;
  readonly fromStorageVersion: number;
  readonly toStorageVersion: number;
  readonly toProtocolVersion: number;
  readonly tempKeys: readonly string[];
}

interface ClipperStagedQueue {
  readonly sourceQueueLength: number;
  readonly upgradedItems: ClipperMigratedQueueItem[];
  readonly quarantinedEntries: ClipperMigrationQuarantineEntry[];
  readonly sourceClient: ClipperSyncClientState | null;
  readonly maxQueuedClientSeq: number;
  readonly checksums: Record<string, string>;
}

async function resolveCompletedClipperResult(
  ctx: ClipperMigrationContext,
  existingRecord: StorageMigrationRecord,
): Promise<ClipperStorageMigrationResult> {
  const { area, nowIso, toProtocolVersion } = ctx;
  const liveCount = verifyStrictV4LiveQueueLenient(
    await readRaw(area, CLIPPER_OFFLINE_QUEUE_KEY),
    existingRecord.toStorageVersion,
    toProtocolVersion,
  );
  const liveQuarantine = readQuarantineEntries(await readRaw(area, CLIPPER_OFFLINE_QUEUE_QUARANTINE_KEY));
  return {
    status: "already_completed",
    record: existingRecord,
    revision: await readRevision(area),
    migratedCount: liveCount,
    quarantinedCount: liveQuarantine.length,
    blockedByQuarantine: liveQuarantine.length > 0,
    syncClient: parseSyncClient(await readRaw(area, CLIPPER_SYNC_CLIENT_STATE_KEY)),
    recoveryManifest: liveQuarantine.length > 0 ? await exportClipperMigrationRecoveryManifest(area, nowIso) : null,
  };
}

async function resumeClipperStorageMigration(
  ctx: ClipperMigrationContext,
  existingRecord: StorageMigrationRecord,
): Promise<ClipperStorageMigrationResult> {
  const { area, input, nowIso, toProtocolVersion, tempKeys } = ctx;
  let current = existingRecord;
  const revision = await commitStagingToLive(area);
  const liveCount = verifyStrictV4LiveQueueLenient(
    await readRaw(area, CLIPPER_OFFLINE_QUEUE_KEY),
    current.toStorageVersion,
    toProtocolVersion,
  );
  const liveClient = parseSyncClient(await readRaw(area, CLIPPER_SYNC_CLIENT_STATE_KEY));
  const liveQuarantine = readQuarantineEntries(await readRaw(area, CLIPPER_OFFLINE_QUEUE_QUARANTINE_KEY));
  if (current.phase === "committed") {
    current = withRecordPatch(current, { phase: "verified", updatedAt: nowIso(), completedAt: null, lastError: null });
    await setChecked(area, { [CLIPPER_STORAGE_MIGRATION_KEY]: serializeStorageMigrationRecord(current) });
    await input.onStage?.("after_verify");
  }
  await removeBestEffort(area, tempKeys);
  await input.onStage?.("after_cleanup");
  const completedAt = nowIso();
  current = withRecordPatch(current, { phase: "completed", updatedAt: completedAt, completedAt, lastError: null });
  await setChecked(area, { [CLIPPER_STORAGE_MIGRATION_KEY]: serializeStorageMigrationRecord(current) });
  return {
    status: "resumed_completed",
    record: current,
    revision,
    migratedCount: liveCount,
    quarantinedCount: liveQuarantine.length,
    blockedByQuarantine: liveQuarantine.length > 0,
    syncClient: liveClient,
    recoveryManifest: liveQuarantine.length > 0 ? await exportClipperMigrationRecoveryManifest(area, nowIso) : null,
  };
}

async function resolveNoopClipperResult(
  ctx: ClipperMigrationContext,
  hasExistingRecord: boolean,
): Promise<ClipperStorageMigrationResult> {
  const { area, nowIso, tempKeys } = ctx;
  if (hasExistingRecord) {
    await removeBestEffort(area, [...tempKeys, CLIPPER_STORAGE_MIGRATION_KEY]);
  }
  const liveQuarantine = readQuarantineEntries(await readRaw(area, CLIPPER_OFFLINE_QUEUE_QUARANTINE_KEY));
  const liveQueue = await readRaw(area, CLIPPER_OFFLINE_QUEUE_KEY);
  return {
    status: "noop",
    record: null,
    revision: await readRevision(area),
    migratedCount: Array.isArray(liveQueue) ? liveQueue.length : 0,
    quarantinedCount: liveQuarantine.length,
    blockedByQuarantine: liveQuarantine.length > 0,
    syncClient: parseSyncClient(await readRaw(area, CLIPPER_SYNC_CLIENT_STATE_KEY)),
    recoveryManifest: liveQuarantine.length > 0 ? await exportClipperMigrationRecoveryManifest(area, nowIso) : null,
  };
}

async function copyClipperQueueToStaging(ctx: ClipperMigrationContext): Promise<ClipperStagedQueue> {
  const { area, nowIso, toStorageVersion, toProtocolVersion } = ctx;
  const rawQueueValue = await readRaw(area, CLIPPER_OFFLINE_QUEUE_KEY);
  const sourceQueue = Array.isArray(rawQueueValue) ? rawQueueValue : [];
  const rawClientValue = await readRaw(area, CLIPPER_SYNC_CLIENT_STATE_KEY);
  const sourceClient = parseSyncClient(rawClientValue);
  if (rawClientValue !== undefined && rawClientValue !== null && sourceClient === null) {
    throw new ClipperStorageMigrationError("RECONCILIATION_FAILED", "Existing clipper sync-client state is corrupt");
  }

  const backups: Record<string, unknown> = { [CLIPPER_OFFLINE_QUEUE_V3_BACKUP_KEY]: sourceQueue };
  if (sourceClient !== null) backups[CLIPPER_SYNC_CLIENT_V3_BACKUP_KEY] = sourceClient;
  await setChecked(area, backups);

  const upgradedItems: ClipperMigratedQueueItem[] = [];
  const quarantinedEntries: ClipperMigrationQuarantineEntry[] = [];
  let maxQueuedClientSeq = 0;
  const detectedAt = nowIso();
  for (let i = 0; i < sourceQueue.length; i += 1) {
    const res = upgradeOrQuarantineItem({ raw: sourceQueue[i], index: i, toStorageVersion, toProtocolVersion, detectedAt });
    if (res.ok) {
      upgradedItems.push(res.item);
      if (res.clientSeq !== null) maxQueuedClientSeq = Math.max(maxQueuedClientSeq, res.clientSeq);
    } else {
      quarantinedEntries.push(res.entry);
    }
  }

  const stagingWrites: Record<string, unknown> = { [QUEUE_V4_STAGING_KEY]: upgradedItems };
  if (sourceClient !== null) stagingWrites[SYNC_CLIENT_V4_STAGING_KEY] = sourceClient;
  if (quarantinedEntries.length > 0) stagingWrites[QUARANTINE_V4_STAGING_KEY] = quarantinedEntries;
  await setChecked(area, stagingWrites);

  const checksums: Record<string, string> = {
    queue: sha256Hex(JSON.stringify(upgradedItems)),
    quarantine: sha256Hex(JSON.stringify(quarantinedEntries)),
  };
  if (sourceClient !== null) checksums["syncClient"] = sha256Hex(JSON.stringify(sourceClient));
  return { sourceQueueLength: sourceQueue.length, upgradedItems, quarantinedEntries, sourceClient, maxQueuedClientSeq, checksums };
}

async function reconcileClipperStagedQueue(area: WebExtStorageArea, staged: ClipperStagedQueue): Promise<void> {
  if (staged.upgradedItems.length + staged.quarantinedEntries.length !== staged.sourceQueueLength) {
    throw new ClipperStorageMigrationError("RECONCILIATION_FAILED", "Queue item count mismatch after upgrade/quarantine split");
  }
  const stagedQueueReadBack = await readRaw(area, QUEUE_V4_STAGING_KEY);
  if (sha256Hex(JSON.stringify(Array.isArray(stagedQueueReadBack) ? stagedQueueReadBack : [])) !== staged.checksums["queue"]) {
    throw new ClipperStorageMigrationError("RECONCILIATION_FAILED", "Staged offline queue SHA-256 mismatch");
  }
  if (staged.sourceClient !== null) {
    const stagedClientReadBack = parseSyncClient(await readRaw(area, SYNC_CLIENT_V4_STAGING_KEY));
    if (
      stagedClientReadBack === null ||
      stagedClientReadBack.clientId !== staged.sourceClient.clientId ||
      stagedClientReadBack.nextSeq < staged.sourceClient.nextSeq ||
      stagedClientReadBack.nextSeq <= staged.maxQueuedClientSeq
    ) {
      throw new ClipperStorageMigrationError("RECONCILIATION_FAILED", "sync-client clientId or monotonic nextSeq failed reconciliation");
    }
  }
}

async function abortClipperMigration(
  ctx: ClipperMigrationContext,
  record: StorageMigrationRecord,
  err: unknown,
): Promise<never> {
  await removeBestEffort(ctx.area, ctx.tempKeys);
  const message = err instanceof Error ? err.message : String(err);
  const aborted = withRecordPatch(record, { phase: "aborted", updatedAt: ctx.nowIso(), committedAt: null, completedAt: null, lastError: message });
  await setChecked(ctx.area, { [CLIPPER_STORAGE_MIGRATION_KEY]: serializeStorageMigrationRecord(aborted) });
  if (err instanceof ClipperStorageMigrationError) throw err;
  if (isQuotaError(err)) throw new ClipperStorageMigrationError("QUOTA_EXCEEDED", message, err);
  throw new ClipperStorageMigrationError("MIGRATION_STEP_FAILED", message, err);
}

async function executeClipperStorageMigrationLocked(
  ctx: ClipperMigrationContext,
): Promise<ClipperStorageMigrationResult> {
  const { area, input, nowIso, fromStorageVersion, toStorageVersion, toProtocolVersion, tempKeys } = ctx;
  const existingRaw = await readRaw(area, CLIPPER_STORAGE_MIGRATION_KEY);
  const existingParsed = parseStorageMigrationRecord(typeof existingRaw === "string" ? existingRaw : null);
  if (existingParsed && !existingParsed.ok) {
    throw new ClipperStorageMigrationError("CORRUPT_MIGRATION_RECORD", `Corrupt clipper migration record: ${existingParsed.detail}`);
  }
  if (existingParsed?.ok && isStorageMigrationTerminalComplete(existingParsed.value)) {
    return resolveCompletedClipperResult(ctx, existingParsed.value);
  }
  if (existingParsed?.ok && shouldResumeStorageMigrationForward(existingParsed.value)) {
    return resumeClipperStorageMigration(ctx, existingParsed.value);
  }
  if (toStorageVersion <= fromStorageVersion) {
    return resolveNoopClipperResult(ctx, Boolean(existingParsed?.ok));
  }
  if (input.expectedRevision !== undefined) {
    await assertClipperQueueRevisionCurrent(input.expectedRevision, area);
  }

  // Stage 1: Single-writer isolation (bump offline-queue-revision inside mutex).
  await bumpRevision(area);
  const startedAt = nowIso();
  let record: StorageMigrationRecord = {
    schemaVersion: STORAGE_MIGRATION_RECORD_SCHEMA_VERSION,
    surface: "clipper",
    fromStorageVersion,
    toStorageVersion,
    fromNamespace: `clipper:v${fromStorageVersion}`,
    toNamespace: `clipper:v${toStorageVersion}`,
    phase: "preparing",
    startedAt,
    updatedAt: startedAt,
    committedAt: null,
    completedAt: null,
    checksums: {},
    counts: { outbox: 0, deadLetters: 0, pendingBlobs: 0, aliases: 0, drafts: 0 },
    clientIdHash: null,
    lastError: null,
  };
  await setChecked(area, { [CLIPPER_STORAGE_MIGRATION_KEY]: serializeStorageMigrationRecord(record) });
  await input.onStage?.("after_prepare");

  let staged: ClipperStagedQueue;
  try {
    // Stage 2: Snapshot v3 backups and write v4 staging while keeping live v3 untouched.
    record = withRecordPatch(record, { phase: "copying", updatedAt: nowIso() });
    await setChecked(area, { [CLIPPER_STORAGE_MIGRATION_KEY]: serializeStorageMigrationRecord(record) });
    staged = await copyClipperQueueToStaging(ctx);
    await input.onStage?.("after_copy");

    // Stage 3: Reconcile counts, SHA-256, and monotonic sync-client.nextSeq.
    record = withRecordPatch(record, { phase: "reconciling", updatedAt: nowIso() });
    await setChecked(area, { [CLIPPER_STORAGE_MIGRATION_KEY]: serializeStorageMigrationRecord(record) });
    await reconcileClipperStagedQueue(area, staged);
    await input.onStage?.("after_reconcile");
  } catch (err) {
    return abortClipperMigration(ctx, record, err);
  }

  // Stage 4: Persist committed record BEFORE atomic switch + revision bump.
  const committedAt = nowIso();
  record = withRecordPatch(record, {
    phase: "committed",
    updatedAt: committedAt,
    committedAt,
    completedAt: null,
    checksums: staged.checksums,
    counts: { outbox: staged.upgradedItems.length, deadLetters: staged.quarantinedEntries.length, pendingBlobs: 0, aliases: 0, drafts: 0 },
    clientIdHash: staged.sourceClient ? sha256Hex(staged.sourceClient.clientId) : null,
    lastError: null,
  });
  await setChecked(area, { [CLIPPER_STORAGE_MIGRATION_KEY]: serializeStorageMigrationRecord(record) });
  await input.onStage?.("after_commit_record");

  const finalRevision = await commitStagingToLive(area);
  await input.onStage?.("after_pointer_switch");

  // Stage 5: Strict v4 readability verification.
  verifyStrictV4LiveQueueLenient(await readRaw(area, CLIPPER_OFFLINE_QUEUE_KEY), toStorageVersion, toProtocolVersion);
  const verifiedClient = parseSyncClient(await readRaw(area, CLIPPER_SYNC_CLIENT_STATE_KEY));
  if (
    staged.sourceClient !== null &&
    (verifiedClient === null || verifiedClient.clientId !== staged.sourceClient.clientId || verifiedClient.nextSeq !== staged.sourceClient.nextSeq)
  ) {
    throw new ClipperStorageMigrationError("STRICT_VERIFY_FAILED", "sync-client failed strict v4 post-switch verification");
  }
  record = withRecordPatch(record, { phase: "verified", updatedAt: nowIso(), completedAt: null, lastError: null });
  await setChecked(area, { [CLIPPER_STORAGE_MIGRATION_KEY]: serializeStorageMigrationRecord(record) });
  await input.onStage?.("after_verify");

  // Stage 6: Clean up v3 backups & staging only after Stage 5 succeeded.
  await removeBestEffort(area, tempKeys);
  await input.onStage?.("after_cleanup");

  const completedAt = nowIso();
  record = withRecordPatch(record, { phase: "completed", updatedAt: completedAt, completedAt, lastError: null });
  await setChecked(area, { [CLIPPER_STORAGE_MIGRATION_KEY]: serializeStorageMigrationRecord(record) });

  const recoveryManifest =
    staged.quarantinedEntries.length > 0
      ? { schemaVersion: 1 as const, exportedAt: completedAt, source: "clipper" as const, entries: staged.quarantinedEntries }
      : null;
  return {
    status: "migrated",
    record,
    revision: finalRevision,
    migratedCount: staged.upgradedItems.length,
    quarantinedCount: staged.quarantinedEntries.length,
    blockedByQuarantine: staged.quarantinedEntries.length > 0,
    syncClient: verifiedClient,
    recoveryManifest,
  };
}

/**
 * Six-stage, 100% zero-Zod Clipper storage migrator (`v3 -> v4`).
 * Preserves `sync-client` (`clientId` + monotonic `nextSeq`) verbatim and quarantines
 * unmigratable ops fail-closed into an exportable recovery manifest.
 */
export async function runClipperStorageMigration(
  input: RunClipperStorageMigrationInput = {},
): Promise<ClipperStorageMigrationResult> {
  const area = input.area ?? getLocalOnlyArea();
  if (!area) {
    throw new ClipperStorageMigrationError("MIGRATION_STEP_FAILED", "Clipper storage area is unavailable");
  }
  const ctx: ClipperMigrationContext = {
    area,
    input,
    nowIso: input.nowIso ?? (() => new Date().toISOString()),
    fromStorageVersion: input.fromStorageVersion ?? LEGACY_LOCAL_SYNC_STORAGE_VERSION,
    toStorageVersion: input.toStorageVersion ?? LOCAL_SYNC_STORAGE_VERSION,
    toProtocolVersion: input.toProtocolVersion ?? DEFAULT_TARGET_PROTOCOL_VERSION,
    tempKeys: [
      QUEUE_V4_STAGING_KEY,
      SYNC_CLIENT_V4_STAGING_KEY,
      QUARANTINE_V4_STAGING_KEY,
      CLIPPER_OFFLINE_QUEUE_V3_BACKUP_KEY,
      CLIPPER_SYNC_CLIENT_V3_BACKUP_KEY,
    ] as const,
  };
  return withOfflineQueueLock(() => executeClipperStorageMigrationLocked(ctx));
}

export async function inspectClipperMigrationQuarantine(
  area: WebExtStorageArea | null = getLocalOnlyArea(),
): Promise<{
  readonly blockedByQuarantine: boolean;
  readonly quarantinedCount: number;
  readonly entries: readonly ClipperMigrationQuarantineEntry[];
}> {
  if (!area) {
    return { blockedByQuarantine: false, quarantinedCount: 0, entries: [] };
  }
  const entries = readQuarantineEntries(await readRaw(area, CLIPPER_OFFLINE_QUEUE_QUARANTINE_KEY));
  return {
    blockedByQuarantine: entries.length > 0,
    quarantinedCount: entries.length,
    entries,
  };
}

export async function ensureClipperStorageMigrated(
  input: RunClipperStorageMigrationInput = {},
): Promise<ClipperStorageMigrationResult | null> {
  const area = input.area ?? getLocalOnlyArea();
  if (!area) return null;
  const fromStorageVersion = input.fromStorageVersion ?? LEGACY_LOCAL_SYNC_STORAGE_VERSION;
  const toStorageVersion = input.toStorageVersion ?? LOCAL_SYNC_STORAGE_VERSION;
  const toProtocolVersion = input.toProtocolVersion ?? DEFAULT_TARGET_PROTOCOL_VERSION;
  const existingRaw = await readRaw(area, CLIPPER_STORAGE_MIGRATION_KEY);
  if (existingRaw === undefined) {
    if (toStorageVersion <= fromStorageVersion) {
      return null;
    }
    const [rawQueue, rawClient, rawQuarantine] = await Promise.all([
      readRaw(area, CLIPPER_OFFLINE_QUEUE_KEY),
      readRaw(area, CLIPPER_SYNC_CLIENT_STATE_KEY),
      readRaw(area, CLIPPER_OFFLINE_QUEUE_QUARANTINE_KEY),
    ]);
    if (rawQueue === undefined && rawClient === undefined && rawQuarantine === undefined) {
      return null;
    }
    if (
      rawQuarantine === undefined &&
      Array.isArray(rawQueue) &&
      rawQueue.every(
        (item) =>
          isPlainRecordPure(item) &&
          item.storageVersion === toStorageVersion &&
          item.protocolVersion === toProtocolVersion,
      )
    ) {
      return null;
    }
  }
  return runClipperStorageMigration({ ...input, area });
}
