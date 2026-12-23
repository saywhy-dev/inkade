import { fromByteArray } from "base64-js";
import {
  AUDIT_PRINCIPAL_KINDS, CORE_ENTITY_TYPES, ENTITY_TYPE_MANIFEST_HASH, ID_PREFIXES, MIGRATION_TARGET_STATES,
  SYNC_CHANGELOG_OPS, SYNC_MAX_PROTOCOL_VERSION, SYNC_MUTATION_STATUSES, SYNC_OP_NAMES, TOKEN_PERMISSIONS,
  WORKFLOW_STATE_CATEGORIES, asWorkflowStateId, ignoreExpectedError, isPlainRecord,
  normalizeBaseUrl, sha256Hex, type DocumentId, type MigrationTargetPreflight, type OpenEntityType,
  type OutlineNodeId, type ProjectId, type SyncMutationEnvelope, type SyncMutationOp,
  type SyncPushRequest, type SyncPushResponse,
} from "@inkade/core";
import {
  SYNC_LOCAL_INBOX_SPACE_ID, buildSyncMigrationMutationId, buildSyncMutationEnvelope,
  buildSyncPushIdempotencyKey, createClientDeterministicId, packSyncPushBatches, resolveSyncPushConflictRemap,
  validateSyncPushResponseCompatibility,
} from "@inkade/core/pure";
import {
  MigrationOrchestratorError, createInitialCheckpoint, runMigrationOrchestrator,
  type MigrationCheckpointStore, type MigrationEntityRecord, type MigrationReconciliationReport,
} from "@inkade/migration-core";
import type { FetchLike, WhoAmIScopeResponse } from "@inkade/sdk";
import type { StoredSyncEntity } from "@inkade/sync-engine";
import { openFirstBindMigrationStore } from "../storage/first-bind-migration-store.ts";
import { inferLocalVaultBlobEntityType, type LocalVaultBlobEntityType, type LocalVaultBlobStore } from "../storage/local-vault-blobs.ts";
import type { LocalVaultId } from "../storage/local-vault-id.ts";
import {
  readFirstBindMigrationCheckpoint, type FirstBindMigrationBindingTuple,
  type FirstBindMigrationCheckpoint, type FirstBindMigrationPhase,
} from "../storage/local-vault-registry.ts";
import type { LocalVaultStoreHandle } from "../storage/local-vault-store.ts";
import {
  FIRST_BIND_TRANSPORT_VERSION, LEGACY_V1_CHECKPOINT_ERROR_CODE,
  detectLossyFirstBindFields, detectUnsupportedFirstBindFields, entitiesReferenceLocalInboxSpace,
  formatMigrationBlobIdempotencyKey, formatMigrationEntityIdempotencyKey, isLegacyV1MigrationCheckpoint,
  isSucceededBlobMapRow, isSucceededEntityMapRow, mapEntityKey, readAssignedTaskFields,
  readDeferredLifecycleProgress, resolveRemappedLocalInboxSpaceId, resolveTargetInboxSpaceId,
  runWithConcurrencyLimit, writeDeferredLifecycleProgress,
  type DeferredLifecycleProgress, type LossyFirstBindField, type MigrationWorkflowState, type ReconciledTaskAssignedFields,
} from "./first-bind-migration-helpers.ts";
import {
  buildDeterministicEntityIdMap, buildEntityTagAttachOps, buildFirstBindSyncMutationOps,
  buildObjectBlobBindOp, collectDeferredGuidancePlan, collectDeferredLifecycleActions,
  collectEntityTagAttachments, collectOutlineNodeDeferredPatches,
  collectProjectDescriptionPatches, collectReferencedAttachmentTargets, createHttpError,
  extractNestedId, extractTaskAssignedFields, formatAttachmentBindKey, isEntityAlreadyDeferredTrashed,
  readNonEmptyStr, runDeferredLifecycleActions,
} from "./first-bind-migration-payloads.ts";
import {
  cancelFirstBindMigration, keepLocalVaultLocalOnly, resumeFirstBindMigration, runFirstBindMigration,
  type FirstBindMigrationBackupStorage, type FirstBindMigrationDeps, type FirstBindMigrationResult,
  type MigrationEntityCounts, type MigrationPreflightResult, type MigrationPreflightState,
} from "./first-bind-migration-runner.ts";

export {
  cancelFirstBindMigration, detectLossyFirstBindFields, formatMigrationBlobIdempotencyKey,
  formatMigrationEntityIdempotencyKey, keepLocalVaultLocalOnly, readAssignedTaskFields,
  type FirstBindMigrationResult,
};
export type { LossyFirstBindField, ReconciledTaskAssignedFields };
export type { MigrationHttpError } from "./first-bind-migration-payloads.ts";

const READBACK_CONCURRENCY_LIMIT = 6;
const MAX_PULL_PAGES = 200;
const SERVER_DERIVED_WIKILINK_PREFIX = `${ID_PREFIXES.link}_w_`;

function isServerDerivedWikilinkEntity(
  record: MigrationEntityRecord,
  localEntityLinkIds: ReadonlySet<string>,
): boolean {
  return (
    record.entityType === CORE_ENTITY_TYPES.byKey.EntityLink &&
    record.id.startsWith(SERVER_DERIVED_WIKILINK_PREFIX) &&
    !localEntityLinkIds.has(record.id)
  );
}

function collectEntityLinkIds(entities: readonly StoredSyncEntity[]): Set<string> {
  return new Set(
    entities
      .filter((e) => e.entityType === CORE_ENTITY_TYPES.byKey.EntityLink)
      .map((e) => e.entityId),
  );
}
const SERVER_MANAGED_IGNORE_TYPES: readonly string[] = [
  CORE_ENTITY_TYPES.byKey.Workspace, CORE_ENTITY_TYPES.byKey.ObjectType, CORE_ENTITY_TYPES.byKey.WorkflowState,
  CORE_ENTITY_TYPES.byKey.AttachmentMeta, CORE_ENTITY_TYPES.byKey.ObjectBlob, CORE_ENTITY_TYPES.byKey.EntityTag,
  CORE_ENTITY_TYPES.byKey.EntityPropertySchema, CORE_ENTITY_TYPES.byKey.WorkspaceTag, CORE_ENTITY_TYPES.byKey.DocumentTemplate,
  CORE_ENTITY_TYPES.byKey.SavedView, CORE_ENTITY_TYPES.byKey.UserPreferences, CORE_ENTITY_TYPES.byKey.DocumentArtifact,
  CORE_ENTITY_TYPES.byKey.DocumentAsset, CORE_ENTITY_TYPES.byKey.ThreadBinding, CORE_ENTITY_TYPES.byKey.CalendarEvent,
  CORE_ENTITY_TYPES.byKey.ContextPack, CORE_ENTITY_TYPES.byKey.TaskReminder, CORE_ENTITY_TYPES.byKey.FocusSession,
];
const RESUMABLE_PHASES: ReadonlySet<FirstBindMigrationPhase> = new Set([
  "preflight", "local_backup", "upload_blobs", "commit_entities", "verify_readback",
  "atomic_switch", "paused_retryable", "blocked_non_empty", "blocked_auth",
]);

export const isFirstBindMigrationResumablePhase = (phase: FirstBindMigrationPhase): boolean => RESUMABLE_PHASES.has(phase);

export function inspectPendingFirstBindMigration(sourceVaultId?: LocalVaultId | null, readKey?: (key: string) => string | null): FirstBindMigrationCheckpoint | null {
  const ins = readFirstBindMigrationCheckpoint(readKey);
  if (ins.status !== "ok" || (sourceVaultId && ins.value.sourceVaultId !== sourceVaultId)) return null;
  return isFirstBindMigrationResumablePhase(ins.value.phase) ? ins.value : null;
}

export function buildMigrationBindingTuple(baseUrl: string, whoami: WhoAmIScopeResponse): FirstBindMigrationBindingTuple {
  let principalKey = "token:unknown";
  if (whoami.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User) principalKey = `user:${whoami.userId ?? "unknown"}`;
  else if (whoami.tokenId) principalKey = `token:${whoami.tokenId}`;
  return { targetOrigin: normalizeBaseUrl(baseUrl), serverInstanceId: whoami.serverInstanceId ?? null, workspaceId: whoami.workspaceId, principalKey };
}

function mapPreflightState(s: MigrationTargetPreflight["state"]): MigrationPreflightState {
  if (s === MIGRATION_TARGET_STATES.byKey.TrulyEmpty) return "empty";
  if (s === MIGRATION_TARGET_STATES.byKey.PristineSeededOnly) return "pristine_seeded_only";
  return "has_user_content";
}
const errorStatusOf = (err: unknown): number =>
  err && typeof err === "object" && "status" in err && typeof (err as { readonly status?: unknown }).status === "number" ? (err as { readonly status: number }).status : 502;
const SYNC_ERROR_STATUS_MAP: Readonly<Record<string, number>> = {
  UNAUTHORIZED: 401, FORBIDDEN: 403, CONFLICT: 409, VERSION_CONFLICT: 409,
  VALIDATION_ERROR: 422, UNMAPPED_WORKFLOW_STATE: 422,
};
function statusForSyncErrorCode(code: string | undefined): number {
  if (code === undefined) return 502;
  const status = SYNC_ERROR_STATUS_MAP[code];
  return typeof status === "number" ? status : 502;
}

async function parseJsonOrThrow(response: Response, path: string): Promise<unknown> {
  if (!response.ok) {
    let payload: unknown = null;
    try { payload = await response.json(); } catch (err) { ignoreExpectedError(err, "parse_invalid"); }
    const er = isPlainRecord(payload) && isPlainRecord(payload["error"]) ? payload["error"] : null;
    throw createHttpError(response.status, typeof er?.["code"] === "string" ? er["code"] : `HTTP_${response.status}`, typeof er?.["message"] === "string" ? er["message"] : `${path} failed with HTTP ${response.status}`);
  }
  try { return await response.json(); } catch (err) {
    throw createHttpError(502, "INVALID_REMOTE_RESPONSE", `${path} returned invalid JSON response: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function isWhoAmIScopeResponse(v: unknown): v is WhoAmIScopeResponse {
  if (!isPlainRecord(v) || typeof v["workspaceId"] !== "string" || !v["workspaceId"].trim() || !AUDIT_PRINCIPAL_KINDS.is(v["principalKind"])) return false;
  if ((v["tokenId"] !== null && typeof v["tokenId"] !== "string") || (v["userId"] !== null && typeof v["userId"] !== "string") || typeof v["tokenName"] !== "string") return false;
  if (v["serverInstanceId"] !== undefined && v["serverInstanceId"] !== null && typeof v["serverInstanceId"] !== "string") return false;
  return isPlainRecord(v["scope"]) && Array.isArray(v["visibleSpaces"]) && isPlainRecord(v["effectiveSummary"]) && TOKEN_PERMISSIONS.is(v["effectiveSummary"]["permission"]);
}

function isMigrationTargetPreflight(v: unknown): v is MigrationTargetPreflight {
  if (!isPlainRecord(v) || typeof v["workspaceId"] !== "string" || !v["workspaceId"].trim() || !MIGRATION_TARGET_STATES.is(v["state"]) || !Array.isArray(v["pristineSeedDocuments"])) return false;
  const nonNeg = (x: unknown): boolean => typeof x === "number" && Number.isFinite(x) && x >= 0;
  return v["pristineSeedDocuments"].every((s) => isPlainRecord(s) && typeof s["documentId"] === "string" && s["documentId"].trim().length > 0 && typeof s["seedKey"] === "string" && typeof s["seedVersion"] === "number" && Number.isFinite(s["seedVersion"]) && typeof s["title"] === "string")
    && nonNeg(v["userDocumentCount"]) && nonNeg(v["userTaskCount"]) && nonNeg(v["userProjectCount"]);
}

function requireArrayItems(json: unknown, key: string, endpointLabel: string): readonly unknown[] {
  if (!isPlainRecord(json) || !Array.isArray(json[key])) throw createHttpError(502, "INVALID_REMOTE_RESPONSE", `${endpointLabel} returned a malformed response: expected "${key}" array`);
  return json[key];
}

async function openBackupTarget(relativePath: string) {
  const fs = await import("expo-file-system");
  const parts = relativePath.split("/").filter((s) => s.length > 0 && s !== "." && s !== "..");
  if (parts.length === 0) throw new Error(`Invalid backup relative path: "${relativePath}"`);
  return { fs, parentParts: parts.slice(0, -1), createFile: () => new fs.File(fs.Paths.document, ...parts) };
}

function createDefaultBackupStorage(): FirstBindMigrationBackupStorage {
  return {
    async writeBackup(relativePath, bytes) {
      const target = await openBackupTarget(relativePath);
      if (target.parentParts.length > 0) {
        const dir = new target.fs.Directory(target.fs.Paths.document, ...target.parentParts);
        if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
      }
      await target.createFile().write(bytes);
    },
    async readBackupSha256(relativePath) {
      const file = (await openBackupTarget(relativePath)).createFile();
      return file.exists ? sha256Hex(await file.bytes()) : null;
    },
  };
}

export interface FirstBindPreflightDiagnostics { readonly lossyFields: readonly LossyFirstBindField[]; }
export interface FirstBindMigrationHttpAdapterOptions {
  readonly runId: string; readonly baseUrl: string; readonly authHeaders: Readonly<Record<string, string>>;
  readonly expectedBinding: FirstBindMigrationBindingTuple; readonly sourceVaultId: LocalVaultId;
  readonly sourceHandle: LocalVaultStoreHandle; readonly blobs: LocalVaultBlobStore;
  readonly fetchImpl?: FetchLike | undefined; readonly backupStorage?: FirstBindMigrationBackupStorage | undefined;
  readonly keepLocalOnly?: boolean | undefined; readonly confirmPurgePristineSeeds?: boolean | undefined;
  readonly readKey?: ((key: string) => string | null) | undefined; readonly writeKey?: ((key: string, value: string) => void) | undefined;
  readonly onAtomicSwitch?: ((binding: FirstBindMigrationBindingTuple) => Promise<void>) | undefined;
  readonly onPreflightObserved?: ((preflight: MigrationTargetPreflight) => void) | undefined;
  readonly onPreflightDiagnostics?: ((diagnostics: FirstBindPreflightDiagnostics) => void) | undefined;
  readonly onTaskAssignedFields?: ((entry: { readonly localTaskId: string; readonly remoteTaskId: string; readonly sequenceNumber: number | null; readonly taskKey: string | null }) => void) | undefined;
}

type RequestJsonFn = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, options?: { readonly body?: object | undefined; readonly idempotencyKey?: string | undefined }) => Promise<unknown>;

function createRequestJson(baseUrl: string, authHeaders: Readonly<Record<string, string>>, fetchImpl: FetchLike): RequestJsonFn {
  const origin = normalizeBaseUrl(baseUrl);
  return async (method, path, options) => {
    const headers: Record<string, string> = { ...authHeaders, Accept: "application/json" };
    if (options?.body !== undefined) headers["Content-Type"] = "application/json";
    if (options?.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;
    return parseJsonOrThrow(await fetchImpl(`${origin}${path}`, { method, headers, ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {}) }), path);
  };
}

export async function probeFirstBindMigrationTarget(options: { readonly baseUrl: string; readonly authHeaders: Readonly<Record<string, string>>; readonly fetchImpl?: FetchLike | undefined }) {
  const requestJson = createRequestJson(options.baseUrl, options.authHeaders, options.fetchImpl ?? globalThis.fetch);
  const rawWhoami = await requestJson("GET", "/api/v1/whoami");
  if (!isWhoAmIScopeResponse(rawWhoami)) throw createHttpError(502, "INVALID_REMOTE_RESPONSE", "/api/v1/whoami returned a malformed response payload");
  const rawPreflight = await requestJson("GET", "/api/v1/migration/target-preflight");
  if (!isMigrationTargetPreflight(rawPreflight)) throw createHttpError(502, "INVALID_REMOTE_RESPONSE", "/api/v1/migration/target-preflight returned a malformed response payload");
  const permission = rawWhoami.effectiveSummary.permission;
  return { preflight: rawPreflight, whoami: rawWhoami, binding: buildMigrationBindingTuple(options.baseUrl, rawWhoami), canWrite: permission === TOKEN_PERMISSIONS.byKey.Write || permission === TOKEN_PERMISSIONS.byKey.Admin };
}

function readOptStr(obj: Record<string, unknown>, key: string): string | null {
  const val = obj[key];
  if (typeof val === "string") return val;
  return null;
}

function parseWorkflowStateEntries(rawItems: readonly unknown[]): MigrationWorkflowState[] {
  return rawItems.map((item) => {
    if (!isPlainRecord(item) || typeof item["id"] !== "string" || !item["id"].trim() || typeof item["name"] !== "string" || !WORKFLOW_STATE_CATEGORIES.is(item["category"])) {
      throw createHttpError(502, "INVALID_REMOTE_RESPONSE", "/api/v1/workflow-states returned a malformed workflow state entry");
    }
    const scopeType = readOptStr(item, "scopeType");
    const scopeId = readOptStr(item, "scopeId");
    return { id: asWorkflowStateId(item["id"]), name: item["name"], category: item["category"], ...(scopeType !== null ? { scopeType } : {}), ...(scopeId !== null || item["scopeId"] === null ? { scopeId } : {}) };
  });
}

async function pullAllRemoteEntities(
  requestJson: RequestJsonFn,
  clientId: string,
  localEntityLinkIds: ReadonlySet<string>,
): Promise<MigrationEntityRecord[]> {
  const records: MigrationEntityRecord[] = [];
  let cursor: string | null = null;
  const seen = new Set<string>();
  for (let page = 0; page < MAX_PULL_PAGES; page += 1) {
    const json = await requestJson("POST", "/api/v1/sync/pull", {
      body: { clientId, minProtocolVersion: SYNC_MAX_PROTOCOL_VERSION, maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION, mode: "bootstrap_full", lastSyncSeq: 0, ...(cursor ? { cursor } : {}) },
    });
    for (const raw of requireArrayItems(json, "entries", "/api/v1/sync/pull")) {
      if (!isPlainRecord(raw) || raw["op"] !== SYNC_CHANGELOG_OPS.byKey.Put || typeof raw["entityType"] !== "string" || typeof raw["entityId"] !== "string") continue;
      const data = isPlainRecord(raw["data"]) ? raw["data"] : undefined;
      const record: MigrationEntityRecord = { entityType: raw["entityType"], id: raw["entityId"], data, ...(typeof data?.["slug"] === "string" ? { slug: data["slug"] } : {}) };
      if (isServerDerivedWikilinkEntity(record, localEntityLinkIds)) continue;
      records.push(record);
    }
    if (!isPlainRecord(json) || json["hasMore"] !== true) return records;
    const nextCursor = json["nextCursor"];
    if (typeof nextCursor !== "string" || !nextCursor.trim() || seen.has(nextCursor)) throw createHttpError(502, "INVALID_REMOTE_RESPONSE", "/api/v1/sync/pull returned an invalid or repeating pagination cursor");
    seen.add(nextCursor); cursor = nextCursor;
  }
  throw createHttpError(502, "SYNC_PULL_LIMIT_EXCEEDED", `/api/v1/sync/pull exceeded pagination limit (${MAX_PULL_PAGES} pages)`);
}

function toMigrationEntityRecord(entity: StoredSyncEntity): MigrationEntityRecord {
  const raw = isPlainRecord(entity.data) ? entity.data : {};
  const data = entity.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode && !readNonEmptyStr(raw, "documentId") && entity.scopeRootId ? { ...raw, documentId: entity.scopeRootId } : raw;
  let markdown: string | undefined;
  if (entity.entityType === CORE_ENTITY_TYPES.byKey.Task) markdown = readOptStr(data, "descriptionMarkdown") ?? undefined;
  else if (entity.entityType === CORE_ENTITY_TYPES.byKey.Document || entity.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
    markdown = readOptStr(data, "contentMarkdown") ?? undefined;
  }
  return { entityType: entity.entityType, id: entity.entityId, data, ...(markdown !== undefined ? { markdown } : {}), ...(typeof data["slug"] === "string" ? { slug: data["slug"] } : {}), ...(typeof data["keyPrefix"] === "string" ? { keyPrefix: data["keyPrefix"] } : {}) };
}

function unwrapOrchestratorError(err: unknown): Error {
  if (!(err instanceof MigrationOrchestratorError)) return err instanceof Error ? err : new Error(String(err));
  if (err.cause instanceof Error && "status" in err.cause && "code" in err.cause) return err.cause;
  if (err.code === "PROTOCOL_MISMATCH" || err.code === "MANIFEST_MISMATCH") return createHttpError(409, err.code, err.message);
  return createHttpError(err.code === "RECONCILIATION_MISMATCH" ? 409 : 502, err.code === "RECONCILIATION_MISMATCH" ? "READBACK_MISMATCH" : err.code, err.message);
}

function normalizePushResponse(request: SyncPushRequest, response: SyncPushResponse): SyncPushResponse {
  const byId = new Map(request.mutations.map((m) => [m.mutationId, m]));
  return {
    ...response,
    results: response.results.map((item) => {
      const first = byId.get(item.mutationId)?.op.op === SYNC_OP_NAMES.byKey.OutlineBatch ? (byId.get(item.mutationId)?.op as Extract<SyncMutationOp, { op: "outline.batch" }>).operations[0] : undefined;
      // Server reports document ID for `outline.batch`; surface created node ID to orchestrator remap/reconcile.
      return item.status === SYNC_MUTATION_STATUSES.byKey.Applied && first?.op === "create" && first.id ? { ...item, canonicalEntityId: first.id } : item;
    }),
  };
}

function extractMutationTarget(env: SyncMutationEnvelope): { readonly entityType: string; readonly sentId: string } | null {
  if (env.op.op === SYNC_OP_NAMES.byKey.OutlineBatch) return env.op.operations[0]?.op === "create" && env.op.operations[0].id ? { entityType: CORE_ENTITY_TYPES.byKey.OutlineNode, sentId: env.op.operations[0].id } : null;
  if (env.op.op === SYNC_OP_NAMES.byKey.ObjectUpsert) return { entityType: env.op.entityType, sentId: env.op.entityId };
  return env.op.op === SYNC_OP_NAMES.byKey.RelationMutate && env.op.relation === CORE_ENTITY_TYPES.byKey.EntityLink && env.op.action === "create" ? { entityType: CORE_ENTITY_TYPES.byKey.EntityLink, sentId: env.op.entityId } : null;
}

async function fetchBoundIdsForTarget(requestJson: RequestJsonFn, entityType: LocalVaultBlobEntityType, remoteEntityId: string): Promise<Set<string>> {
  const page = await requestJson("GET", `/api/v1/attachments?entityType=${encodeURIComponent(entityType)}&entityId=${encodeURIComponent(remoteEntityId)}`);
  return new Set(requireArrayItems(page, "attachments", "/api/v1/attachments").flatMap((item) => (isPlainRecord(item) && typeof item["id"] === "string" ? [item["id"]] : [])));
}

async function countVerifiedRemoteBlobs(
  requestJson: RequestJsonFn, blobsJson: unknown, localBlobs: Awaited<ReturnType<LocalVaultBlobStore["listBlobs"]>>,
  blobIdMap: ReadonlyMap<string, string>, entityIdMap: ReadonlyMap<string, string>, progress?: DeferredLifecycleProgress,
): Promise<number> {
  const globalIds = new Set(requireArrayItems(blobsJson, "attachments", "/api/v1/attachments").flatMap((item) => (isPlainRecord(item) && typeof item["id"] === "string" ? [item["id"]] : [])));
  if (localBlobs.length === 0) return globalIds.size;
  const verifiedSet = progress ? new Set(progress.verifiedBlobIds) : new Set<string>();
  const targets = new Map<string, { readonly entityType: LocalVaultBlobEntityType; readonly remoteEntityId: string }>();
  const checks: Array<{ readonly targetKey: string; readonly remoteBlobId: string }> = [];
  const verifiedUnique = new Set<string>();
  for (const r of localBlobs) {
    const remoteBlobId = blobIdMap.get(r.attachmentId);
    if (!remoteBlobId || !globalIds.has(remoteBlobId)) continue;
    if (!r.documentId) { verifiedUnique.add(remoteBlobId); continue; }
    const entityType = inferLocalVaultBlobEntityType(r.entityType, r.documentId);
    if (!entityType) continue;
    if (isEntityAlreadyDeferredTrashed(progress, entityType, r.documentId) && verifiedSet.has(r.attachmentId)) { verifiedUnique.add(remoteBlobId); continue; }
    const remoteEntityId = entityIdMap.get(mapEntityKey(entityType, r.documentId));
    if (!remoteEntityId) continue;
    const targetKey = `${entityType}:${remoteEntityId}`;
    targets.set(targetKey, { entityType, remoteEntityId });
    checks.push({ targetKey, remoteBlobId });
  }
  const boundMap = new Map(await runWithConcurrencyLimit([...targets.entries()], READBACK_CONCURRENCY_LIMIT, async ([k, t]) => [k, await fetchBoundIdsForTarget(requestJson, t.entityType, t.remoteEntityId)] as const));
  for (const c of checks) { if (boundMap.get(c.targetKey)?.has(c.remoteBlobId)) verifiedUnique.add(c.remoteBlobId); }
  return verifiedUnique.size;
}

async function runTrackedPatches<T extends { readonly localId: string }>(params: {
  readonly items: readonly T[]; readonly completedList: string[]; readonly code: string;
  readonly label: (item: T) => string; readonly exec: (item: T) => Promise<void>; readonly persist: () => void;
}): Promise<void> {
  const done = new Set(params.completedList);
  for (const item of params.items) {
    if (done.has(item.localId)) continue;
    try { await params.exec(item); } catch (err) { throw createHttpError(errorStatusOf(err), params.code, `${params.label(item)}: ${err instanceof Error ? err.message : String(err)}`); }
    done.add(item.localId); params.completedList.push(item.localId); params.persist();
  }
}

function isSyncPushResponse(value: unknown): value is SyncPushResponse {
  return isPlainRecord(value) && Array.isArray(value["results"]);
}

async function sendSyncPushBatch(requestJson: RequestJsonFn, request: SyncPushRequest, idempotencyKey: string): Promise<SyncPushResponse> {
  const raw = await requestJson("POST", "/api/v1/sync/push", { idempotencyKey, body: request });
  if (!isSyncPushResponse(raw)) throw createHttpError(502, "INVALID_REMOTE_RESPONSE", "/api/v1/sync/push returned a malformed response");
  const compat = validateSyncPushResponseCompatibility(raw);
  if (!compat.ok) throw createHttpError(409, compat.reason.toUpperCase(), compat.message);
  return raw;
}

async function executeSyncPushOps(requestJson: RequestJsonFn, runId: string, clientId: string, nextSeqRef: { value: number }, ops: readonly SyncMutationOp[], actionTag: string): Promise<void> {
  if (ops.length === 0) return;
  const nowIso = new Date().toISOString();
  const envelopes = ops.map((op, index) => {
    const seq = nextSeqRef.value; nextSeqRef.value += 1;
    const mutationId = buildSyncMigrationMutationId({ runId, entityType: op.op, entityId: `${actionTag}_${index}`, action: actionTag, batchIndex: seq });
    return buildSyncMutationEnvelope({ mutationId, clientId, clientSeq: seq, createdAt: nowIso, op });
  });
  for (const batch of packSyncPushBatches({ clientId, envelopes, validateEnvelopes: false })) {
    const key = buildSyncPushIdempotencyKey({ runId, namespace: "v2", entityType: "aux", action: actionTag, localId: batch.request.mutations[0]?.mutationId ?? String(batch.batchIndex) });
    const res = await sendSyncPushBatch(requestJson, batch.request, key);
    const failed = res.results.find((r) => r.status === SYNC_MUTATION_STATUSES.byKey.Rejected || r.status === SYNC_MUTATION_STATUSES.byKey.Conflict);
    if (failed) throw createHttpError(statusForSyncErrorCode(failed.errorCode), failed.errorCode ?? "PUSH_REJECTED", failed.errorMessage ?? `Sync push mutation ${failed.mutationId} failed (${failed.status})`);
  }
}

function countsFromState(entities: readonly MigrationEntityRecord[], blobCount: number, rec: MigrationReconciliationReport | null): MigrationEntityCounts {
  const n = (t: string): number => {
    const entry = rec?.byEntityType[t];
    if (entry) return t === CORE_ENTITY_TYPES.byKey.Space ? entry.targetAfterCount : entry.targetVerifiedCount;
    return entities.filter((e) => e.entityType === t).length;
  };
  const customObjects = rec ? Object.entries(rec.byEntityType).reduce((sum, [t, e]) => (t.startsWith("custom:") ? sum + e.targetVerifiedCount : sum), 0) : entities.filter((e) => e.entityType.startsWith("custom:")).length;
  return { spaces: n(CORE_ENTITY_TYPES.byKey.Space), documents: n(CORE_ENTITY_TYPES.byKey.Document), outlineNodes: n(CORE_ENTITY_TYPES.byKey.OutlineNode), projects: n(CORE_ENTITY_TYPES.byKey.Project), tasks: n(CORE_ENTITY_TYPES.byKey.Task), links: n(CORE_ENTITY_TYPES.byKey.EntityLink), customObjects, blobs: blobCount };
}

function createKvCheckpointStore(runId: string, clientId: string, seedEntries: readonly (readonly [string, string])[], progress: DeferredLifecycleProgress, persist: () => void): MigrationCheckpointStore {
  return {
    load: () => {
      if (progress.syncCheckpoint) return Promise.resolve(structuredClone(progress.syncCheckpoint));
      const seeded = { ...createInitialCheckpoint({ runId, clientId, mode: "merge_existing", updatedAt: new Date().toISOString() }), idMapEntries: [...seedEntries] };
      progress.syncCheckpoint = seeded; persist(); return Promise.resolve(seeded);
    },
    save: (_key, cp) => { progress.syncCheckpoint = structuredClone(cp); persist(); return Promise.resolve(); },
  };
}

function createSynthesizedInboxEntities(
  entities: readonly StoredSyncEntity[],
  detMap: Map<string, string>,
  targetInboxSpaceId: string | null,
): readonly StoredSyncEntity[] {
  if (targetInboxSpaceId || !entitiesReferenceLocalInboxSpace(entities)) return entities;
  if (!detMap.has(SYNC_LOCAL_INBOX_SPACE_ID)) {
    detMap.set(SYNC_LOCAL_INBOX_SPACE_ID, createClientDeterministicId(ID_PREFIXES.space));
  }
  if (entities.some((e) => e.entityType === CORE_ENTITY_TYPES.byKey.Space && e.entityId === SYNC_LOCAL_INBOX_SPACE_ID)) {
    return entities;
  }
  const syntheticInbox: StoredSyncEntity = {
    key: mapEntityKey(CORE_ENTITY_TYPES.byKey.Space, SYNC_LOCAL_INBOX_SPACE_ID),
    entityType: CORE_ENTITY_TYPES.byKey.Space,
    entityId: SYNC_LOCAL_INBOX_SPACE_ID,
    spaceId: null,
    scopeRootType: CORE_ENTITY_TYPES.byKey.Space,
    scopeRootId: SYNC_LOCAL_INBOX_SPACE_ID,
    syncSeq: 0,
    version: 1,
    updatedAt: new Date().toISOString(),
    data: { name: "Inbox", slug: "inbox" },
  };
  return [syntheticInbox, ...entities];
}

export async function executeFirstBindMigrationAdapter(mode: "start" | "resume", options: FirstBindMigrationHttpAdapterOptions): Promise<FirstBindMigrationResult> {
  const requestJson = createRequestJson(options.baseUrl, options.authHeaders, options.fetchImpl ?? globalThis.fetch);
  const migrationStore = await openFirstBindMigrationStore(options.sourceVaultId);
  const clientId = `fbm_${options.runId}`;
  const auxSeqRef = { value: 100_000 };
  let lastPristineSeedIds: readonly string[] = [];
  let cachedWorkflowStates: readonly MigrationWorkflowState[] | null = null;
  let cachedVisibleSpaces: readonly { readonly id: string; readonly slug?: string | null | undefined }[] = [];
  let cachedTargetInboxSpaceId: string | null | undefined = undefined;
  let cachedLocalEntities: readonly StoredSyncEntity[] | null = null;
  let lastReconciliation: MigrationReconciliationReport | null = null;
  const boundIdsByTargetCache = new Map<string, Set<string>>();
  const getServerBoundIds = async (entityType: LocalVaultBlobEntityType, remoteEntityId: string): Promise<Set<string>> => {
    const cacheKey = `${entityType}:${remoteEntityId}`;
    const cached = boundIdsByTargetCache.get(cacheKey);
    if (cached) return cached;
    const fetched = await fetchBoundIdsForTarget(requestJson, entityType, remoteEntityId);
    boundIdsByTargetCache.set(cacheKey, fetched);
    return fetched;
  };

  const ensureLocalEntities = async () => (cachedLocalEntities ??= await options.sourceHandle.stores.replicaStore.listAllEntities());
  const ensureTargetInboxSpaceId = async (localEntities: readonly StoredSyncEntity[]): Promise<string | null> => {
    if (cachedTargetInboxSpaceId !== undefined) return cachedTargetInboxSpaceId;
    if (!entitiesReferenceLocalInboxSpace(localEntities)) return (cachedTargetInboxSpaceId = null);
    const fromWhoami = resolveTargetInboxSpaceId(cachedVisibleSpaces);
    if (fromWhoami) return (cachedTargetInboxSpaceId = fromWhoami);
    const spacesJson = await requestJson("GET", "/api/v1/spaces?includeArchived=true");
    const items = requireArrayItems(spacesJson, "spaces", "/api/v1/spaces").flatMap((i) =>
      isPlainRecord(i) && typeof i["id"] === "string" ? [{ id: i["id"], slug: readOptStr(i, "slug") }] : [],
    );
    return (cachedTargetInboxSpaceId = resolveTargetInboxSpaceId(items));
  };
  const ensureWorkflowStates = async () => (cachedWorkflowStates ??= parseWorkflowStateEntries(requireArrayItems(await requestJson("GET", "/api/v1/workflow-states"), "states", "/api/v1/workflow-states")));
  const pushSyncOps = (ops: readonly SyncMutationOp[], tag: string) => executeSyncPushOps(requestJson, options.runId, clientId, auxSeqRef, ops, tag);

  try {
    const existingRun = await migrationStore.getRun(options.runId);
    const existingEntityMaps = await migrationStore.listEntityMaps(options.runId);
    const initialProgress = readDeferredLifecycleProgress(options.runId, options.readKey);
    if (isLegacyV1MigrationCheckpoint(existingRun, existingEntityMaps, initialProgress)) {
      return {
        runId: options.runId, sourceVaultId: options.sourceVaultId, phase: "paused_retryable",
        binding: existingRun?.binding ?? options.expectedBinding,
        backupZipPath: existingRun?.backupZipPath ?? undefined, backupSha256: existingRun?.backupSha256 ?? undefined,
        errorCode: LEGACY_V1_CHECKPOINT_ERROR_CODE,
        errorMessage: "Legacy unfinished v1 REST migration checkpoint cannot be resumed with Sync V4 Push; cancel and restart a fresh run (backup ZIP and frozen source vault are preserved).",
        migratedEntities: existingEntityMaps.filter(isSucceededEntityMapRow).length,
        migratedBlobs: (await migrationStore.listBlobMaps(options.runId)).filter(isSucceededBlobMapRow).length,
      };
    }
    if (initialProgress.transportVersion !== FIRST_BIND_TRANSPORT_VERSION) {
      initialProgress.transportVersion = FIRST_BIND_TRANSPORT_VERSION;
      writeDeferredLifecycleProgress(options.runId, initialProgress, options.writeKey);
    }

    const deps: FirstBindMigrationDeps = {
      runId: options.runId, sourceVaultId: options.sourceVaultId, sourceHandle: options.sourceHandle,
      blobs: options.blobs, migrationStore, backupStorage: options.backupStorage ?? createDefaultBackupStorage(),
      expectedBinding: options.expectedBinding, keepLocalOnly: options.keepLocalOnly,
      confirmPurgePristineSeeds: options.confirmPurgePristineSeeds, readKey: options.readKey, writeKey: options.writeKey,
      onAtomicSwitch: options.onAtomicSwitch,
      preflight: async (): Promise<MigrationPreflightResult> => {
        const probe = await probeFirstBindMigrationTarget({ baseUrl: options.baseUrl, authHeaders: options.authHeaders, fetchImpl: options.fetchImpl });
        options.onPreflightObserved?.(probe.preflight);
        cachedVisibleSpaces = probe.whoami.visibleSpaces;
        lastPristineSeedIds = probe.preflight.pristineSeedDocuments.map((d) => d.documentId);
        const localEntities = await ensureLocalEntities();
        const unsupported = detectUnsupportedFirstBindFields(localEntities);
        if (unsupported.length > 0) {
          throw createHttpError(422, "UNSUPPORTED_FIELD_MIGRATION", `First-bind migration blocked: ${unsupported.length} unsupported non-default field(s) detected (${unsupported.slice(0, 8).map((i) => `${i.entityType}:${i.entityId}:${i.field}`).join(", ")})`);
        }
        const lossyFields = detectLossyFirstBindFields(localEntities);
        options.onPreflightDiagnostics?.({ lossyFields });
        if (lossyFields.length > 0 && !options.onPreflightDiagnostics) console.warn(`[first-bind-migration] ${lossyFields.length} local field(s) cannot be preserved verbatim`);
        return { state: mapPreflightState(probe.preflight.state), binding: probe.binding, canWrite: probe.canWrite };
      },
      purgePristineSeeds: async () => {
        if (lastPristineSeedIds.length > 0) await requestJson("POST", "/api/v1/migration/pristine-seeds/purge", { body: { documentIds: lastPristineSeedIds } });
      },
      uploadBlob: async (input) => ({
        remoteBlobId: extractNestedId(await requestJson("POST", "/api/v1/attachments", { idempotencyKey: input.idempotencyKey, body: { filename: input.filename, mimeType: input.mimeType, sha256: input.sha256, contentBase64: fromByteArray(input.bytes) } }), "attachment"),
      }),
      bindBlob: async (input) => {
        const progress = readDeferredLifecycleProgress(options.runId, options.readKey);
        const bindKey = formatAttachmentBindKey(input.entityType, input.remoteEntityId, input.remoteBlobId);
        if (progress.boundAttachmentKeys.includes(bindKey)) return;
        const serverBound = await getServerBoundIds(input.entityType, input.remoteEntityId);
        if (!serverBound.has(input.remoteBlobId)) {
          await pushSyncOps([buildObjectBlobBindOp({ key: bindKey, entityType: input.entityType, localEntityId: input.localEntityId, remoteEntityId: input.remoteEntityId, localBlobId: input.localBlobId, remoteBlobId: input.remoteBlobId })], `bind_${input.localBlobId}`);
          serverBound.add(input.remoteBlobId);
        }
        progress.boundAttachmentKeys.push(bindKey);
        writeDeferredLifecycleProgress(options.runId, progress, options.writeKey);
      },
      commitAllEntities: async ({ entities, blobIdMap, entityIdMap }) => {
        const progress = readDeferredLifecycleProgress(options.runId, options.readKey);
        const persist = () => writeDeferredLifecycleProgress(options.runId, progress, options.writeKey);
        progress.transportVersion = FIRST_BIND_TRANSPORT_VERSION;
        const detMap = buildDeterministicEntityIdMap(entities, progress.deterministicIdEntries);
        const targetInboxSpaceId = await ensureTargetInboxSpaceId(entities);
        const effectiveEntities = createSynthesizedInboxEntities(entities, detMap, targetInboxSpaceId);
        progress.deterministicIdEntries = [...detMap.entries()]; persist();
        const workflowStates = effectiveEntities.some((e) => e.entityType === CORE_ENTITY_TYPES.byKey.Task) ? await ensureWorkflowStates() : [];
        const seedEntries = new Map<string, string>(detMap);
        for (const [lb, rb] of blobIdMap) seedEntries.set(lb, rb);
        if (targetInboxSpaceId) seedEntries.set(SYNC_LOCAL_INBOX_SPACE_ID, targetInboxSpaceId);
        for (const [tk, rid] of entityIdMap) { const sep = tk.indexOf(":"); if (sep > 0) seedEntries.set(tk.slice(sep + 1), rid); }
        const bySentKey = new Map<string, StoredSyncEntity>();
        const localByKey = new Map<string, StoredSyncEntity>();
        const persistedKeys = new Set<string>(entityIdMap.keys());
        for (const e of effectiveEntities) {
          const k = mapEntityKey(e.entityType, e.entityId);
          localByKey.set(k, e); bySentKey.set(k, e);
          const det = detMap.get(e.entityId); if (det) bySentKey.set(mapEntityKey(e.entityType, det), e);
        }
        const sourceTypes = new Set<string>(effectiveEntities.map((e) => e.entityType));
        const ignoreEntityTypes = new Set(SERVER_MANAGED_IGNORE_TYPES.filter((t) => !sourceTypes.has(t)));
        const localEntityLinkIds = collectEntityLinkIds(effectiveEntities);
        let result;
        try {
          result = await runMigrationOrchestrator({
            mode: "merge_existing", runId: options.runId, clientId, ignoreEntityTypes,
            checkpointStore: createKvCheckpointStore(options.runId, clientId, [...seedEntries.entries()], progress, persist),
            source: {
              listEntities: () => Promise.resolve(effectiveEntities.map(toMigrationEntityRecord)),
              buildMutationOps: (record, context) => {
                const entity = localByKey.get(mapEntityKey(record.entityType, record.id));
                return entity ? buildFirstBindSyncMutationOps({ entity, context, blobIdMap, workflowStates, targetInboxSpaceId }) : null;
              },
            },
            target: {
              getPreflightInfo: () => Promise.resolve({ targetWorkspaceId: options.expectedBinding.workspaceId, protocolVersion: SYNC_MAX_PROTOCOL_VERSION, entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH, canWrite: true, userDocumentCount: 0, userTaskCount: 0, userProjectCount: 0 }),
              listEntities: () => pullAllRemoteEntities(requestJson, clientId, localEntityLinkIds),
              pushBatch: async (request, ctx) => {
                const rawRes = await sendSyncPushBatch(requestJson, request, ctx.idempotencyKey);
                const normRes = normalizePushResponse(request, rawRes);
                const rawById = new Map(rawRes.results.map((r) => [r.mutationId, r]));
                const normById = new Map(normRes.results.map((r) => [r.mutationId, r]));
                for (const env of request.mutations) {
                  const rawItem = rawById.get(env.mutationId); const normItem = normById.get(env.mutationId);
                  if (!rawItem || !normItem) continue;
                  if (rawItem.status === SYNC_MUTATION_STATUSES.byKey.Rejected || rawItem.status === SYNC_MUTATION_STATUSES.byKey.Conflict) {
                    throw createHttpError(statusForSyncErrorCode(rawItem.errorCode), rawItem.errorCode ?? "PUSH_REJECTED", rawItem.errorMessage ?? `Mutation ${env.mutationId} failed (${rawItem.status})`);
                  }
                  const target = extractMutationTarget(env);
                  const localEntity = target ? bySentKey.get(mapEntityKey(target.entityType, target.sentId)) : undefined;
                  if (!target || !localEntity) continue;
                  const resolvedId = resolveSyncPushConflictRemap({ entityType: target.entityType as OpenEntityType, localEntityId: target.sentId, canonicalEntityId: normItem.canonicalEntityId, pushStatus: normItem.status }).resolvedEntityId;
                  await migrationStore.upsertEntityMap({ runId: options.runId, entityType: target.entityType, localId: localEntity.entityId, remoteId: resolvedId, idempotencyKey: buildSyncPushIdempotencyKey({ runId: options.runId, namespace: "v2", entityType: target.entityType, localId: localEntity.entityId }), status: "committed" });
                  persistedKeys.add(mapEntityKey(target.entityType, localEntity.entityId));
                  if (env.op.op === SYNC_OP_NAMES.byKey.ObjectUpsert && isPlainRecord(env.op.payload) && target.entityType === CORE_ENTITY_TYPES.byKey.Task) {
                    const assigned = extractTaskAssignedFields(rawItem);
                    if (assigned) { progress.assignedTaskFields[localEntity.entityId] = assigned; persist(); options.onTaskAssignedFields?.({ localTaskId: localEntity.entityId, remoteTaskId: resolvedId, ...assigned }); }
                  }
                }
                return normRes;
              },
            },
          });
        } catch (err) { throw unwrapOrchestratorError(err); }
        lastReconciliation = result.reconciliation;
        auxSeqRef.value = Math.max(auxSeqRef.value, result.checkpoint.nextClientSeq + 1);
        const mappedOut = new Map<string, string>(entityIdMap);
        for (const e of effectiveEntities) {
          const k = mapEntityKey(e.entityType, e.entityId);
          const resolved = resolveSyncPushConflictRemap({ entityType: e.entityType, localEntityId: e.entityId, idMap: result.idMap, targetInboxSpaceId: targetInboxSpaceId ?? undefined, localInboxSpaceId: SYNC_LOCAL_INBOX_SPACE_ID }).resolvedEntityId;
          mappedOut.set(k, resolved);
          if (!persistedKeys.has(k)) {
            await migrationStore.upsertEntityMap({ runId: options.runId, entityType: e.entityType, localId: e.entityId, remoteId: resolved, idempotencyKey: buildSyncPushIdempotencyKey({ runId: options.runId, namespace: "v2", entityType: e.entityType, localId: e.entityId }), status: "committed" });
          }
        }
        return { entityIdMap: mappedOut, committedCount: mappedOut.size };
      },
      applyDeferredLifecycle: async (input) => {
        const targetInboxSpaceId = await ensureTargetInboxSpaceId(input.entities);
        const effectiveIdMap = new Map(input.entityIdMap);
        const remappedInbox = resolveRemappedLocalInboxSpaceId(targetInboxSpaceId);
        if (remappedInbox && !effectiveIdMap.has(mapEntityKey(CORE_ENTITY_TYPES.byKey.Space, SYNC_LOCAL_INBOX_SPACE_ID))) {
          effectiveIdMap.set(mapEntityKey(CORE_ENTITY_TYPES.byKey.Space, SYNC_LOCAL_INBOX_SPACE_ID), remappedInbox);
        }
        const progress = readDeferredLifecycleProgress(options.runId, options.readKey);
        const persist = () => writeDeferredLifecycleProgress(options.runId, progress, options.writeKey);
        const boundSet = new Set(progress.boundAttachmentKeys);
        const opsToBind: SyncMutationOp[] = []; const newBindKeys: string[] = [];
        for (const target of collectReferencedAttachmentTargets(input.entities, input.blobIdMap, effectiveIdMap)) {
          if (boundSet.has(target.key)) continue;
          const serverBound = await getServerBoundIds(target.entityType, target.remoteEntityId);
          if (!serverBound.has(target.remoteBlobId)) { opsToBind.push(buildObjectBlobBindOp(target)); serverBound.add(target.remoteBlobId); }
          boundSet.add(target.key); newBindKeys.push(target.key);
        }
        if (opsToBind.length > 0) await pushSyncOps(opsToBind, "bind_refs");
        if (newBindKeys.length > 0) { progress.boundAttachmentKeys.push(...newBindKeys); persist(); }
        await runTrackedPatches({ items: collectProjectDescriptionPatches(input.entities, effectiveIdMap), completedList: progress.completedProjectDescriptions, code: "PROJECT_DESCRIPTION_PATCH_FAILED", label: (p) => `Failed to patch project "${p.localId}" descriptionDocId`, exec: (p) => pushSyncOps([{ op: SYNC_OP_NAMES.byKey.ObjectPatch, entityType: CORE_ENTITY_TYPES.byKey.Project, entityId: p.remoteId as ProjectId, patch: { descriptionDocId: p.descriptionDocId as DocumentId } }], `prj_desc_${p.localId}`), persist });
        await runTrackedPatches({ items: collectOutlineNodeDeferredPatches(input.entities, effectiveIdMap), completedList: progress.completedOutlinePatches, code: "OUTLINE_NODE_PATCH_FAILED", label: (p) => `Failed to patch outline node "${p.localId}"`, exec: (p) => pushSyncOps([{ op: SYNC_OP_NAMES.byKey.OutlineBatch, entityId: p.remoteDocId as DocumentId, operations: [{ op: "update", nodeId: p.remoteId as OutlineNodeId, ...p.body }] }], `outline_${p.localId}`), persist });
        await runTrackedPatches({ items: collectEntityTagAttachments(input.entities, effectiveIdMap), completedList: progress.completedProjectTags, code: "PROJECT_TAGS_PATCH_FAILED", label: (p) => `Failed to write tags for ${p.targetType} "${p.localId}"`, exec: (p) => pushSyncOps(buildEntityTagAttachOps(p.targetType, p.remoteId, p.tags), `tags_${p.localId}`), persist });
        const guidancePlan = collectDeferredGuidancePlan(input.entities, effectiveIdMap);
        await runTrackedPatches({ items: guidancePlan.docTargetsToAttest, completedList: progress.attestedDocumentIds, code: "DOCUMENT_ATTEST_FAILED", label: (d) => `Failed to attest document "${d.localId}"`, exec: async (d) => { await requestJson("POST", `/api/v1/documents/${encodeURIComponent(d.remoteId)}/attest`, { body: {} }); }, persist });
        await runTrackedPatches({ items: guidancePlan.spacePatches, completedList: progress.completedGuidanceSpaces, code: "SPACE_GUIDANCE_PATCH_FAILED", label: (s) => `Failed to patch space "${s.localId}" guidanceDocId`, exec: async (s) => { await requestJson("PATCH", `/api/v1/spaces/${encodeURIComponent(s.remoteId)}`, { body: { guidanceDocId: s.guidanceDocId } }); }, persist });
        await runTrackedPatches({ items: guidancePlan.projectPatches, completedList: progress.completedGuidanceProjects, code: "PROJECT_GUIDANCE_PATCH_FAILED", label: (p) => `Failed to patch project "${p.localId}" guidanceDocId`, exec: async (p) => { await requestJson("PATCH", `/api/v1/projects/${encodeURIComponent(p.remoteId)}`, { body: { guidanceDocId: p.guidanceDocId } }); }, persist });
        const actions = collectDeferredLifecycleActions(input.entities, effectiveIdMap, remappedInbox ? new Set([SYNC_LOCAL_INBOX_SPACE_ID]) : undefined);
        if (actions.length === 0) return;
        await runDeferredLifecycleActions({
          requestJson, pushSyncOps, actions, localEntities: input.entities, localBlobs: await options.blobs.listBlobs(),
          blobIdMap: input.blobIdMap, progress, fetchBoundIds: (t, id) => fetchBoundIdsForTarget(requestJson, t, id),
          countNodes: (json) => (isPlainRecord(json) && Array.isArray(json["nodes"]) ? json["nodes"].length : 0),
          inferEntityType: inferLocalVaultBlobEntityType, persist,
        });
      },
      readbackCounts: async (): Promise<MigrationEntityCounts> => {
        const [localBlobs, mappings, blobMaps, attachments] = await Promise.all([
          options.blobs.listBlobs(), migrationStore.listEntityMaps(options.runId),
          migrationStore.listBlobMaps(options.runId), requestJson("GET", "/api/v1/attachments"),
        ]);
        const entityIdMap = new Map(mappings.filter(isSucceededEntityMapRow).map((r) => [mapEntityKey(r.entityType, r.localId), r.remoteId]));
        const blobIdMap = new Map(blobMaps.flatMap((r) => (isSucceededBlobMapRow(r) && r.remoteBlobId ? [[r.localBlobId, r.remoteBlobId] as const] : [])));
        const blobCount = await countVerifiedRemoteBlobs(requestJson, attachments, localBlobs, blobIdMap, entityIdMap, readDeferredLifecycleProgress(options.runId, options.readKey));
        const remoteEntities = lastReconciliation
          ? []
          : await pullAllRemoteEntities(requestJson, clientId, collectEntityLinkIds(await ensureLocalEntities()));
        return countsFromState(remoteEntities, blobCount, lastReconciliation);
      },
    };
    return mode === "resume" ? await resumeFirstBindMigration(deps) : await runFirstBindMigration(deps);
  } finally {
    await migrationStore.close();
  }
}
