import {
  ACTOR_TYPES, CORE_ENTITY_TYPES, DOCUMENT_VISIBILITIES, PROJECT_STATUSES,
  WORKFLOW_SCOPE_TYPES, WORKFLOW_STATE_CATEGORIES, isPlainRecord,
  type ProjectStatus, type WorkflowStateRecord,
} from "@inkade/core";
import { resolveSyncPushConflictRemap, SYNC_LOCAL_INBOX_SPACE_ID } from "@inkade/core/pure";
import {
  reconcileMigrationCounts, sortEntitiesTopologically as sortMigrationEntitiesTopologically,
  validateMigrationCheckpoint, type MigrationCheckpoint, type ReconcileEntitySnapshot,
} from "@inkade/migration-core";
import type { StoredSyncEntity } from "@inkade/sync-engine";
import {
  isSameMigrationBindingTuple, type FirstBindMigrationStore,
  type MigrationBlobMapRow, type MigrationEntityMapRow, type MigrationRunRow,
} from "../storage/first-bind-migration-store.ts";
import { readKvString, writeKvStringStrict } from "../storage/kv.ts";
import type { LocalVaultId } from "../storage/local-vault-id.ts";
import {
  readFirstBindMigrationCheckpoint, writeFirstBindMigrationCheckpoint,
  type FirstBindMigrationBindingTuple, type FirstBindMigrationCheckpoint, type FirstBindMigrationPhase,
} from "../storage/local-vault-registry.ts";

/** Server workspaces may carry up to the 4 built-in default spaces (`spc_daily`/`spc_inbox`/`spc_research`/`spc_projects`). */
const DEFAULT_SERVER_SPACE_ALLOWANCE = 4;
const CANONICAL_INBOX_SPACE_ID = "spc_inbox";
const DEFERRED_LIFECYCLE_KV_PREFIX = "inkade.mobile.firstBind.deferred.";

export const FIRST_BIND_TRANSPORT_VERSION = 2 as const;
export const LEGACY_V1_CHECKPOINT_ERROR_CODE = "LEGACY_V1_CHECKPOINT_UNSUPPORTED" as const;

export type MigrationWorkflowState = Pick<WorkflowStateRecord, "id" | "name" | "category"> & {
  readonly scopeType?: string | undefined;
  readonly scopeId?: string | null | undefined;
};

export interface MigrationEntityCounts {
  readonly spaces: number; readonly documents: number; readonly outlineNodes: number;
  readonly projects: number; readonly tasks: number; readonly links: number;
  readonly customObjects: number; readonly blobs: number;
}

export type ActiveStage =
  | "preflight" | "local_backup" | "upload_blobs"
  | "commit_entities" | "verify_readback" | "atomic_switch";

const ACTIVE_STAGE_SET: ReadonlySet<string> = new Set<ActiveStage>([
  "preflight", "local_backup", "upload_blobs", "commit_entities", "verify_readback", "atomic_switch",
]);

export function resolveTargetInboxSpaceId(
  spaces: readonly { readonly id: string; readonly slug?: string | null | undefined }[],
): string | null {
  return spaces.find((s) => s.id === CANONICAL_INBOX_SPACE_ID)?.id ?? spaces.find((s) => s.slug === "inbox")?.id ?? null;
}

function valueContainsLocalInbox(value: unknown, depth: number): boolean {
  if (depth > 8) return false;
  if (value === SYNC_LOCAL_INBOX_SPACE_ID) return true;
  if (Array.isArray(value)) return value.some((item) => valueContainsLocalInbox(item, depth + 1));
  return isPlainRecord(value) && Object.values(value).some((entry) => valueContainsLocalInbox(entry, depth + 1));
}

export function entitiesReferenceLocalInboxSpace(entities: readonly StoredSyncEntity[]): boolean {
  return entities.some(
    (e) =>
      (e.entityType === CORE_ENTITY_TYPES.byKey.Space && e.entityId === SYNC_LOCAL_INBOX_SPACE_ID) ||
      e.spaceId === SYNC_LOCAL_INBOX_SPACE_ID || valueContainsLocalInbox(e.data, 0),
  );
}

export function resolveRemappedLocalInboxSpaceId(targetInboxSpaceId: string | null): string | null {
  if (!targetInboxSpaceId) return null;
  const resolved = resolveSyncPushConflictRemap({
    entityType: CORE_ENTITY_TYPES.byKey.Space, localEntityId: SYNC_LOCAL_INBOX_SPACE_ID,
    targetInboxSpaceId, localInboxSpaceId: SYNC_LOCAL_INBOX_SPACE_ID,
  });
  return resolved.remapped ? resolved.resolvedEntityId : null;
}

export const formatMigrationEntityIdempotencyKey = (runId: string, entityType: string, localId: string): string =>
  `mig:${runId}:${entityType}:${localId}`;
export const formatMigrationBlobIdempotencyKey = (runId: string, sha256: string): string =>
  `mig:${runId}:blob:${sha256}`;
export const isSucceededBlobMapRow = (row: MigrationBlobMapRow): boolean =>
  (row.status === "uploaded" || row.status === "bound") && Boolean(row.remoteBlobId);
export const isSucceededEntityMapRow = (row: MigrationEntityMapRow): boolean =>
  row.status === "committed" && Boolean(row.remoteId);

export function countAttemptedMapRows(
  blobMaps: readonly MigrationBlobMapRow[],
  entityMaps: readonly MigrationEntityMapRow[],
): { readonly blobCount: number; readonly entityCount: number } {
  let blobCount = 0;
  for (const row of blobMaps) {
    if (row.status === "in_flight" || row.status === "uploaded" || row.status === "bound") blobCount += 1;
  }
  let entityCount = 0;
  for (const row of entityMaps) {
    if (row.status === "in_flight" || row.status === "committed") entityCount += 1;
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
      if (failed || nextIndex >= items.length) return;
      const current = nextIndex;
      nextIndex += 1;
      const item = items[current];
      if (item === undefined) continue;
      try { results[current] = await worker(item); } catch (err) { failed = true; throw err; }
    }
  };
  const settled = await Promise.allSettled(Array.from({ length: safeLimit }, () => runLane()));
  for (const outcome of settled) { if (outcome.status === "rejected") throw outcome.reason; }
  return results;
}

export const normalizeActiveStage = (value: string | null | undefined): ActiveStage | undefined =>
  value && ACTIVE_STAGE_SET.has(value) ? (value as ActiveStage) : undefined;

/** Delegates Tier 0–6 topological ordering and parent/mirror cycle detection to `@inkade/migration-core`. */
export function sortEntitiesTopologically(entities: readonly StoredSyncEntity[]): StoredSyncEntity[] {
  if (entities.length <= 1) return [...entities];
  return sortMigrationEntitiesTopologically(
    entities.map((entity) => ({ entityType: entity.entityType, id: entity.entityId, data: isPlainRecord(entity.data) ? entity.data : undefined, raw: entity })),
  ).map((node) => node.raw);
}

export function isAuthError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const status = "status" in err ? (err as { readonly status?: unknown }).status : undefined;
  const code = "code" in err ? String((err as { readonly code?: unknown }).code) : "";
  return status === 401 || status === 403 || code === "UNAUTHORIZED" || code === "FORBIDDEN";
}

export const errorMessageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
export function errorCodeOf(err: unknown, fallback: string): string {
  if (err && typeof err === "object" && "code" in err) {
    const raw = (err as { readonly code?: unknown }).code;
    if (typeof raw === "string" && raw.trim().length > 0) return raw;
  }
  return fallback;
}
export const mapEntityKey = (entityType: string, localId: string): string => `${entityType}:${localId}`;

export function countExpectedEntities(entities: readonly StoredSyncEntity[], blobCount: number): MigrationEntityCounts {
  let spaces = 0; let documents = 0; let outlineNodes = 0;
  let projects = 0; let tasks = 0; let links = 0; let customObjects = 0;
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

const COUNT_KEY_TO_ENTITY_TYPE: readonly (readonly [Exclude<keyof MigrationEntityCounts, "blobs">, string])[] = [
  ["spaces", CORE_ENTITY_TYPES.byKey.Space], ["documents", CORE_ENTITY_TYPES.byKey.Document],
  ["outlineNodes", CORE_ENTITY_TYPES.byKey.OutlineNode], ["projects", CORE_ENTITY_TYPES.byKey.Project],
  ["tasks", CORE_ENTITY_TYPES.byKey.Task], ["links", CORE_ENTITY_TYPES.byKey.EntityLink],
  ["customObjects", "custom:object"],
];
const makeSnapshots = (entityType: string, count: number): ReconcileEntitySnapshot[] =>
  Array.from({ length: Math.max(0, count) }, (_, i) => ({ entityType, id: `e_${i}` }));

/** Delegates count reconciliation to `@inkade/migration-core`, allowing +4 built-in server spaces. */
export function findCountMismatch(expected: MigrationEntityCounts, actual: MigrationEntityCounts): string | null {
  for (const [key, entityType] of COUNT_KEY_TO_ENTITY_TYPE) {
    const exp = expected[key];
    const act = actual[key];
    if (act < exp) return `${key}: expected ${exp}, read back ${act}`;
    const maxAllowed = key === "spaces" ? exp + DEFAULT_SERVER_SPACE_ALLOWANCE : exp;
    if (act > maxAllowed) return `${key}: expected at most ${maxAllowed}, read back ${act} (unexpected extra entities)`;
    if (key !== "spaces" && !reconcileMigrationCounts({ sourceEntities: makeSnapshots(entityType, exp), targetAfterEntities: makeSnapshots(entityType, act) }).verified) {
      return `${key}: expected ${exp}, read back ${act}`;
    }
  }
  if (actual.blobs < expected.blobs) return `blobs: expected ${expected.blobs}, read back ${actual.blobs}`;
  if (actual.blobs > expected.blobs) return `blobs: expected at most ${expected.blobs}, read back ${actual.blobs} (unexpected extra entities)`;
  return null;
}

export const isIrreversibleRunState = (phase: FirstBindMigrationPhase | null | undefined, resumeFromPhase?: string | null): boolean =>
  phase === "atomic_switch" || phase === "completed" || resumeFromPhase === "atomic_switch";

export interface LossyFirstBindField {
  readonly entityType: string; readonly entityId: string;
  readonly field: "aliases" | "visibility" | "archivedAt" | "trashedAt" | "canceledAt" | "completedAt";
  readonly reason: string;
}
export interface UnsupportedFirstBindField {
  readonly entityType: string; readonly entityId: string;
  readonly field: "authorType" | "authorId" | "sourceBindingId" | "cancelRevertStatusId" | "delegatedBindingId" | "reporterId" | "spawnedNextTaskId";
  readonly reason: string;
}

const LOSSY_TIMESTAMP_FIELDS = ["archivedAt", "trashedAt", "canceledAt", "completedAt"] as const;
const UNSUPPORTED_OUTLINE_STRING_FIELDS = ["authorId", "sourceBindingId"] as const;
const UNSUPPORTED_TASK_STRING_FIELDS = ["cancelRevertStatusId", "delegatedBindingId", "reporterId", "spawnedNextTaskId"] as const;
const hasNonEmptyStr = (data: Record<string, unknown>, key: string): boolean => typeof data[key] === "string" && data[key].trim().length > 0;
const sortFieldIssues = <T extends { readonly entityType: string; readonly entityId: string; readonly field: string }>(list: T[]): T[] =>
  list.sort((a, b) => a.entityType.localeCompare(b.entityType) || a.entityId.localeCompare(b.entityId) || a.field.localeCompare(b.field));

/** Fail-closed audit of all 7 unsupported non-default fields (including `OutlineNode.authorType`). */
export function detectUnsupportedFirstBindFields(entities: readonly StoredSyncEntity[]): UnsupportedFirstBindField[] {
  const findings: UnsupportedFirstBindField[] = [];
  for (const entity of entities) {
    const data = isPlainRecord(entity.data) ? entity.data : {};
    if (entity.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
      const authorType = data["authorType"];
      if (typeof authorType === "string" && authorType.trim().length > 0 && authorType !== ACTOR_TYPES.byKey.Human) {
        findings.push({ entityType: CORE_ENTITY_TYPES.byKey.OutlineNode, entityId: entity.entityId, field: "authorType", reason: "Non-human OutlineNode.authorType is not supported by first-bind migration" });
      }
      for (const field of UNSUPPORTED_OUTLINE_STRING_FIELDS) {
        if (hasNonEmptyStr(data, field)) findings.push({ entityType: CORE_ENTITY_TYPES.byKey.OutlineNode, entityId: entity.entityId, field, reason: `OutlineNode.${field} is not supported by first-bind migration` });
      }
    } else if (entity.entityType === CORE_ENTITY_TYPES.byKey.Task) {
      for (const field of UNSUPPORTED_TASK_STRING_FIELDS) {
        if (hasNonEmptyStr(data, field)) findings.push({ entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: entity.entityId, field, reason: `Task.${field} is not supported by first-bind migration` });
      }
    }
  }
  return sortFieldIssues(findings);
}

/** Pure audit of the 6 local fields that cannot be recreated verbatim by remote endpoints. */
export function detectLossyFirstBindFields(entities: readonly StoredSyncEntity[]): LossyFirstBindField[] {
  const findings: LossyFirstBindField[] = [];
  for (const entity of entities) {
    const data = isPlainRecord(entity.data) ? entity.data : {};
    if (Array.isArray(data["aliases"]) && data["aliases"].length > 0) findings.push({ entityType: entity.entityType, entityId: entity.entityId, field: "aliases", reason: "Document aliases are not preserved verbatim by first-bind migration" });
    if (data["visibility"] === DOCUMENT_VISIBILITIES.byKey.SystemHidden) findings.push({ entityType: entity.entityType, entityId: entity.entityId, field: "visibility", reason: "system_hidden visibility is not preserved verbatim by first-bind migration" });
    for (const field of LOSSY_TIMESTAMP_FIELDS) {
      if (hasNonEmptyStr(data, field)) findings.push({ entityType: entity.entityType, entityId: entity.entityId, field, reason: `Original ${field} timestamp cannot be preserved verbatim by remote lifecycle endpoints` });
    }
  }
  return sortFieldIssues(findings);
}

/** Detects unfinished legacy v1 REST checkpoints; never blocks `atomic_switch` / `completed` forward recovery. */
export function isLegacyV1MigrationCheckpoint(
  existingRun: MigrationRunRow | null,
  entityMaps: readonly MigrationEntityMapRow[],
  progress: DeferredLifecycleProgress,
): boolean {
  if (!existingRun || existingRun.phase === "aborted") return false;
  if (isIrreversibleRunState(existingRun.phase, existingRun.resumeFromPhase)) return false;
  if (progress.transportVersion === FIRST_BIND_TRANSPORT_VERSION) return false;
  if (entityMaps.some((row) => !row.idempotencyKey.startsWith("mig:v2:"))) return true;
  const stage = existingRun.resumeFromPhase ?? existingRun.phase;
  return stage === "upload_blobs" || stage === "commit_entities" || stage === "verify_readback";
}

export const hasPastPreflightProgress = (existingRun: MigrationRunRow | null, blobMapCount: number, entityMapCount: number): boolean =>
  blobMapCount > 0 || entityMapCount > 0 || (existingRun !== null && (existingRun.resumeFromPhase ?? existingRun.phase) === "atomic_switch");

export function hasAbortedRunInDualSources(
  runId: string, vaultId: LocalVaultId, existingRun: MigrationRunRow | null, readKey?: (key: string) => string | null,
): boolean {
  if (existingRun?.phase === "aborted") return true;
  const cp = readFirstBindMigrationCheckpoint(readKey);
  return cp.status === "ok" && cp.value.runId === runId && cp.value.sourceVaultId === vaultId && cp.value.phase === "aborted";
}

export async function hasIrreversibleSwitchInDualSources(
  vaultId: LocalVaultId, store: FirstBindMigrationStore | null, readKey?: (key: string) => string | null,
): Promise<boolean> {
  const cp = readFirstBindMigrationCheckpoint(readKey);
  if (cp.status === "ok" && cp.value.sourceVaultId === vaultId && isIrreversibleRunState(cp.value.phase, cp.value.resumeFromPhase)) return true;
  return store ? (await store.listRuns()).some((r) => r.sourceVaultId === vaultId && isIrreversibleRunState(r.phase, r.resumeFromPhase)) : false;
}

export interface PersistPhaseInput {
  readonly runId: string; readonly sourceVaultId: LocalVaultId; readonly migrationStore: FirstBindMigrationStore;
  readonly expectedBinding: FirstBindMigrationBindingTuple;
  readonly readKey?: ((key: string) => string | null) | undefined;
  readonly writeKey?: ((key: string, value: string) => void) | undefined;
  readonly nowIso?: (() => string) | undefined;
  readonly phase: FirstBindMigrationPhase; readonly resumeFromPhase?: ActiveStage | undefined;
  readonly binding: FirstBindMigrationBindingTuple | null;
  readonly backupZipPath?: string | undefined; readonly backupSha256?: string | undefined;
  readonly nonEmptyDecision?: FirstBindMigrationCheckpoint["nonEmptyDecision"] | undefined;
  readonly errorCode?: string | undefined; readonly errorMessage?: string | undefined;
}

export async function persistMigrationPhase(input: PersistPhaseInput): Promise<void> {
  const updatedAt = input.nowIso ? input.nowIso() : new Date().toISOString();
  const effectiveBinding = input.binding ?? input.expectedBinding;
  await input.migrationStore.upsertRun({
    runId: input.runId, sourceVaultId: input.sourceVaultId, binding: effectiveBinding,
    phase: input.phase, resumeFromPhase: input.resumeFromPhase ?? null,
    backupZipPath: input.backupZipPath ?? null, backupSha256: input.backupSha256 ?? null,
    nonEmptyDecision: input.nonEmptyDecision ?? null,
    errorCode: input.errorCode ?? null, errorMessage: input.errorMessage ?? null, updatedAt,
  });
  writeFirstBindMigrationCheckpoint({
    version: 1, runId: input.runId, sourceVaultId: input.sourceVaultId, phase: input.phase,
    ...(input.resumeFromPhase ? { resumeFromPhase: input.resumeFromPhase } : {}),
    binding: effectiveBinding,
    ...(input.backupZipPath ? { backupZipPath: input.backupZipPath } : {}),
    ...(input.backupSha256 ? { backupSha256: input.backupSha256 } : {}),
    ...(input.nonEmptyDecision ? { nonEmptyDecision: input.nonEmptyDecision } : {}),
    ...(input.errorCode ? { errorCode: input.errorCode } : {}),
    ...(input.errorMessage ? { errorMessage: input.errorMessage } : {}),
    updatedAt,
  }, input.writeKey, input.readKey);
}

/** Marks all non-terminal runs for `vaultId` aborted in SQLite FIRST, then KV checkpoint. */
export async function abortDualSourceMigrationRuns(input: {
  readonly vaultId: LocalVaultId; readonly store: FirstBindMigrationStore | null;
  readonly errorCode: string; readonly errorMessage: string;
  readonly readKey?: ((key: string) => string | null) | undefined;
  readonly writeKey?: ((key: string, value: string) => void) | undefined;
  readonly nowIso?: (() => string) | undefined;
}): Promise<void> {
  const updatedAt = input.nowIso ? input.nowIso() : new Date().toISOString();
  if (input.store) {
    for (const row of await input.store.listRuns()) {
      if (row.sourceVaultId === input.vaultId && row.phase !== "atomic_switch" && row.phase !== "completed" && row.phase !== "aborted") {
        await input.store.upsertRun({ ...row, phase: "aborted", errorCode: input.errorCode, errorMessage: input.errorMessage, updatedAt });
      }
    }
  }
  const cp = readFirstBindMigrationCheckpoint(input.readKey);
  if (cp.status === "ok" && cp.value.sourceVaultId === input.vaultId) {
    writeFirstBindMigrationCheckpoint({ ...cp.value, phase: "aborted", errorCode: input.errorCode, errorMessage: input.errorMessage, updatedAt }, input.writeKey, input.readKey);
  }
}

export interface PreflightBlockDecision {
  readonly phase: FirstBindMigrationPhase; readonly resumeFromPhase: ActiveStage;
  readonly errorCode: string; readonly errorMessage: string; readonly shouldPurgePristineSeeds?: false;
}

export function evaluatePreflightDecision(input: {
  readonly preflightState: "empty" | "pristine_seeded_only" | "has_user_content";
  readonly preflightBinding: FirstBindMigrationBindingTuple; readonly expectedBinding: FirstBindMigrationBindingTuple;
  readonly canWrite: boolean; readonly resumingCommittedRun: boolean;
  readonly existingResumeFromPhase: string | null | undefined; readonly confirmPurgePristineSeeds: boolean | undefined;
}): PreflightBlockDecision | { readonly shouldPurgePristineSeeds: boolean } {
  const preservedResumeStage: ActiveStage = input.resumingCommittedRun
    ? (normalizeActiveStage(input.existingResumeFromPhase) ?? "commit_entities")
    : "preflight";
  if (!input.canWrite) return { phase: "blocked_auth", resumeFromPhase: preservedResumeStage, errorCode: "FORBIDDEN", errorMessage: "Target account lacks write permission" };
  if (!isSameMigrationBindingTuple(input.preflightBinding, input.expectedBinding)) {
    return { phase: "blocked_auth", resumeFromPhase: preservedResumeStage, errorCode: "BINDING_TUPLE_MISMATCH", errorMessage: "Preflight binding tuple does not match expected target account" };
  }
  if (!input.resumingCommittedRun && input.preflightState === "has_user_content") {
    return { phase: "blocked_non_empty", resumeFromPhase: "preflight", errorCode: "TARGET_NON_EMPTY", errorMessage: "Target workspace already contains user content; refusing automatic merge" };
  }
  if (!input.resumingCommittedRun && input.preflightState === "pristine_seeded_only") {
    if (!input.confirmPurgePristineSeeds) {
      return { phase: "blocked_non_empty", resumeFromPhase: "preflight", errorCode: "PRISTINE_SEEDS_CONFIRM_REQUIRED", errorMessage: "Target workspace contains pristine seed content; explicit confirmation is required before purging seeds" };
    }
    return { shouldPurgePristineSeeds: true };
  }
  return { shouldPurgePristineSeeds: false };
}

export function resolveMigrationProjectStatus(raw: string | undefined): ProjectStatus | undefined {
  if (!raw) return undefined;
  if (PROJECT_STATUSES.is(raw)) return raw;
  const lower = raw.toLowerCase();
  if (lower === "active" || lower === "doing" || lower === "started") return PROJECT_STATUSES.byKey.InProgress;
  if (lower === "done" || lower === "complete") return PROJECT_STATUSES.byKey.Completed;
  return lower === "cancelled" ? PROJECT_STATUSES.byKey.Canceled : undefined;
}

function workflowStateCategoryForToken(lower: string): MigrationWorkflowState["category"] | undefined {
  if (WORKFLOW_STATE_CATEGORIES.is(lower)) return lower;
  if (lower === "todo") return WORKFLOW_STATE_CATEGORIES.byKey.Unstarted;
  if (lower === "in_progress" || lower === "in-progress" || lower === "active" || lower === "doing") return WORKFLOW_STATE_CATEGORIES.byKey.Started;
  if (lower === "done" || lower === "complete") return WORKFLOW_STATE_CATEGORIES.byKey.Completed;
  return lower === "cancelled" ? WORKFLOW_STATE_CATEGORIES.byKey.Canceled : undefined;
}

function rankWorkflowStateScope(state: MigrationWorkflowState, scope?: { readonly spaceId?: string | null | undefined; readonly projectId?: string | null | undefined }): number {
  if (!state.scopeType || state.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Workspace) return 1;
  if (scope?.projectId && state.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Project && state.scopeId === scope.projectId) return 3;
  return scope?.spaceId && state.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space && state.scopeId === scope.spaceId ? 2 : 0;
}

export function resolveMigrationWorkflowState(
  states: readonly MigrationWorkflowState[], rawStatusId: string | undefined,
  completedAt: string | undefined, canceledAt: string | undefined,
  scope?: { readonly spaceId?: string | null | undefined; readonly projectId?: string | null | undefined },
): MigrationWorkflowState | undefined {
  // Exclude foreign project/space workflow states (rank === 0) so tasks never cross-bind.
  const ordered = states.filter((s) => rankWorkflowStateScope(s, scope) > 0).sort((a, b) => rankWorkflowStateScope(b, scope) - rankWorkflowStateScope(a, scope));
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
  if (completedAt) return ordered.find((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Completed);
  return canceledAt ? ordered.find((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Canceled) : undefined;
}

export interface ReconciledTaskAssignedFields { readonly sequenceNumber: number | null; readonly taskKey: string | null; }
export interface DeferredLifecycleProgress {
  transportVersion?: number | undefined;
  syncCheckpoint?: MigrationCheckpoint | null | undefined;
  deterministicIdEntries: Array<readonly [string, string]>;
  readonly completedActions: string[]; readonly completedGuidanceSpaces: string[]; readonly completedGuidanceProjects: string[];
  readonly completedProjectDescriptions: string[]; readonly attestedDocumentIds: string[];
  readonly completedProjectTags: string[]; readonly completedOutlinePatches: string[];
  readonly boundAttachmentKeys: string[]; readonly assignedTaskFields: Record<string, ReconciledTaskAssignedFields>;
  readonly verifiedOutlineNodeCounts: Record<string, number>; readonly verifiedBlobIds: string[];
}

const readStrList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const readTupleList = (v: unknown): Array<readonly [string, string]> =>
  Array.isArray(v) ? v.filter((x): x is readonly [string, string] => Array.isArray(x) && typeof x[0] === "string" && typeof x[1] === "string").map((x) => [x[0], x[1]]) : [];

function readAssignedTaskFieldsRecord(v: unknown): Record<string, ReconciledTaskAssignedFields> {
  const out: Record<string, ReconciledTaskAssignedFields> = {};
  if (!isPlainRecord(v)) return out;
  for (const [k, e] of Object.entries(v)) {
    if (!isPlainRecord(e)) continue;
    const seq = e["sequenceNumber"]; const key = e["taskKey"];
    out[k] = {
      sequenceNumber: typeof seq === "number" && Number.isInteger(seq) && seq >= 0 ? seq : null,
      taskKey: typeof key === "string" && key.trim().length > 0 ? key : null,
    };
  }
  return out;
}

function readCountRecord(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!isPlainRecord(v)) return out;
  for (const [k, e] of Object.entries(v)) { if (typeof e === "number" && Number.isFinite(e) && e >= 0) out[k] = e; }
  return out;
}

export function readDeferredLifecycleProgress(runId: string, readKey: (key: string) => string | null = readKvString): DeferredLifecycleProgress {
  const raw = readKey(`${DEFERRED_LIFECYCLE_KV_PREFIX}${runId}`);
  if (!raw) {
    return {
      deterministicIdEntries: [], completedActions: [], completedGuidanceSpaces: [], completedGuidanceProjects: [],
      completedProjectDescriptions: [], attestedDocumentIds: [], completedProjectTags: [], completedOutlinePatches: [],
      boundAttachmentKeys: [], assignedTaskFields: {}, verifiedOutlineNodeCounts: {}, verifiedBlobIds: [],
    };
  }
  const p: unknown = JSON.parse(raw);
  if (!isPlainRecord(p)) throw new Error(`Corrupt deferred lifecycle progress for migration run "${runId}"`);
  const cpCheck = p["syncCheckpoint"] !== undefined ? validateMigrationCheckpoint(p["syncCheckpoint"]) : null;
  return {
    ...(typeof p["transportVersion"] === "number" && Number.isInteger(p["transportVersion"]) ? { transportVersion: p["transportVersion"] } : {}),
    ...(cpCheck?.ok ? { syncCheckpoint: cpCheck.checkpoint } : {}),
    deterministicIdEntries: readTupleList(p["deterministicIdEntries"]),
    completedActions: readStrList(p["completedActions"]),
    completedGuidanceSpaces: readStrList(p["completedGuidanceSpaces"]),
    completedGuidanceProjects: readStrList(p["completedGuidanceProjects"]),
    completedProjectDescriptions: readStrList(p["completedProjectDescriptions"]),
    attestedDocumentIds: readStrList(p["attestedDocumentIds"]),
    completedProjectTags: readStrList(p["completedProjectTags"]),
    completedOutlinePatches: readStrList(p["completedOutlinePatches"]),
    boundAttachmentKeys: readStrList(p["boundAttachmentKeys"]),
    assignedTaskFields: readAssignedTaskFieldsRecord(p["assignedTaskFields"]),
    verifiedOutlineNodeCounts: readCountRecord(p["verifiedOutlineNodeCounts"]),
    verifiedBlobIds: readStrList(p["verifiedBlobIds"]),
  };
}

export const readAssignedTaskFields = (runId: string, readKey: (key: string) => string | null = readKvString): Readonly<Record<string, ReconciledTaskAssignedFields>> =>
  readDeferredLifecycleProgress(runId, readKey).assignedTaskFields;
export const writeDeferredLifecycleProgress = (runId: string, progress: DeferredLifecycleProgress, writeKey: (key: string, value: string) => void = writeKvStringStrict): void =>
  writeKey(`${DEFERRED_LIFECYCLE_KV_PREFIX}${runId}`, JSON.stringify(progress));
