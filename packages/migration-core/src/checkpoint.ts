import { ENTITY_TYPE_MANIFEST_HASH, LOCAL_SYNC_STORAGE_VERSION, SYNC_MAX_PROTOCOL_VERSION, defineLiteralSet, isPlainRecord } from "@inkade/core/pure";
import type { MigrationMode } from "./preflight.ts";

export const MIGRATION_CHECKPOINT_SCHEMA_VERSION = 1 as const;
export const MIGRATION_PHASES = /*#__PURE__*/ defineLiteralSet([
  "preflight", "topology", "uploading_blobs", "uploading_attachments", "pushing_entities", "reconciling", "complete",
]);
export type MigrationPhase = (typeof MIGRATION_PHASES.values)[number];

export interface MigrationPhaseHistoryEntry {
  readonly phase: MigrationPhase; readonly updatedAt: string; readonly detail?: string | undefined;
}
export interface MigrationWrittenRange {
  readonly entityType: string; readonly count: number; readonly firstId: string | null;
  readonly lastId: string | null; readonly ids: readonly string[];
}
export interface MigrationCheckpoint {
  readonly schemaVersion: number; readonly runId: string; readonly clientId: string; readonly mode: MigrationMode;
  readonly storageVersion: number; readonly protocolVersion: number; readonly entityTypeManifestHash: string;
  readonly targetWorkspaceId: string | null; readonly phase: MigrationPhase; readonly blankTargetVerified: boolean;
  readonly nextClientSeq: number; readonly committedBatchCursor: number;
  readonly idMapEntries: readonly (readonly [string, string])[];
  readonly redirectedEntries: readonly (readonly [string, string])[];
  readonly attachmentMapEntries: readonly (readonly [string, string])[];
  readonly completedBlobSha256s: readonly string[]; readonly completedMutationIds: readonly string[];
  readonly completedAttachmentIds: readonly string[]; readonly skippedAttachmentIds: readonly string[];
  readonly writtenRanges: readonly MigrationWrittenRange[];
  readonly phaseHistory: readonly MigrationPhaseHistoryEntry[];
  readonly updatedAt: string;
}
export interface MigrationCheckpointStore {
  load(key: string): Promise<MigrationCheckpoint | null>;
  save(key: string, checkpoint: MigrationCheckpoint): Promise<void>;
  clear?(key: string): Promise<void>;
}
export type CheckpointValidationResult =
  | { readonly ok: true; readonly checkpoint: MigrationCheckpoint }
  | { readonly ok: false; readonly code: "INVALID_CHECKPOINT" | "STORAGE_MIGRATION_REQUIRED" | "PROTOCOL_MISMATCH" | "MANIFEST_MISMATCH"; readonly message: string };

/** In-memory checkpoint store for tests and ephemeral hosts. */
export class InMemoryMigrationCheckpointStore implements MigrationCheckpointStore {
  private readonly rows = new Map<string, MigrationCheckpoint>();
  load(key: string): Promise<MigrationCheckpoint | null> {
    const existing = this.rows.get(key);
    return Promise.resolve(existing ? structuredClone(existing) : null);
  }
  save(key: string, checkpoint: MigrationCheckpoint): Promise<void> {
    this.rows.set(key, structuredClone(checkpoint));
    return Promise.resolve();
  }
  clear(key: string): Promise<void> {
    this.rows.delete(key);
    return Promise.resolve();
  }
}

export function createInitialCheckpoint(input: {
  readonly runId: string; readonly clientId: string; readonly mode: MigrationMode;
  readonly targetWorkspaceId?: string | null | undefined; readonly updatedAt: string;
}): MigrationCheckpoint {
  return {
    schemaVersion: MIGRATION_CHECKPOINT_SCHEMA_VERSION, runId: input.runId, clientId: input.clientId, mode: input.mode,
    storageVersion: LOCAL_SYNC_STORAGE_VERSION, protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
    entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH, targetWorkspaceId: input.targetWorkspaceId ?? null,
    phase: "preflight", blankTargetVerified: false, nextClientSeq: 1, committedBatchCursor: 0,
    idMapEntries: [], redirectedEntries: [], attachmentMapEntries: [],
    completedBlobSha256s: [], completedMutationIds: [], completedAttachmentIds: [], skippedAttachmentIds: [],
    writtenRanges: [], phaseHistory: [{ phase: "preflight", updatedAt: input.updatedAt }], updatedAt: input.updatedAt,
  };
}

function isNonNegInt(value: unknown): value is number { return typeof value === "number" && Number.isInteger(value) && value >= 0; }
function readOptStr(value: unknown): string | null { if (typeof value === "string") return value; return null; }
function readStr(value: unknown): string { if (typeof value === "string") return value; return ""; }
function readStrArr(value: unknown): string[] { return Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : []; }
function readTuples(value: unknown): (readonly [string, string])[] {
  if (!Array.isArray(value)) return [];
  const out: (readonly [string, string])[] = [];
  for (const item of value) {
    if (Array.isArray(item) && typeof item[0] === "string" && typeof item[1] === "string") out.push([item[0], item[1]]);
  }
  return out;
}
function readRanges(value: unknown): MigrationWrittenRange[] {
  if (!Array.isArray(value)) return [];
  const out: MigrationWrittenRange[] = [];
  for (const item of value) {
    if (!isPlainRecord(item) || typeof item["entityType"] !== "string") continue;
    const ids = readStrArr(item["ids"]);
    out.push({ entityType: item["entityType"], count: isNonNegInt(item["count"]) ? item["count"] : ids.length, firstId: readOptStr(item["firstId"]), lastId: readOptStr(item["lastId"]), ids });
  }
  return out;
}
function readHistory(value: unknown): MigrationPhaseHistoryEntry[] {
  if (!Array.isArray(value)) return [];
  const out: MigrationPhaseHistoryEntry[] = [];
  for (const item of value) {
    if (!isPlainRecord(item) || !MIGRATION_PHASES.is(item["phase"]) || typeof item["updatedAt"] !== "string") continue;
    const detail = typeof item["detail"] === "string" ? item["detail"] : undefined;
    out.push({ phase: item["phase"], updatedAt: item["updatedAt"], ...(detail !== undefined ? { detail } : {}) });
  }
  return out;
}

/** Validates checkpoint schema, storage/protocol versions, manifest hash, and cursor monotonicity. */
export function validateMigrationCheckpoint(raw: unknown): CheckpointValidationResult {
  if (!isPlainRecord(raw)) return { ok: false, code: "INVALID_CHECKPOINT", message: "Checkpoint payload must be a plain object." };
  if (raw["schemaVersion"] !== MIGRATION_CHECKPOINT_SCHEMA_VERSION) {
    return { ok: false, code: "INVALID_CHECKPOINT", message: `Unsupported checkpoint schemaVersion: ${JSON.stringify(raw["schemaVersion"])}.` };
  }
  const { runId, clientId, mode, storageVersion, protocolVersion, entityTypeManifestHash, phase, committedBatchCursor, nextClientSeq } = raw;
  if (typeof runId !== "string" || !runId.trim() || typeof clientId !== "string" || !clientId.trim() || (mode !== "blank_remote" && mode !== "merge_existing")) {
    return { ok: false, code: "INVALID_CHECKPOINT", message: "Checkpoint must include non-empty runId, clientId, and valid mode." };
  }
  if (typeof storageVersion !== "number" || storageVersion < LOCAL_SYNC_STORAGE_VERSION) {
    return { ok: false, code: "STORAGE_MIGRATION_REQUIRED", message: `Checkpoint storageVersion ${JSON.stringify(storageVersion)} requires migration to v${LOCAL_SYNC_STORAGE_VERSION}.` };
  }
  if (protocolVersion !== SYNC_MAX_PROTOCOL_VERSION) {
    return { ok: false, code: "PROTOCOL_MISMATCH", message: `Checkpoint protocolVersion ${JSON.stringify(protocolVersion)} !== required v${SYNC_MAX_PROTOCOL_VERSION}.` };
  }
  if (entityTypeManifestHash !== ENTITY_TYPE_MANIFEST_HASH) {
    return { ok: false, code: "MANIFEST_MISMATCH", message: `Checkpoint entityTypeManifestHash mismatch: expected ${ENTITY_TYPE_MANIFEST_HASH}.` };
  }
  if (!MIGRATION_PHASES.is(phase) || !isNonNegInt(committedBatchCursor) || typeof nextClientSeq !== "number" || !Number.isInteger(nextClientSeq) || nextClientSeq < 1) {
    return { ok: false, code: "INVALID_CHECKPOINT", message: "Checkpoint contains invalid phase, committedBatchCursor, or nextClientSeq." };
  }
  return {
    ok: true,
    checkpoint: {
      schemaVersion: MIGRATION_CHECKPOINT_SCHEMA_VERSION, runId, clientId, mode, storageVersion,
      protocolVersion: SYNC_MAX_PROTOCOL_VERSION, entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
      targetWorkspaceId: readOptStr(raw["targetWorkspaceId"]), phase, blankTargetVerified: raw["blankTargetVerified"] === true,
      nextClientSeq, committedBatchCursor, idMapEntries: readTuples(raw["idMapEntries"]),
      redirectedEntries: readTuples(raw["redirectedEntries"]), attachmentMapEntries: readTuples(raw["attachmentMapEntries"]),
      completedBlobSha256s: readStrArr(raw["completedBlobSha256s"]), completedMutationIds: readStrArr(raw["completedMutationIds"]),
      completedAttachmentIds: readStrArr(raw["completedAttachmentIds"]), skippedAttachmentIds: readStrArr(raw["skippedAttachmentIds"]),
      writtenRanges: readRanges(raw["writtenRanges"]), phaseHistory: readHistory(raw["phaseHistory"]), updatedAt: readStr(raw["updatedAt"]),
    },
  };
}

export function isCheckpointResumable(checkpoint: MigrationCheckpoint): boolean { return checkpoint.phase !== "complete"; }
export function advanceCheckpointPhase(cp: MigrationCheckpoint, phase: MigrationPhase, updatedAt: string, detail?: string): MigrationCheckpoint {
  return { ...cp, phase, phaseHistory: [...cp.phaseHistory, { phase, updatedAt, ...(detail !== undefined ? { detail } : {}) }], updatedAt };
}
function mergeTuples(existing: readonly (readonly [string, string])[], updates: ReadonlyMap<string, string>): (readonly [string, string])[] {
  const merged = new Map<string, string>(existing);
  for (const [k, v] of updates.entries()) merged.set(k, v);
  return [...merged.entries()];
}
function mergeRanges(existing: readonly MigrationWrittenRange[], writtenByType: ReadonlyMap<string, readonly string[]>): MigrationWrittenRange[] {
  const map = new Map<string, Set<string>>(existing.map((r) => [r.entityType, new Set(r.ids)]));
  for (const [t, ids] of writtenByType.entries()) {
    const set = map.get(t);
    if (set) for (const id of ids) set.add(id);
    else map.set(t, new Set(ids));
  }
  const out: MigrationWrittenRange[] = [];
  for (const [entityType, ids] of map.entries()) {
    if (ids.size === 0) continue;
    const sorted = [...ids].sort((a, b) => a.localeCompare(b));
    out.push({ entityType, count: sorted.length, firstId: sorted[0] ?? null, lastId: sorted.at(-1) ?? null, ids: sorted });
  }
  return out.sort((a, b) => a.entityType.localeCompare(b.entityType));
}
export function recordCommittedBatch(cp: MigrationCheckpoint, input: {
  readonly nextClientSeq: number; readonly committedBatchCursor: number; readonly completedMutationIds: readonly string[];
  readonly writtenEntityIdsByType?: ReadonlyMap<string, readonly string[]> | undefined;
  readonly idMapUpdates?: ReadonlyMap<string, string> | undefined;
  readonly redirectedUpdates?: ReadonlyMap<string, string> | undefined;
  readonly updatedAt: string;
}): MigrationCheckpoint {
  const completed = new Set<string>(cp.completedMutationIds);
  for (const id of input.completedMutationIds) completed.add(id);
  return {
    ...cp, nextClientSeq: Math.max(cp.nextClientSeq, input.nextClientSeq),
    committedBatchCursor: Math.max(cp.committedBatchCursor, input.committedBatchCursor),
    completedMutationIds: [...completed],
    writtenRanges: input.writtenEntityIdsByType ? mergeRanges(cp.writtenRanges, input.writtenEntityIdsByType) : cp.writtenRanges,
    idMapEntries: input.idMapUpdates ? mergeTuples(cp.idMapEntries, input.idMapUpdates) : cp.idMapEntries,
    redirectedEntries: input.redirectedUpdates ? mergeTuples(cp.redirectedEntries, input.redirectedUpdates) : cp.redirectedEntries,
    updatedAt: input.updatedAt,
  };
}
export function recordUploadedAttachment(cp: MigrationCheckpoint, input: {
  readonly localId: string; readonly remoteId: string; readonly skipped: boolean; readonly updatedAt: string;
}): MigrationCheckpoint {
  const attMap = new Map<string, string>(cp.attachmentMapEntries); attMap.set(input.localId, input.remoteId);
  const idMap = new Map<string, string>(cp.idMapEntries); idMap.set(input.localId, input.remoteId);
  const completed = new Set<string>(cp.completedAttachmentIds); completed.add(input.localId);
  const skipped = new Set<string>(cp.skippedAttachmentIds); if (input.skipped) skipped.add(input.localId);
  return { ...cp, attachmentMapEntries: [...attMap.entries()], idMapEntries: [...idMap.entries()], completedAttachmentIds: [...completed], skippedAttachmentIds: [...skipped], updatedAt: input.updatedAt };
}
export function recordUploadedBlob(cp: MigrationCheckpoint, sha256: string, updatedAt: string): MigrationCheckpoint {
  const blobs = new Set<string>(cp.completedBlobSha256s); blobs.add(sha256);
  return { ...cp, completedBlobSha256s: [...blobs], updatedAt };
}
export function checkpointToIdMap(cp: MigrationCheckpoint): Map<string, string> { return new Map(cp.idMapEntries); }
export function checkpointToAttachmentMap(cp: MigrationCheckpoint): Map<string, string> { return new Map(cp.attachmentMapEntries); }
