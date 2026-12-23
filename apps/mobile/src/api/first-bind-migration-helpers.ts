import {
  ACTOR_TYPES,
  CORE_ENTITY_TYPES,
  DOCUMENT_VISIBILITIES,
  isPlainRecord,
  PROJECT_STATUSES,
  WORKFLOW_SCOPE_TYPES,
  WORKFLOW_STATE_CATEGORIES,
  type ProjectStatus,
  type WorkflowStateRecord,
} from "@inkade/core";
import {
  resolveSyncPushConflictRemap,
  SYNC_LOCAL_INBOX_SPACE_ID,
} from "@inkade/core/pure";
import type { StoredSyncEntity } from "@inkade/sync-engine";
import {
  isSameMigrationBindingTuple,
  type FirstBindMigrationStore,
  type MigrationBlobMapRow,
  type MigrationEntityMapRow,
  type MigrationRunRow,
} from "../storage/first-bind-migration-store.ts";
import { readKvString, writeKvStringStrict } from "../storage/kv.ts";
import type { LocalVaultId } from "../storage/local-vault-id.ts";
import {
  readFirstBindMigrationCheckpoint,
  writeFirstBindMigrationCheckpoint,
  type FirstBindMigrationBindingTuple,
  type FirstBindMigrationCheckpoint,
  type FirstBindMigrationPhase,
} from "../storage/local-vault-registry.ts";

/** Server workspaces may carry up to the 4 built-in default spaces (`spc_daily`/`spc_inbox`/`spc_research`/`spc_projects`). */
const DEFAULT_SERVER_SPACE_ALLOWANCE = 4;

export type MigrationWorkflowState = Pick<WorkflowStateRecord, "id" | "name" | "category"> & {
  readonly scopeType?: string | undefined;
  readonly scopeId?: string | null | undefined;
};

const CANONICAL_INBOX_SPACE_ID = "spc_inbox";

export function resolveTargetInboxSpaceId(
  spaces: readonly { readonly id: string; readonly slug?: string | null | undefined }[],
): string | null {
  const exact = spaces.find((s) => s.id === CANONICAL_INBOX_SPACE_ID);
  if (exact) return exact.id;
  const bySlug = spaces.find((s) => s.slug === "inbox");
  return bySlug ? bySlug.id : null;
}

function valueContainsLocalInbox(value: unknown, depth: number): boolean {
  if (depth > 8) return false;
  if (value === SYNC_LOCAL_INBOX_SPACE_ID) return true;
  if (Array.isArray(value)) return value.some((item) => valueContainsLocalInbox(item, depth + 1));
  if (!isPlainRecord(value)) return false;
  return Object.values(value).some((entry) => valueContainsLocalInbox(entry, depth + 1));
}

export function entitiesReferenceLocalInboxSpace(entities: readonly StoredSyncEntity[]): boolean {
  return entities.some(
    (entity) =>
      (entity.entityType === CORE_ENTITY_TYPES.byKey.Space &&
        entity.entityId === SYNC_LOCAL_INBOX_SPACE_ID) ||
      entity.spaceId === SYNC_LOCAL_INBOX_SPACE_ID ||
      valueContainsLocalInbox(entity.data, 0),
  );
}

export function resolveRemappedLocalInboxSpaceId(targetInboxSpaceId: string | null): string | null {
  if (!targetInboxSpaceId) return null;
  const resolved = resolveSyncPushConflictRemap({
    entityType: CORE_ENTITY_TYPES.byKey.Space,
    localEntityId: SYNC_LOCAL_INBOX_SPACE_ID,
    targetInboxSpaceId,
    localInboxSpaceId: SYNC_LOCAL_INBOX_SPACE_ID,
  });
  return resolved.remapped ? resolved.resolvedEntityId : null;
}

export function buildEffectiveEntityIdMap(
  baseMap: ReadonlyMap<string, string>,
  localEntities: readonly StoredSyncEntity[],
  targetInboxSpaceId: string | null,
): ReadonlyMap<string, string> {
  const inboxKey = mapEntityKey(CORE_ENTITY_TYPES.byKey.Space, SYNC_LOCAL_INBOX_SPACE_ID);
  const remapped = resolveRemappedLocalInboxSpaceId(targetInboxSpaceId);
  if (!remapped || baseMap.has(inboxKey) || !entitiesReferenceLocalInboxSpace(localEntities)) {
    return baseMap;
  }
  const next = new Map(baseMap);
  next.set(inboxKey, remapped);
  return next;
}

export interface MigrationEntityCounts {
  readonly spaces: number;
  readonly documents: number;
  readonly outlineNodes: number;
  readonly projects: number;
  readonly tasks: number;
  readonly links: number;
  readonly customObjects: number;
  readonly blobs: number;
}

export function formatMigrationEntityIdempotencyKey(
  runId: string,
  entityType: string,
  localId: string,
): string {
  return `mig:${runId}:${entityType}:${localId}`;
}

export function formatMigrationBlobIdempotencyKey(runId: string, sha256: string): string {
  return `mig:${runId}:blob:${sha256}`;
}

export function isSucceededBlobMapRow(row: MigrationBlobMapRow): boolean {
  return (row.status === "uploaded" || row.status === "bound") && Boolean(row.remoteBlobId);
}

export function isSucceededEntityMapRow(row: MigrationEntityMapRow): boolean {
  return row.status === "committed" && Boolean(row.remoteId);
}

export function countAttemptedMapRows(
  blobMaps: readonly MigrationBlobMapRow[],
  entityMaps: readonly MigrationEntityMapRow[],
): { readonly blobCount: number; readonly entityCount: number } {
  let blobCount = 0;
  for (const row of blobMaps) {
    if (row.status === "in_flight" || row.status === "uploaded" || row.status === "bound") {
      blobCount += 1;
    }
  }
  let entityCount = 0;
  for (const row of entityMaps) {
    if (row.status === "in_flight" || row.status === "committed") {
      entityCount += 1;
    }
  }
  return { blobCount, entityCount };
}

export async function runWithConcurrencyLimit<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  const safeLimit = Math.max(1, Math.min(limit, items.length));
  let nextIndex = 0;
  let failed = false;
  const runLane = async (): Promise<void> => {
    for (;;) {
      if (failed) return;
      const current = nextIndex;
      if (current >= items.length) return;
      nextIndex += 1;
      const item = items[current];
      if (item === undefined) continue;
      try {
        results[current] = await worker(item);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  };
  const lanes: Promise<void>[] = [];
  for (let i = 0; i < safeLimit; i += 1) {
    lanes.push(runLane());
  }
  await Promise.all(lanes);
  return results;
}

export type ActiveStage =
  | "preflight"
  | "local_backup"
  | "upload_blobs"
  | "commit_entities"
  | "verify_readback"
  | "atomic_switch";

const ACTIVE_STAGE_SET: ReadonlySet<string> = new Set<ActiveStage>([
  "preflight",
  "local_backup",
  "upload_blobs",
  "commit_entities",
  "verify_readback",
  "atomic_switch",
]);

export function normalizeActiveStage(value: string | null | undefined): ActiveStage | undefined {
  if (!value || !ACTIVE_STAGE_SET.has(value)) return undefined;
  return value as ActiveStage;
}

const TOPOLOGICAL_ORDER_RANK: Readonly<Record<string, number>> = {
  [CORE_ENTITY_TYPES.byKey.Space]: 0,
  [CORE_ENTITY_TYPES.byKey.Document]: 1,
  [CORE_ENTITY_TYPES.byKey.OutlineNode]: 2,
  [CORE_ENTITY_TYPES.byKey.Project]: 3,
  [CORE_ENTITY_TYPES.byKey.ProjectMilestone]: 3,
  [CORE_ENTITY_TYPES.byKey.Task]: 4,
  [CORE_ENTITY_TYPES.byKey.EntityLink]: 6,
};

const PARENT_FIELDS_BY_ENTITY_TYPE: Readonly<Record<string, readonly string[]>> = {
  [CORE_ENTITY_TYPES.byKey.Space]: ["parentId"],
  [CORE_ENTITY_TYPES.byKey.OutlineNode]: ["parentNodeId", "mirrorOfNodeId"],
  [CORE_ENTITY_TYPES.byKey.Task]: ["parentTaskId"],
};

function getEntityTopoRank(entityType: string): number {
  const rank = TOPOLOGICAL_ORDER_RANK[entityType];
  if (rank !== undefined) return rank;
  return entityType.startsWith("custom:") ? 5 : 7;
}

function readDependencyIds(entity: StoredSyncEntity, depFields: readonly string[]): string[] {
  if (!isPlainRecord(entity.data)) return [];
  const deps = new Set<string>();
  for (const field of depFields) {
    const raw = entity.data[field];
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (trimmed.length > 0) deps.add(trimmed);
  }
  return [...deps];
}

function insertSortedById(queue: StoredSyncEntity[], entity: StoredSyncEntity): void {
  let idx = queue.length;
  while (idx > 0) {
    const prev = queue[idx - 1];
    if (!prev || prev.entityId.localeCompare(entity.entityId) <= 0) break;
    idx -= 1;
  }
  queue.splice(idx, 0, entity);
}

function topoSortSameTypeGroup(
  entityType: string,
  group: readonly StoredSyncEntity[],
): StoredSyncEntity[] {
  const depFields = PARENT_FIELDS_BY_ENTITY_TYPE[entityType];
  if (!depFields || group.length <= 1) {
    return [...group].sort((a, b) => a.entityId.localeCompare(b.entityId));
  }

  const byId = new Map<string, StoredSyncEntity>();
  for (const entity of group) {
    byId.set(entity.entityId, entity);
  }

  const inDegree = new Map<string, number>();
  const childrenByParent = new Map<string, StoredSyncEntity[]>();
  for (const entity of group) {
    const deps = readDependencyIds(entity, depFields);
    if (deps.includes(entity.entityId)) {
      throw new Error(
        `Cyclic parent dependency detected in ${entityType}: "${entity.entityId}" references itself via ${depFields.join("/")}`,
      );
    }
    let degree = 0;
    for (const depId of deps) {
      if (!byId.has(depId)) continue;
      degree += 1;
      const list = childrenByParent.get(depId);
      if (list) list.push(entity);
      else childrenByParent.set(depId, [entity]);
    }
    inDegree.set(entity.entityId, degree);
  }

  const ready: StoredSyncEntity[] = [];
  for (const entity of group) {
    if ((inDegree.get(entity.entityId) ?? 0) === 0) {
      insertSortedById(ready, entity);
    }
  }

  const ordered: StoredSyncEntity[] = [];
  while (ready.length > 0) {
    const current = ready.shift();
    if (!current) break;
    ordered.push(current);
    const children = childrenByParent.get(current.entityId);
    if (!children) continue;
    for (const child of children) {
      const nextDegree = (inDegree.get(child.entityId) ?? 0) - 1;
      inDegree.set(child.entityId, nextDegree);
      if (nextDegree === 0) {
        insertSortedById(ready, child);
      }
    }
  }

  if (ordered.length !== group.length) {
    const stuckIds = group
      .filter((entity) => (inDegree.get(entity.entityId) ?? 0) > 0)
      .map((entity) => entity.entityId)
      .sort((a, b) => a.localeCompare(b));
    throw new Error(
      `Cyclic parent dependency detected in ${entityType} (${depFields.join("/")}): ${stuckIds.join(", ")}`,
    );
  }
  return ordered;
}

/**
 * Sorts entities across type ranks (spaces -> docs -> outline nodes -> projects -> tasks -> custom -> links)
 * and performs deterministic Kahn topological ordering within parent-referencing entity types.
 */
export function sortEntitiesTopologically(
  entities: readonly StoredSyncEntity[],
): StoredSyncEntity[] {
  const byType = new Map<string, StoredSyncEntity[]>();
  for (const entity of entities) {
    const list = byType.get(entity.entityType);
    if (list) list.push(entity);
    else byType.set(entity.entityType, [entity]);
  }
  const orderedTypes = [...byType.keys()].sort((a, b) => {
    const rankDiff = getEntityTopoRank(a) - getEntityTopoRank(b);
    return rankDiff !== 0 ? rankDiff : a.localeCompare(b);
  });
  const result: StoredSyncEntity[] = [];
  for (const entityType of orderedTypes) {
    const group = byType.get(entityType);
    if (!group) continue;
    result.push(...topoSortSameTypeGroup(entityType, group));
  }
  return result;
}

export function isAuthError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const status = "status" in err ? (err as { readonly status?: unknown }).status : undefined;
  const code = "code" in err ? String((err as { readonly code?: unknown }).code) : "";
  return status === 401 || status === 403 || code === "UNAUTHORIZED" || code === "FORBIDDEN";
}

export function errorMessageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function errorCodeOf(err: unknown, fallback: string): string {
  if (err && typeof err === "object" && "code" in err) {
    const raw = (err as { readonly code?: unknown }).code;
    if (typeof raw === "string" && raw.trim().length > 0) return raw;
  }
  return fallback;
}

export function mapEntityKey(entityType: string, localId: string): string {
  return `${entityType}:${localId}`;
}

export function countExpectedEntities(
  entities: readonly StoredSyncEntity[],
  blobCount: number,
): MigrationEntityCounts {
  let spaces = 0;
  let documents = 0;
  let outlineNodes = 0;
  let projects = 0;
  let tasks = 0;
  let links = 0;
  let customObjects = 0;
  for (const e of entities) {
    if (e.entityType === CORE_ENTITY_TYPES.byKey.Space) spaces += 1;
    else if (e.entityType === CORE_ENTITY_TYPES.byKey.Document) documents += 1;
    else if (e.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) outlineNodes += 1;
    else if (e.entityType === CORE_ENTITY_TYPES.byKey.Project) projects += 1;
    else if (e.entityType === CORE_ENTITY_TYPES.byKey.Task) tasks += 1;
    else if (e.entityType === CORE_ENTITY_TYPES.byKey.EntityLink) links += 1;
    else if (e.entityType.startsWith("custom:")) customObjects += 1;
  }
  return { spaces, documents, outlineNodes, projects, tasks, links, customObjects, blobs: blobCount };
}

export function findCountMismatch(
  expected: MigrationEntityCounts,
  actual: MigrationEntityCounts,
): string | null {
  const keys: readonly (keyof MigrationEntityCounts)[] = [
    "spaces",
    "documents",
    "outlineNodes",
    "projects",
    "tasks",
    "links",
    "customObjects",
    "blobs",
  ];
  for (const key of keys) {
    if (actual[key] < expected[key]) {
      return `${key}: expected ${expected[key]}, read back ${actual[key]}`;
    }
    const maxAllowed =
      key === "spaces" ? expected[key] + DEFAULT_SERVER_SPACE_ALLOWANCE : expected[key];
    if (actual[key] > maxAllowed) {
      return `${key}: expected at most ${maxAllowed}, read back ${actual[key]} (unexpected extra entities)`;
    }
  }
  return null;
}

export function isIrreversibleRunState(
  phase: FirstBindMigrationPhase | null | undefined,
  resumeFromPhase?: string | null,
): boolean {
  return (
    phase === "atomic_switch" ||
    phase === "completed" ||
    resumeFromPhase === "atomic_switch"
  );
}

export interface LossyFirstBindField {
  readonly entityType: string;
  readonly entityId: string;
  readonly field: "aliases" | "visibility" | "archivedAt" | "trashedAt" | "canceledAt" | "completedAt";
  readonly reason: string;
}

const LOSSY_TIMESTAMP_FIELDS = [
  "archivedAt",
  "trashedAt",
  "canceledAt",
  "completedAt",
] as const;

function hasNonEmptyStringField(data: Record<string, unknown>, key: string): boolean {
  const value = data[key];
  return typeof value === "string" && value.trim().length > 0;
}

export interface UnsupportedFirstBindField {
  readonly entityType: string;
  readonly entityId: string;
  readonly field:
    | "authorType"
    | "authorId"
    | "sourceBindingId"
    | "cancelRevertStatusId"
    | "delegatedBindingId"
    | "reporterId"
    | "spawnedNextTaskId";
  readonly reason: string;
}

const UNSUPPORTED_OUTLINE_STRING_FIELDS = [
  "authorId",
  "sourceBindingId",
] as const;

const UNSUPPORTED_TASK_STRING_FIELDS = [
  "cancelRevertStatusId",
  "delegatedBindingId",
  "reporterId",
  "spawnedNextTaskId",
] as const;

function appendUnsupportedOutlineFields(
  entityId: string,
  data: Record<string, unknown>,
  findings: UnsupportedFirstBindField[],
): void {
  const push = (field: UnsupportedFirstBindField["field"], reason: string): void => {
    findings.push({ entityType: CORE_ENTITY_TYPES.byKey.OutlineNode, entityId, field, reason });
  };
  const authorType = data["authorType"];
  if (
    typeof authorType === "string" &&
    authorType.trim().length > 0 &&
    authorType !== ACTOR_TYPES.byKey.Human
  ) {
    push("authorType", "Non-human OutlineNode.authorType is not supported by first-bind REST create");
  }
  for (const field of UNSUPPORTED_OUTLINE_STRING_FIELDS) {
    if (hasNonEmptyStringField(data, field)) {
      push(field, `OutlineNode.${field} is not supported by first-bind REST create`);
    }
  }
}

/**
 * Pure fail-closed audit of `unsupported_block_migration` fields whose non-default values cannot
 * be created by first-bind REST endpoints. Preflight MUST block when this returns any entry.
 */
export function detectUnsupportedFirstBindFields(
  entities: readonly StoredSyncEntity[],
): UnsupportedFirstBindField[] {
  const findings: UnsupportedFirstBindField[] = [];
  for (const entity of entities) {
    const data = isPlainRecord(entity.data) ? entity.data : {};
    if (entity.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
      appendUnsupportedOutlineFields(entity.entityId, data, findings);
    } else if (entity.entityType === CORE_ENTITY_TYPES.byKey.Task) {
      for (const field of UNSUPPORTED_TASK_STRING_FIELDS) {
        if (hasNonEmptyStringField(data, field)) {
          findings.push({
            entityType: CORE_ENTITY_TYPES.byKey.Task,
            entityId: entity.entityId,
            field,
            reason: `Task.${field} is not supported by first-bind REST create`,
          });
        }
      }
    }
  }
  findings.sort((a, b) => {
    const typeDiff = a.entityType.localeCompare(b.entityType);
    if (typeDiff !== 0) return typeDiff;
    const idDiff = a.entityId.localeCompare(b.entityId);
    if (idDiff !== 0) return idDiff;
    return a.field.localeCompare(b.field);
  });
  return findings;
}

/**
 * Pure audit of local vault fields that cannot be recreated byte-for-byte by the existing
 * REST create/lifecycle endpoints. Surfaced during preflight diagnostics instead of being
 * silently dropped during migration.
 */
export function detectLossyFirstBindFields(
  entities: readonly StoredSyncEntity[],
): LossyFirstBindField[] {
  const findings: LossyFirstBindField[] = [];
  for (const entity of entities) {
    const data = isPlainRecord(entity.data) ? entity.data : {};
    const push = (
      field: LossyFirstBindField["field"],
      reason: string,
    ): void => {
      findings.push({ entityType: entity.entityType, entityId: entity.entityId, field, reason });
    };
    if (Array.isArray(data["aliases"]) && data["aliases"].length > 0) {
      push("aliases", "Document aliases are not preserved by the REST create endpoint");
    }
    if (data["visibility"] === DOCUMENT_VISIBILITIES.byKey.SystemHidden) {
      push("visibility", "system_hidden visibility is not preserved by the REST create endpoint");
    }
    for (const field of LOSSY_TIMESTAMP_FIELDS) {
      if (hasNonEmptyStringField(data, field)) {
        push(field, `Original ${field} timestamp cannot be preserved verbatim by remote lifecycle endpoints`);
      }
    }
  }
  findings.sort((a, b) => {
    const typeDiff = a.entityType.localeCompare(b.entityType);
    if (typeDiff !== 0) return typeDiff;
    const idDiff = a.entityId.localeCompare(b.entityId);
    if (idDiff !== 0) return idDiff;
    return a.field.localeCompare(b.field);
  });
  return findings;
}

/**
 * Returns `true` only when real remote write evidence exists (at least one committed blob
 * or entity mapping) or the run has already entered the irreversible `atomic_switch` phase.
 * A run paused at `local_backup`, `upload_blobs`, `commit_entities`, or `verify_readback`
 * with zero persisted remote mappings MUST re-run target emptiness checks on resume.
 */
export function hasPastPreflightProgress(
  existingRun: MigrationRunRow | null,
  blobMapCount: number,
  entityMapCount: number,
): boolean {
  if (blobMapCount > 0 || entityMapCount > 0) return true;
  if (!existingRun) return false;
  const stage = existingRun.resumeFromPhase ?? existingRun.phase;
  return stage === "atomic_switch";
}

export function hasAbortedRunInDualSources(
  runId: string,
  vaultId: LocalVaultId,
  existingRun: MigrationRunRow | null,
  readKey?: (key: string) => string | null,
): boolean {
  if (existingRun?.phase === "aborted") return true;
  const cp = readFirstBindMigrationCheckpoint(readKey);
  return (
    cp.status === "ok" &&
    cp.value.runId === runId &&
    cp.value.sourceVaultId === vaultId &&
    cp.value.phase === "aborted"
  );
}

export async function hasIrreversibleSwitchInDualSources(
  vaultId: LocalVaultId,
  store: FirstBindMigrationStore | null,
  readKey?: (key: string) => string | null,
): Promise<boolean> {
  const checkpoint = readFirstBindMigrationCheckpoint(readKey);
  if (
    checkpoint.status === "ok" &&
    checkpoint.value.sourceVaultId === vaultId &&
    isIrreversibleRunState(checkpoint.value.phase, checkpoint.value.resumeFromPhase)
  ) {
    return true;
  }
  if (!store) return false;
  const runs = await store.listRuns();
  return runs.some(
    (row) =>
      row.sourceVaultId === vaultId && isIrreversibleRunState(row.phase, row.resumeFromPhase),
  );
}

export interface PersistPhaseInput {
  readonly runId: string;
  readonly sourceVaultId: LocalVaultId;
  readonly migrationStore: FirstBindMigrationStore;
  readonly expectedBinding: FirstBindMigrationBindingTuple;
  readonly readKey?: ((key: string) => string | null) | undefined;
  readonly writeKey?: ((key: string, value: string) => void) | undefined;
  readonly nowIso?: (() => string) | undefined;
  readonly phase: FirstBindMigrationPhase;
  readonly resumeFromPhase?: ActiveStage | undefined;
  readonly binding: FirstBindMigrationBindingTuple | null;
  readonly backupZipPath?: string | undefined;
  readonly backupSha256?: string | undefined;
  readonly nonEmptyDecision?: FirstBindMigrationCheckpoint["nonEmptyDecision"] | undefined;
  readonly errorCode?: string | undefined;
  readonly errorMessage?: string | undefined;
}

export async function persistMigrationPhase(input: PersistPhaseInput): Promise<void> {
  const updatedAt = input.nowIso ? input.nowIso() : new Date().toISOString();
  const effectiveBinding = input.binding ?? input.expectedBinding;
  await input.migrationStore.upsertRun({
    runId: input.runId,
    sourceVaultId: input.sourceVaultId,
    binding: effectiveBinding,
    phase: input.phase,
    resumeFromPhase: input.resumeFromPhase ?? null,
    backupZipPath: input.backupZipPath ?? null,
    backupSha256: input.backupSha256 ?? null,
    nonEmptyDecision: input.nonEmptyDecision ?? null,
    errorCode: input.errorCode ?? null,
    errorMessage: input.errorMessage ?? null,
    updatedAt,
  });
  writeFirstBindMigrationCheckpoint(
    {
      version: 1,
      runId: input.runId,
      sourceVaultId: input.sourceVaultId,
      phase: input.phase,
      ...(input.resumeFromPhase ? { resumeFromPhase: input.resumeFromPhase } : {}),
      binding: effectiveBinding,
      ...(input.backupZipPath ? { backupZipPath: input.backupZipPath } : {}),
      ...(input.backupSha256 ? { backupSha256: input.backupSha256 } : {}),
      ...(input.nonEmptyDecision ? { nonEmptyDecision: input.nonEmptyDecision } : {}),
      ...(input.errorCode ? { errorCode: input.errorCode } : {}),
      ...(input.errorMessage ? { errorMessage: input.errorMessage } : {}),
      updatedAt,
    },
    input.writeKey,
    input.readKey,
  );
}

/** Marks all non-terminal runs for `vaultId` aborted in SQLite FIRST, then KV checkpoint. */
export async function abortDualSourceMigrationRuns(input: {
  readonly vaultId: LocalVaultId;
  readonly store: FirstBindMigrationStore | null;
  readonly errorCode: string;
  readonly errorMessage: string;
  readonly readKey?: ((key: string) => string | null) | undefined;
  readonly writeKey?: ((key: string, value: string) => void) | undefined;
  readonly nowIso?: (() => string) | undefined;
}): Promise<void> {
  const updatedAt = input.nowIso ? input.nowIso() : new Date().toISOString();
  if (input.store) {
    const runs = await input.store.listRuns();
    for (const row of runs) {
      if (
        row.sourceVaultId === input.vaultId &&
        row.phase !== "atomic_switch" &&
        row.phase !== "completed" &&
        row.phase !== "aborted"
      ) {
        await input.store.upsertRun({
          ...row,
          phase: "aborted",
          errorCode: input.errorCode,
          errorMessage: input.errorMessage,
          updatedAt,
        });
      }
    }
  }
  const checkpoint = readFirstBindMigrationCheckpoint(input.readKey);
  if (checkpoint.status === "ok" && checkpoint.value.sourceVaultId === input.vaultId) {
    writeFirstBindMigrationCheckpoint(
      {
        ...checkpoint.value,
        phase: "aborted",
        errorCode: input.errorCode,
        errorMessage: input.errorMessage,
        updatedAt,
      },
      input.writeKey,
      input.readKey,
    );
  }
}

export interface PreflightBlockDecision {
  readonly phase: FirstBindMigrationPhase;
  readonly resumeFromPhase: ActiveStage;
  readonly errorCode: string;
  readonly errorMessage: string;
  readonly shouldPurgePristineSeeds?: false;
}

export function evaluatePreflightDecision(input: {
  readonly preflightState: "empty" | "pristine_seeded_only" | "has_user_content";
  readonly preflightBinding: FirstBindMigrationBindingTuple;
  readonly expectedBinding: FirstBindMigrationBindingTuple;
  readonly canWrite: boolean;
  readonly resumingCommittedRun: boolean;
  readonly existingResumeFromPhase: string | null | undefined;
  readonly confirmPurgePristineSeeds: boolean | undefined;
}): PreflightBlockDecision | { readonly shouldPurgePristineSeeds: boolean } {
  const preservedResumeStage: ActiveStage = input.resumingCommittedRun
    ? (normalizeActiveStage(input.existingResumeFromPhase) ?? "commit_entities")
    : "preflight";
  if (!input.canWrite) {
    return {
      phase: "blocked_auth",
      resumeFromPhase: preservedResumeStage,
      errorCode: "FORBIDDEN",
      errorMessage: "Target account lacks write permission",
    };
  }
  if (!isSameMigrationBindingTuple(input.preflightBinding, input.expectedBinding)) {
    return {
      phase: "blocked_auth",
      resumeFromPhase: preservedResumeStage,
      errorCode: "BINDING_TUPLE_MISMATCH",
      errorMessage: "Preflight binding tuple does not match expected target account",
    };
  }
  if (!input.resumingCommittedRun && input.preflightState === "has_user_content") {
    return {
      phase: "blocked_non_empty",
      resumeFromPhase: "preflight",
      errorCode: "TARGET_NON_EMPTY",
      errorMessage: "Target workspace already contains user content; refusing automatic merge",
    };
  }
  if (!input.resumingCommittedRun && input.preflightState === "pristine_seeded_only") {
    if (!input.confirmPurgePristineSeeds) {
      return {
        phase: "blocked_non_empty",
        resumeFromPhase: "preflight",
        errorCode: "PRISTINE_SEEDS_CONFIRM_REQUIRED",
        errorMessage:
          "Target workspace contains pristine seed content; explicit confirmation is required before purging seeds",
      };
    }
    return { shouldPurgePristineSeeds: true };
  }
  return { shouldPurgePristineSeeds: false };
}

export function resolveMigrationProjectStatus(
  raw: string | undefined,
): ProjectStatus | undefined {
  if (!raw) return undefined;
  if (PROJECT_STATUSES.is(raw)) return raw;
  const lower = raw.toLowerCase();
  if (lower === "active" || lower === "doing" || lower === "started") return PROJECT_STATUSES.byKey.InProgress;
  if (lower === "done" || lower === "complete") return PROJECT_STATUSES.byKey.Completed;
  if (lower === "cancelled") return PROJECT_STATUSES.byKey.Canceled;
  return undefined;
}

function workflowStateCategoryForToken(lower: string): MigrationWorkflowState["category"] | undefined {
  if (WORKFLOW_STATE_CATEGORIES.is(lower)) return lower;
  if (lower === "todo") return WORKFLOW_STATE_CATEGORIES.byKey.Unstarted;
  if (lower === "in_progress" || lower === "in-progress" || lower === "active" || lower === "doing") {
    return WORKFLOW_STATE_CATEGORIES.byKey.Started;
  }
  if (lower === "done" || lower === "complete") return WORKFLOW_STATE_CATEGORIES.byKey.Completed;
  if (lower === "cancelled") return WORKFLOW_STATE_CATEGORIES.byKey.Canceled;
  return undefined;
}

function rankWorkflowStateScope(
  state: MigrationWorkflowState,
  scope?: { readonly spaceId?: string | null | undefined; readonly projectId?: string | null | undefined },
): number {
  if (!state.scopeType || state.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Workspace) return 1;
  if (scope?.projectId && state.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Project && state.scopeId === scope.projectId) {
    return 3;
  }
  if (scope?.spaceId && state.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space && state.scopeId === scope.spaceId) {
    return 2;
  }
  return 0;
}

export function resolveMigrationWorkflowState(
  states: readonly MigrationWorkflowState[],
  rawStatusId: string | undefined,
  completedAt: string | undefined,
  canceledAt: string | undefined,
  scope?: { readonly spaceId?: string | null | undefined; readonly projectId?: string | null | undefined },
): MigrationWorkflowState | undefined {
  // Exclude workflow states belonging to foreign projects/spaces (rank === 0) so tasks never cross-bind.
  const ordered = states
    .filter((state) => rankWorkflowStateScope(state, scope) > 0)
    .sort((a, b) => rankWorkflowStateScope(b, scope) - rankWorkflowStateScope(a, scope));
  if (rawStatusId) {
    const exact = ordered.find((s) => s.id === rawStatusId);
    if (exact) return exact;
    const lower = rawStatusId.toLowerCase();
    const byName = ordered.find((s) => s.name.trim().toLowerCase() === lower);
    if (byName) return byName;
    const category = workflowStateCategoryForToken(lower);
    if (category) {
      const byCategory = ordered.find((s) => s.category === category);
      if (byCategory) return byCategory;
    }
  }
  if (completedAt) {
    return ordered.find((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Completed);
  }
  if (canceledAt) {
    return ordered.find((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Canceled);
  }
  return undefined;
}

const DEFERRED_LIFECYCLE_KV_PREFIX = "inkade.mobile.firstBind.deferred.";

export interface ReconciledTaskAssignedFields {
  readonly sequenceNumber: number | null;
  readonly taskKey: string | null;
}

export interface DeferredLifecycleProgress {
  readonly completedActions: string[];
  readonly completedGuidanceSpaces: string[];
  readonly completedGuidanceProjects: string[];
  readonly attestedDocumentIds: string[];
  readonly completedProjectTags: string[];
  readonly completedOutlinePatches: string[];
  readonly boundAttachmentKeys: string[];
  readonly assignedTaskFields: Record<string, ReconciledTaskAssignedFields>;
  readonly verifiedOutlineNodeCounts: Record<string, number>;
  readonly verifiedBlobIds: string[];
}

function emptyDeferredLifecycleProgress(): DeferredLifecycleProgress {
  return {
    completedActions: [],
    completedGuidanceSpaces: [],
    completedGuidanceProjects: [],
    attestedDocumentIds: [],
    completedProjectTags: [],
    completedOutlinePatches: [],
    boundAttachmentKeys: [],
    assignedTaskFields: {},
    verifiedOutlineNodeCounts: {},
    verifiedBlobIds: [],
  };
}

function readNonNegIntOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) return value;
  return null;
}

function readNonEmptyStrOrNull(value: unknown): string | null {
  if (typeof value === "string" && value.trim().length > 0) return value;
  return null;
}

function readAssignedTaskFieldsRecord(value: unknown): Record<string, ReconciledTaskAssignedFields> {
  const out: Record<string, ReconciledTaskAssignedFields> = {};
  if (!isPlainRecord(value)) return out;
  for (const [key, entry] of Object.entries(value)) {
    if (!isPlainRecord(entry)) continue;
    out[key] = {
      sequenceNumber: readNonNegIntOrNull(entry["sequenceNumber"]),
      taskKey: readNonEmptyStrOrNull(entry["taskKey"]),
    };
  }
  return out;
}

function readStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function readCountRecord(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!isPlainRecord(value)) return out;
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "number" && Number.isFinite(entry) && entry >= 0) {
      out[key] = entry;
    }
  }
  return out;
}

export function readDeferredLifecycleProgress(
  runId: string,
  readKey: (key: string) => string | null = readKvString,
): DeferredLifecycleProgress {
  const raw = readKey(`${DEFERRED_LIFECYCLE_KV_PREFIX}${runId}`);
  if (!raw) return emptyDeferredLifecycleProgress();
  const parsed: unknown = JSON.parse(raw);
  if (!isPlainRecord(parsed)) {
    throw new Error(`Corrupt deferred lifecycle progress for migration run "${runId}"`);
  }
  return {
    completedActions: readStringList(parsed["completedActions"]),
    completedGuidanceSpaces: readStringList(parsed["completedGuidanceSpaces"]),
    completedGuidanceProjects: readStringList(parsed["completedGuidanceProjects"]),
    attestedDocumentIds: readStringList(parsed["attestedDocumentIds"]),
    completedProjectTags: readStringList(parsed["completedProjectTags"]),
    completedOutlinePatches: readStringList(parsed["completedOutlinePatches"]),
    boundAttachmentKeys: readStringList(parsed["boundAttachmentKeys"]),
    assignedTaskFields: readAssignedTaskFieldsRecord(parsed["assignedTaskFields"]),
    verifiedOutlineNodeCounts: readCountRecord(parsed["verifiedOutlineNodeCounts"]),
    verifiedBlobIds: readStringList(parsed["verifiedBlobIds"]),
  };
}

export function readAssignedTaskFields(
  runId: string,
  readKey: (key: string) => string | null = readKvString,
): Readonly<Record<string, ReconciledTaskAssignedFields>> {
  return readDeferredLifecycleProgress(runId, readKey).assignedTaskFields;
}

export function writeDeferredLifecycleProgress(
  runId: string,
  progress: DeferredLifecycleProgress,
  writeKey: (key: string, value: string) => void = writeKvStringStrict,
): void {
  writeKey(`${DEFERRED_LIFECYCLE_KV_PREFIX}${runId}`, JSON.stringify(progress));
}
