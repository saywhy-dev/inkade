import {
  ACTOR_TYPES,
  CORE_ENTITY_TYPES,
  DOCUMENT_VISIBILITIES,
  isPlainRecord,
  PROJECT_STATUSES,
  WORKFLOW_STATE_CATEGORIES,
  type ProjectStatus,
  type WorkflowStateRecord,
} from "@inkade/core";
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

export type MigrationWorkflowState = Pick<WorkflowStateRecord, "id" | "name" | "category">;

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

const PARENT_FIELD_BY_ENTITY_TYPE: Readonly<Record<string, string>> = {
  [CORE_ENTITY_TYPES.byKey.Space]: "parentId",
  [CORE_ENTITY_TYPES.byKey.OutlineNode]: "parentNodeId",
  [CORE_ENTITY_TYPES.byKey.Task]: "parentTaskId",
};

function getEntityTopoRank(entityType: string): number {
  const rank = TOPOLOGICAL_ORDER_RANK[entityType];
  if (rank !== undefined) return rank;
  return entityType.startsWith("custom:") ? 5 : 7;
}

function readParentEntityId(entity: StoredSyncEntity, parentField: string): string | null {
  if (!isPlainRecord(entity.data)) return null;
  const raw = entity.data[parentField];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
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
  const parentField = PARENT_FIELD_BY_ENTITY_TYPE[entityType];
  if (!parentField || group.length <= 1) {
    return [...group].sort((a, b) => a.entityId.localeCompare(b.entityId));
  }

  const byId = new Map<string, StoredSyncEntity>();
  for (const entity of group) {
    byId.set(entity.entityId, entity);
  }

  const inDegree = new Map<string, number>();
  const childrenByParent = new Map<string, StoredSyncEntity[]>();
  for (const entity of group) {
    const parentId = readParentEntityId(entity, parentField);
    if (parentId && parentId === entity.entityId) {
      throw new Error(
        `Cyclic parent dependency detected in ${entityType}: "${entity.entityId}" references itself via ${parentField}`,
      );
    }
    if (parentId && byId.has(parentId)) {
      inDegree.set(entity.entityId, 1);
      const list = childrenByParent.get(parentId);
      if (list) list.push(entity);
      else childrenByParent.set(parentId, [entity]);
    } else {
      inDegree.set(entity.entityId, 0);
    }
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
      `Cyclic parent dependency detected in ${entityType} (${parentField}): ${stuckIds.join(", ")}`,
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
  readonly field: "aliases" | "tags" | "visibility" | "archivedAt" | "trashedAt" | "canceledAt" | "completedAt";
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
    | "collapsed"
    | "authorType"
    | "authorId"
    | "sourceBindingId"
    | "mirrorOfNodeId"
    | "rolledOverToDocId"
    | "embeddedEntity"
    | "cancelRevertStatusId"
    | "delegatedBindingId"
    | "reporterId"
    | "spawnedNextTaskId";
  readonly reason: string;
}

const UNSUPPORTED_OUTLINE_STRING_FIELDS = [
  "authorId",
  "sourceBindingId",
  "mirrorOfNodeId",
  "rolledOverToDocId",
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
  if (data["collapsed"] === true) {
    push("collapsed", "OutlineNode.collapsed is not supported by first-bind REST create");
  }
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
  if (data["embeddedEntity"] !== null && data["embeddedEntity"] !== undefined) {
    push("embeddedEntity", "OutlineNode.embeddedEntity is not supported by first-bind REST create");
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
    if (entity.entityType === CORE_ENTITY_TYPES.byKey.Project) {
      const tags = data["tags"];
      if (Array.isArray(tags) && tags.length > 0) {
        push("tags", "Project tags are not preserved by the REST create endpoint");
      }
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

export function resolveMigrationWorkflowState(
  states: readonly MigrationWorkflowState[],
  rawStatusId: string | undefined,
  completedAt: string | undefined,
  canceledAt: string | undefined,
): MigrationWorkflowState | undefined {
  if (rawStatusId) {
    const exact = states.find((s) => s.id === rawStatusId);
    if (exact) return exact;
    const lower = rawStatusId.toLowerCase();
    const byName = states.find((s) => s.name.trim().toLowerCase() === lower);
    if (byName) return byName;
    if (lower === "todo" || lower === "unstarted") {
      return states.find((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Unstarted);
    }
    if (lower === "backlog") {
      return states.find((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Backlog);
    }
    if (lower === "in_progress" || lower === "active" || lower === "doing" || lower === "started") {
      return states.find((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Started);
    }
    if (lower === "done" || lower === "completed") {
      return states.find((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Completed);
    }
    if (lower === "canceled" || lower === "cancelled") {
      return states.find((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Canceled);
    }
  }
  if (completedAt) {
    return states.find((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Completed);
  }
  if (canceledAt) {
    return states.find((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Canceled);
  }
  return undefined;
}

const DEFERRED_LIFECYCLE_KV_PREFIX = "inkade.mobile.firstBind.deferred.";

export interface DeferredLifecycleProgress {
  readonly completedActions: string[];
  readonly completedGuidanceSpaces: string[];
  readonly verifiedOutlineNodeCounts: Record<string, number>;
  readonly verifiedBlobIds: string[];
}

function emptyDeferredLifecycleProgress(): DeferredLifecycleProgress {
  return {
    completedActions: [],
    completedGuidanceSpaces: [],
    verifiedOutlineNodeCounts: {},
    verifiedBlobIds: [],
  };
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
    verifiedOutlineNodeCounts: readCountRecord(parsed["verifiedOutlineNodeCounts"]),
    verifiedBlobIds: readStringList(parsed["verifiedBlobIds"]),
  };
}

export function writeDeferredLifecycleProgress(
  runId: string,
  progress: DeferredLifecycleProgress,
  writeKey: (key: string, value: string) => void = writeKvStringStrict,
): void {
  writeKey(`${DEFERRED_LIFECYCLE_KV_PREFIX}${runId}`, JSON.stringify(progress));
}
