import { fromByteArray } from "base64-js";
import {
  asWorkflowStateId,
  AUDIT_PRINCIPAL_KINDS,
  CORE_ENTITY_TYPES,
  ignoreExpectedError,
  isPlainRecord,
  MIGRATION_TARGET_STATES,
  normalizeBaseUrl,
  sha256Hex,
  TOKEN_PERMISSIONS,
  WORKFLOW_STATE_CATEGORIES,
  type MigrationTargetPreflight,
} from "@inkade/core";
import type { FetchLike, WhoAmIScopeResponse } from "@inkade/sdk";
import type { StoredSyncEntity } from "@inkade/sync-engine";
import { openFirstBindMigrationStore } from "../storage/first-bind-migration-store.ts";
import {
  inferLocalVaultBlobEntityType,
  type LocalVaultBlobEntityType,
  type LocalVaultBlobStore,
} from "../storage/local-vault-blobs.ts";
import type { LocalVaultId } from "../storage/local-vault-id.ts";
import {
  readFirstBindMigrationCheckpoint,
  type FirstBindMigrationBindingTuple,
  type FirstBindMigrationCheckpoint,
  type FirstBindMigrationPhase,
} from "../storage/local-vault-registry.ts";
import type { LocalVaultStoreHandle } from "../storage/local-vault-store.ts";
import {
  detectLossyFirstBindFields,
  detectUnsupportedFirstBindFields,
  formatMigrationBlobIdempotencyKey,
  formatMigrationEntityIdempotencyKey,
  isSucceededBlobMapRow,
  isSucceededEntityMapRow,
  readDeferredLifecycleProgress,
  runWithConcurrencyLimit,
  writeDeferredLifecycleProgress,
  type DeferredLifecycleProgress,
  type LossyFirstBindField,
  type MigrationWorkflowState,
} from "./first-bind-migration-helpers.ts";
import {
  collectDeferredLifecycleActions,
  createHttpError,
  extractNestedId,
  isEntityAlreadyDeferredTrashed,
  mapEntityIdOrThrow,
  readNonEmptyStr,
  resolveCommitRequest,
  runDeferredLifecycleActions,
  type CommitPostCreateAction,
} from "./first-bind-migration-payloads.ts";
import {
  cancelFirstBindMigration,
  keepLocalVaultLocalOnly,
  resumeFirstBindMigration,
  runFirstBindMigration,
  type FirstBindMigrationBackupStorage,
  type FirstBindMigrationDeps,
  type FirstBindMigrationResult,
  type MigrationEntityCounts,
  type MigrationPreflightResult,
  type MigrationPreflightState,
} from "./first-bind-migration-runner.ts";

export {
  cancelFirstBindMigration,
  detectLossyFirstBindFields,
  formatMigrationBlobIdempotencyKey,
  formatMigrationEntityIdempotencyKey,
  keepLocalVaultLocalOnly,
  type FirstBindMigrationResult,
};
export type { LossyFirstBindField };
export type { MigrationHttpError } from "./first-bind-migration-payloads.ts";

const READBACK_CONCURRENCY_LIMIT = 6;
const ENTITY_LINK_PAGE_LIMIT = 500;
const OBJECT_READBACK_PAGE_LIMIT = 500;
const MAX_OBJECT_READBACK_PAGES = 50;

export function isFirstBindMigrationResumablePhase(phase: FirstBindMigrationPhase): boolean {
  return (
    phase === "preflight" ||
    phase === "local_backup" ||
    phase === "upload_blobs" ||
    phase === "commit_entities" ||
    phase === "verify_readback" ||
    phase === "atomic_switch" ||
    phase === "paused_retryable" ||
    phase === "blocked_non_empty" ||
    phase === "blocked_auth"
  );
}

export function inspectPendingFirstBindMigration(
  sourceVaultId?: LocalVaultId | null,
  readKey?: (key: string) => string | null,
): FirstBindMigrationCheckpoint | null {
  const inspection = readFirstBindMigrationCheckpoint(readKey);
  if (inspection.status !== "ok") return null;
  if (sourceVaultId && inspection.value.sourceVaultId !== sourceVaultId) return null;
  if (!isFirstBindMigrationResumablePhase(inspection.value.phase)) return null;
  return inspection.value;
}

export function buildMigrationBindingTuple(
  baseUrl: string,
  whoami: WhoAmIScopeResponse,
): FirstBindMigrationBindingTuple {
  let principalKey = "token:unknown";
  if (whoami.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User) {
    principalKey = `user:${whoami.userId ?? "unknown"}`;
  } else if (whoami.tokenId) {
    principalKey = `token:${whoami.tokenId}`;
  }
  return {
    targetOrigin: normalizeBaseUrl(baseUrl),
    serverInstanceId: whoami.serverInstanceId ?? null,
    workspaceId: whoami.workspaceId,
    principalKey,
  };
}

function mapPreflightState(state: MigrationTargetPreflight["state"]): MigrationPreflightState {
  if (state === MIGRATION_TARGET_STATES.byKey.TrulyEmpty) return "empty";
  if (state === MIGRATION_TARGET_STATES.byKey.PristineSeededOnly) return "pristine_seeded_only";
  return "has_user_content";
}

async function parseJsonOrThrow(response: Response, path: string): Promise<unknown> {
  if (!response.ok) {
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch (err) {
      ignoreExpectedError(err, "parse_invalid");
      payload = null;
    }
    const errRecord = isPlainRecord(payload) && isPlainRecord(payload["error"]) ? payload["error"] : null;
    const code = errRecord && typeof errRecord["code"] === "string" ? errRecord["code"] : `HTTP_${response.status}`;
    const message =
      errRecord && typeof errRecord["message"] === "string"
        ? errRecord["message"]
        : `${path} failed with HTTP ${response.status}`;
    throw createHttpError(response.status, code, message);
  }
  try {
    return await response.json();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw createHttpError(
      502,
      "INVALID_REMOTE_RESPONSE",
      `${path} returned invalid JSON response: ${detail}`,
    );
  }
}

function isWhoAmIScopeResponse(value: unknown): value is WhoAmIScopeResponse {
  if (!isPlainRecord(value)) return false;
  if (typeof value["workspaceId"] !== "string" || !value["workspaceId"].trim()) return false;
  if (!AUDIT_PRINCIPAL_KINDS.is(value["principalKind"])) return false;
  if (value["tokenId"] !== null && typeof value["tokenId"] !== "string") return false;
  if (value["userId"] !== null && typeof value["userId"] !== "string") return false;
  if (typeof value["tokenName"] !== "string") return false;
  const serverInstanceId = value["serverInstanceId"];
  if (serverInstanceId !== undefined && serverInstanceId !== null && typeof serverInstanceId !== "string") {
    return false;
  }
  if (!isPlainRecord(value["scope"]) || !Array.isArray(value["visibleSpaces"])) return false;
  const summary = value["effectiveSummary"];
  if (!isPlainRecord(summary) || !TOKEN_PERMISSIONS.is(summary["permission"])) return false;
  return true;
}

function isPristineSeedDoc(value: unknown): boolean {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value["documentId"] === "string" &&
    value["documentId"].trim().length > 0 &&
    typeof value["seedKey"] === "string" &&
    typeof value["seedVersion"] === "number" &&
    Number.isFinite(value["seedVersion"]) &&
    typeof value["title"] === "string"
  );
}

function isNonNegativeFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isMigrationTargetPreflight(value: unknown): value is MigrationTargetPreflight {
  if (!isPlainRecord(value)) return false;
  if (typeof value["workspaceId"] !== "string" || !value["workspaceId"].trim()) return false;
  if (!MIGRATION_TARGET_STATES.is(value["state"])) return false;
  const seeds = value["pristineSeedDocuments"];
  if (!Array.isArray(seeds) || !seeds.every(isPristineSeedDoc)) return false;
  return (
    isNonNegativeFiniteNumber(value["userDocumentCount"]) &&
    isNonNegativeFiniteNumber(value["userTaskCount"]) &&
    isNonNegativeFiniteNumber(value["userProjectCount"])
  );
}

function requireArrayItems(json: unknown, key: string, endpointLabel: string): readonly unknown[] {
  if (!isPlainRecord(json) || !Array.isArray(json[key])) {
    throw createHttpError(
      502,
      "INVALID_REMOTE_RESPONSE",
      `${endpointLabel} returned a malformed response: expected "${key}" array`,
    );
  }
  return json[key];
}

function countListItems(json: unknown, key: string): number {
  if (!isPlainRecord(json)) return 0;
  if (typeof json["total"] === "number") return json["total"];
  const list = json[key];
  return Array.isArray(list) ? list.length : 0;
}

async function openDocumentBackupTarget(relativePath: string) {
  const fs = await import("expo-file-system");
  const parts = relativePath
    .split("/")
    .filter((seg) => seg.length > 0 && seg !== "." && seg !== "..");
  if (parts.length === 0) {
    throw new Error(`Invalid backup relative path: "${relativePath}"`);
  }
  const parentParts = parts.slice(0, -1);
  return {
    fs,
    parts,
    parentParts,
    createFile: () => new fs.File(fs.Paths.document, ...parts),
  };
}

function createDefaultBackupStorage(): FirstBindMigrationBackupStorage {
  return {
    async writeBackup(relativePath, bytes) {
      const target = await openDocumentBackupTarget(relativePath);
      if (target.parentParts.length > 0) {
        const dir = new target.fs.Directory(target.fs.Paths.document, ...target.parentParts);
        if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
      }
      await target.createFile().write(bytes);
    },
    async readBackupSha256(relativePath) {
      const target = await openDocumentBackupTarget(relativePath);
      const file = target.createFile();
      if (!file.exists) return null;
      return sha256Hex(await file.bytes());
    },
  };
}

export interface FirstBindPreflightDiagnostics {
  readonly lossyFields: readonly LossyFirstBindField[];
}

export interface FirstBindMigrationHttpAdapterOptions {
  readonly runId: string;
  readonly baseUrl: string;
  readonly authHeaders: Readonly<Record<string, string>>;
  readonly expectedBinding: FirstBindMigrationBindingTuple;
  readonly sourceVaultId: LocalVaultId;
  readonly sourceHandle: LocalVaultStoreHandle;
  readonly blobs: LocalVaultBlobStore;
  readonly fetchImpl?: FetchLike | undefined;
  readonly backupStorage?: FirstBindMigrationBackupStorage | undefined;
  readonly keepLocalOnly?: boolean | undefined;
  readonly confirmPurgePristineSeeds?: boolean | undefined;
  readonly readKey?: ((key: string) => string | null) | undefined;
  readonly writeKey?: ((key: string, value: string) => void) | undefined;
  readonly onAtomicSwitch?: ((binding: FirstBindMigrationBindingTuple) => Promise<void>) | undefined;
  readonly onPreflightObserved?: ((preflight: MigrationTargetPreflight) => void) | undefined;
  readonly onPreflightDiagnostics?:
    | ((diagnostics: FirstBindPreflightDiagnostics) => void)
    | undefined;
}

type RequestJsonFn = (
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  options?: {
    readonly body?: Record<string, unknown> | undefined;
    readonly idempotencyKey?: string | undefined;
  },
) => Promise<unknown>;

function createHttpHelpers(
  baseUrl: string,
  authHeaders: Readonly<Record<string, string>>,
  fetchImpl: FetchLike,
): { readonly requestJson: RequestJsonFn } {
  const origin = normalizeBaseUrl(baseUrl);
  const requestJson: RequestJsonFn = async (method, path, options) => {
    const headers: Record<string, string> = {
      ...authHeaders,
      Accept: "application/json",
    };
    if (options?.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (options?.idempotencyKey) {
      headers["Idempotency-Key"] = options.idempotencyKey;
    }
    const response = await fetchImpl(`${origin}${path}`, {
      method,
      headers,
      ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });
    return parseJsonOrThrow(response, path);
  };
  return { requestJson };
}

export async function probeFirstBindMigrationTarget(options: {
  readonly baseUrl: string;
  readonly authHeaders: Readonly<Record<string, string>>;
  readonly fetchImpl?: FetchLike | undefined;
}): Promise<{
  readonly preflight: MigrationTargetPreflight;
  readonly whoami: WhoAmIScopeResponse;
  readonly binding: FirstBindMigrationBindingTuple;
  readonly canWrite: boolean;
}> {
  const { requestJson } = createHttpHelpers(
    options.baseUrl,
    options.authHeaders,
    options.fetchImpl ?? globalThis.fetch,
  );
  const rawWhoami = await requestJson("GET", "/api/v1/whoami");
  if (!isWhoAmIScopeResponse(rawWhoami)) {
    throw createHttpError(
      502,
      "INVALID_REMOTE_RESPONSE",
      "/api/v1/whoami returned a malformed response payload",
    );
  }
  const rawPreflight = await requestJson("GET", "/api/v1/migration/target-preflight");
  if (!isMigrationTargetPreflight(rawPreflight)) {
    throw createHttpError(
      502,
      "INVALID_REMOTE_RESPONSE",
      "/api/v1/migration/target-preflight returned a malformed response payload",
    );
  }
  const permission = rawWhoami.effectiveSummary.permission;
  const canWrite =
    permission === TOKEN_PERMISSIONS.byKey.Write ||
    permission === TOKEN_PERMISSIONS.byKey.Admin;
  return {
    preflight: rawPreflight,
    whoami: rawWhoami,
    binding: buildMigrationBindingTuple(options.baseUrl, rawWhoami),
    canWrite,
  };
}

async function countRemoteEntityLinks(
  requestJson: RequestJsonFn,
  initialLinksJson: unknown,
  localEntities: readonly StoredSyncEntity[],
  entityIdMap: ReadonlyMap<string, string>,
): Promise<number> {
  const initialItems = requireArrayItems(initialLinksJson, "links", "/api/v1/entity-links");
  if (initialItems.length < ENTITY_LINK_PAGE_LIMIT) {
    return countListItems(initialLinksJson, "links");
  }
  const docType = CORE_ENTITY_TYPES.byKey.Document;
  const sources: Array<{ readonly srcType: string; readonly remoteSrcId: string }> = [];
  const queriedSources = new Set<string>();
  for (const entity of localEntities) {
    if (entity.entityType !== CORE_ENTITY_TYPES.byKey.EntityLink) continue;
    const data = isPlainRecord(entity.data) ? entity.data : {};
    const srcType = readNonEmptyStr(data, "srcType") ?? docType;
    const localSrcId = readNonEmptyStr(data, "srcId");
    if (!localSrcId) continue;
    const remoteSrcId = entityIdMap.get(`${srcType}:${localSrcId}`);
    if (!remoteSrcId) continue;
    const sourceKey = `${srcType}:${remoteSrcId}`;
    if (queriedSources.has(sourceKey)) continue;
    queriedSources.add(sourceKey);
    sources.push({ srcType, remoteSrcId });
  }
  const pages = await runWithConcurrencyLimit(
    sources,
    READBACK_CONCURRENCY_LIMIT,
    async ({ srcType, remoteSrcId }) => {
      const page = await requestJson(
        "GET",
        `/api/v1/entity-links?srcType=${encodeURIComponent(srcType)}&srcId=${encodeURIComponent(remoteSrcId)}&limit=${ENTITY_LINK_PAGE_LIMIT}`,
      );
      const items = requireArrayItems(page, "links", "/api/v1/entity-links");
      if (items.length >= ENTITY_LINK_PAGE_LIMIT) {
        throw createHttpError(
          502,
          "LINK_READBACK_LIMIT_EXCEEDED",
          `Entity links for source "${srcType}:${remoteSrcId}" reached page limit (${ENTITY_LINK_PAGE_LIMIT}); refusing truncated readback`,
        );
      }
      return items;
    },
  );
  const seenLinkIds = new Set<string>();
  for (const items of pages) {
    for (const item of items) {
      if (isPlainRecord(item) && typeof item["id"] === "string") {
        seenLinkIds.add(item["id"]);
      }
    }
  }
  return seenLinkIds.size;
}

async function countRemoteCustomObjects(
  requestJson: RequestJsonFn,
  initialObjectsJson: unknown,
): Promise<number> {
  const initialItems = requireArrayItems(initialObjectsJson, "objects", "/api/v1/objects");
  if (!isPlainRecord(initialObjectsJson)) return initialItems.length;
  if (typeof initialObjectsJson["total"] === "number") return initialObjectsJson["total"];
  let cursor = initialObjectsJson["nextCursor"];
  if (cursor === null || cursor === undefined) return initialItems.length;

  let total = 0;
  const seenCursors = new Set<string>();
  let pageCursor: string | undefined;
  for (let pageIndex = 0; pageIndex < MAX_OBJECT_READBACK_PAGES; pageIndex += 1) {
    const query = pageCursor
      ? `/api/v1/objects?limit=${OBJECT_READBACK_PAGE_LIMIT}&includeTrashed=true&cursor=${encodeURIComponent(pageCursor)}`
      : `/api/v1/objects?limit=${OBJECT_READBACK_PAGE_LIMIT}&includeTrashed=true`;
    const page = await requestJson("GET", query);
    const items = requireArrayItems(page, "objects", "/api/v1/objects");
    total += items.length;
    if (!isPlainRecord(page) || page["nextCursor"] === null || page["nextCursor"] === undefined) {
      return total;
    }
    cursor = page["nextCursor"];
    if (typeof cursor !== "string" || !cursor.trim() || seenCursors.has(cursor)) {
      throw createHttpError(
        502,
        "INVALID_REMOTE_RESPONSE",
        "/api/v1/objects returned an invalid or repeating pagination cursor",
      );
    }
    seenCursors.add(cursor);
    pageCursor = cursor;
  }
  throw createHttpError(
    502,
    "OBJECT_READBACK_LIMIT_EXCEEDED",
    `/api/v1/objects exceeded readback pagination limit (${MAX_OBJECT_READBACK_PAGES} pages)`,
  );
}

async function fetchBoundAttachmentIdsForTarget(
  requestJson: RequestJsonFn,
  entityType: LocalVaultBlobEntityType,
  remoteEntityId: string,
): Promise<Set<string>> {
  const page = await requestJson(
    "GET",
    `/api/v1/attachments?entityType=${encodeURIComponent(entityType)}&entityId=${encodeURIComponent(remoteEntityId)}`,
  );
  const ids = new Set<string>();
  for (const item of requireArrayItems(page, "attachments", "/api/v1/attachments")) {
    if (isPlainRecord(item) && typeof item["id"] === "string") {
      ids.add(item["id"]);
    }
  }
  return ids;
}

async function countVerifiedRemoteBlobs(
  requestJson: RequestJsonFn,
  blobsJson: unknown,
  localBlobs: Awaited<ReturnType<LocalVaultBlobStore["listBlobs"]>>,
  blobIdMap: ReadonlyMap<string, string>,
  entityIdMap: ReadonlyMap<string, string>,
  deferredProgress?: DeferredLifecycleProgress,
): Promise<number> {
  const globalIds = new Set<string>();
  for (const item of requireArrayItems(blobsJson, "attachments", "/api/v1/attachments")) {
    if (isPlainRecord(item) && typeof item["id"] === "string") {
      globalIds.add(item["id"]);
    }
  }
  if (localBlobs.length === 0) return globalIds.size;

  const verifiedBlobSet = new Set(deferredProgress ? deferredProgress.verifiedBlobIds : []);
  const targetsToQuery = new Map<
    string,
    { readonly entityType: LocalVaultBlobEntityType; readonly remoteEntityId: string }
  >();
  for (const record of localBlobs) {
    const remoteBlobId = blobIdMap.get(record.attachmentId);
    if (!remoteBlobId || !globalIds.has(remoteBlobId) || !record.documentId) continue;
    const entityType = inferLocalVaultBlobEntityType(record.entityType, record.documentId);
    if (!entityType) continue;
    if (
      isEntityAlreadyDeferredTrashed(deferredProgress, entityType, record.documentId) &&
      verifiedBlobSet.has(record.attachmentId)
    ) {
      continue;
    }
    const remoteEntityId = entityIdMap.get(`${entityType}:${record.documentId}`);
    if (remoteEntityId) {
      targetsToQuery.set(`${entityType}:${remoteEntityId}`, { entityType, remoteEntityId });
    }
  }
  const boundEntries = await runWithConcurrencyLimit(
    Array.from(targetsToQuery.entries()),
    READBACK_CONCURRENCY_LIMIT,
    async ([targetKey, target]) => {
      const ids = await fetchBoundAttachmentIdsForTarget(
        requestJson,
        target.entityType,
        target.remoteEntityId,
      );
      return [targetKey, ids] as const;
    },
  );
  const boundIdsByTarget = new Map<string, Set<string>>(boundEntries);
  const verifiedUniqueIds = new Set<string>();
  for (const record of localBlobs) {
    const remoteBlobId = blobIdMap.get(record.attachmentId);
    if (!remoteBlobId || !globalIds.has(remoteBlobId)) continue;
    if (!record.documentId) {
      verifiedUniqueIds.add(remoteBlobId);
      continue;
    }
    const entityType = inferLocalVaultBlobEntityType(record.entityType, record.documentId);
    if (!entityType) continue;
    if (
      isEntityAlreadyDeferredTrashed(deferredProgress, entityType, record.documentId) &&
      verifiedBlobSet.has(record.attachmentId)
    ) {
      verifiedUniqueIds.add(remoteBlobId);
      continue;
    }
    const remoteEntityId = entityIdMap.get(`${entityType}:${record.documentId}`);
    if (!remoteEntityId) continue;
    if (boundIdsByTarget.get(`${entityType}:${remoteEntityId}`)?.has(remoteBlobId)) {
      verifiedUniqueIds.add(remoteBlobId);
    }
  }
  return verifiedUniqueIds.size;
}

async function executePostCreateActions(params: {
  readonly requestJson: RequestJsonFn;
  readonly remoteId: string;
  readonly createJson: unknown;
  readonly actions: readonly CommitPostCreateAction[];
}): Promise<void> {
  const encodedId = encodeURIComponent(params.remoteId);
  for (const action of params.actions) {
    if (action.kind === "complete_task") {
      const taskObj =
        isPlainRecord(params.createJson) && isPlainRecord(params.createJson["task"])
          ? params.createJson["task"]
          : null;
      if (!taskObj || taskObj["completedAt"] === null || taskObj["completedAt"] === undefined) {
        await params.requestJson("POST", `/api/v1/tasks/${encodedId}/complete`, {
          body: { completed: true },
        });
      }
      continue;
    }
    if (action.kind === "cancel_task") {
      await params.requestJson("PATCH", `/api/v1/tasks/${encodedId}`, {
        body: { canceled: true },
      });
      continue;
    }
    await params.requestJson("PATCH", `/api/v1/entity-links/${encodedId}`, {
      body: action.body,
    });
  }
}

function errorStatusOf(err: unknown): number {
  if (err && typeof err === "object" && "status" in err) {
    const status = (err as { readonly status?: unknown }).status;
    if (typeof status === "number") return status;
  }
  return 502;
}

async function applySpaceGuidancePatches(
  requestJson: RequestJsonFn,
  localEntities: readonly StoredSyncEntity[],
  entityIdMap: ReadonlyMap<string, string>,
  completedSpaceIds?: Set<string>,
  onSpacePatched?: (spaceId: string) => void,
): Promise<void> {
  const spaceType = CORE_ENTITY_TYPES.byKey.Space;
  const docType = CORE_ENTITY_TYPES.byKey.Document;
  for (const entity of localEntities) {
    if (entity.entityType !== spaceType) continue;
    if (completedSpaceIds?.has(entity.entityId)) continue;
    const data = isPlainRecord(entity.data) ? entity.data : {};
    const localDocId = readNonEmptyStr(data, "guidanceDocId");
    if (!localDocId) continue;
    const remoteSpaceId = mapEntityIdOrThrow(
      entityIdMap,
      spaceType,
      entity.entityId,
      "space.guidanceDocId.spaceId",
    );
    const remoteDocId = mapEntityIdOrThrow(
      entityIdMap,
      docType,
      localDocId,
      "space.guidanceDocId",
    );
    if (!remoteSpaceId || !remoteDocId) {
      throw createHttpError(
        409,
        "MISSING_ENTITY_MAPPING",
        `Missing remote ID mapping for space "${entity.entityId}" guidanceDocId`,
      );
    }
    try {
      await requestJson("PATCH", `/api/v1/spaces/${encodeURIComponent(remoteSpaceId)}`, {
        body: { guidanceDocId: remoteDocId },
      });
      completedSpaceIds?.add(entity.entityId);
      onSpacePatched?.(entity.entityId);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw createHttpError(
        errorStatusOf(err),
        "SPACE_GUIDANCE_PATCH_FAILED",
        `Failed to patch space "${entity.entityId}" guidanceDocId: ${detail}`,
      );
    }
  }
}

async function readRemoteMigrationCounts(params: {
  readonly requestJson: RequestJsonFn;
  readonly options: FirstBindMigrationHttpAdapterOptions;
  readonly migrationStore: Awaited<ReturnType<typeof openFirstBindMigrationStore>>;
}): Promise<MigrationEntityCounts> {
  const { requestJson, options, migrationStore } = params;
  const [localEntities, localBlobs, mappings, blobMaps] = await Promise.all([
    options.sourceHandle.stores.replicaStore.listAllEntities(),
    options.blobs.listBlobs(),
    migrationStore.listEntityMaps(options.runId),
    migrationStore.listBlobMaps(options.runId),
  ]);
  const entityIdMap = new Map<string, string>();
  for (const row of mappings) {
    if (isSucceededEntityMapRow(row)) {
      entityIdMap.set(`${row.entityType}:${row.localId}`, row.remoteId);
    }
  }
  const blobIdMap = new Map<string, string>();
  for (const row of blobMaps) {
    if (isSucceededBlobMapRow(row) && row.remoteBlobId) {
      blobIdMap.set(row.localBlobId, row.remoteBlobId);
    }
  }
  const deferredProgress = readDeferredLifecycleProgress(options.runId, options.readKey);
  const [spaces, documents, projects, tasks, links, objects, attachments] = await Promise.all([
    requestJson("GET", "/api/v1/spaces?includeArchived=true"),
    requestJson("GET", "/api/v1/documents?limit=1&includeTrashed=true"),
    requestJson("GET", "/api/v1/projects?includeArchived=true"),
    requestJson("GET", "/api/v1/tasks?limit=1&includeCompleted=true&includeTrashed=true"),
    requestJson("GET", `/api/v1/entity-links?limit=${ENTITY_LINK_PAGE_LIMIT}`),
    requestJson("GET", "/api/v1/objects?limit=1&includeTrashed=true"),
    requestJson("GET", "/api/v1/attachments"),
  ]);
  const localOutlineDocIds = new Set<string>();
  for (const entity of localEntities) {
    if (entity.entityType !== CORE_ENTITY_TYPES.byKey.OutlineNode) continue;
    const data = isPlainRecord(entity.data) ? entity.data : {};
    const docId = readNonEmptyStr(data, "documentId") ?? entity.scopeRootId;
    if (docId) localOutlineDocIds.add(docId);
  }
  let remoteOutlineNodeCount = 0;
  if (localOutlineDocIds.size > 0) {
    const remoteDocIdsToQuery: string[] = [];
    const seenRemoteDocIds = new Set<string>();
    for (const localDocId of localOutlineDocIds) {
      const cachedCount = deferredProgress.verifiedOutlineNodeCounts[localDocId];
      if (
        cachedCount !== undefined &&
        isEntityAlreadyDeferredTrashed(deferredProgress, "document", localDocId)
      ) {
        remoteOutlineNodeCount += cachedCount;
        continue;
      }
      const remoteDocId = entityIdMap.get(`${CORE_ENTITY_TYPES.byKey.Document}:${localDocId}`);
      if (remoteDocId && !seenRemoteDocIds.has(remoteDocId)) {
        seenRemoteDocIds.add(remoteDocId);
        remoteDocIdsToQuery.push(remoteDocId);
      }
    }
    const nodePages = await runWithConcurrencyLimit(
      remoteDocIdsToQuery,
      READBACK_CONCURRENCY_LIMIT,
      (remoteDocId) =>
        requestJson("GET", `/api/v1/documents/${encodeURIComponent(remoteDocId)}/nodes`),
    );
    for (const page of nodePages) {
      remoteOutlineNodeCount += countListItems(page, "nodes");
    }
  }
  const [linkCount, customObjectCount, blobCount] = await Promise.all([
    countRemoteEntityLinks(requestJson, links, localEntities, entityIdMap),
    countRemoteCustomObjects(requestJson, objects),
    countVerifiedRemoteBlobs(
      requestJson,
      attachments,
      localBlobs,
      blobIdMap,
      entityIdMap,
      deferredProgress,
    ),
  ]);
  return {
    spaces: countListItems(spaces, "spaces"),
    documents: countListItems(documents, "documents"),
    outlineNodes: remoteOutlineNodeCount,
    projects: countListItems(projects, "projects"),
    tasks: countListItems(tasks, "tasks"),
    links: linkCount,
    customObjects: customObjectCount,
    blobs: blobCount,
  };
}

export async function executeFirstBindMigrationAdapter(
  mode: "start" | "resume",
  options: FirstBindMigrationHttpAdapterOptions,
): Promise<FirstBindMigrationResult> {
  const { requestJson } = createHttpHelpers(
    options.baseUrl,
    options.authHeaders,
    options.fetchImpl ?? globalThis.fetch,
  );
  const migrationStore = await openFirstBindMigrationStore(options.sourceVaultId);
  let lastPristineSeedIds: readonly string[] = [];
  let cachedWorkflowStates: readonly MigrationWorkflowState[] | null = null;
  const ensureWorkflowStates = async (): Promise<readonly MigrationWorkflowState[]> => {
    if (cachedWorkflowStates !== null) return cachedWorkflowStates;
    const json = await requestJson("GET", "/api/v1/workflow-states");
    const rawItems = requireArrayItems(json, "states", "/api/v1/workflow-states");
    const states: MigrationWorkflowState[] = [];
    for (const item of rawItems) {
      if (
        !isPlainRecord(item) ||
        typeof item["id"] !== "string" ||
        !item["id"].trim() ||
        typeof item["name"] !== "string" ||
        !WORKFLOW_STATE_CATEGORIES.is(item["category"])
      ) {
        throw createHttpError(
          502,
          "INVALID_REMOTE_RESPONSE",
          "/api/v1/workflow-states returned a malformed workflow state entry",
        );
      }
      states.push({
        id: asWorkflowStateId(item["id"]),
        name: item["name"],
        category: item["category"],
      });
    }
    cachedWorkflowStates = states;
    return states;
  };
  try {
    const deps: FirstBindMigrationDeps = {
      runId: options.runId,
      sourceVaultId: options.sourceVaultId,
      sourceHandle: options.sourceHandle,
      blobs: options.blobs,
      migrationStore,
      backupStorage: options.backupStorage ?? createDefaultBackupStorage(),
      expectedBinding: options.expectedBinding,
      keepLocalOnly: options.keepLocalOnly,
      confirmPurgePristineSeeds: options.confirmPurgePristineSeeds,
      readKey: options.readKey,
      writeKey: options.writeKey,
      onAtomicSwitch: options.onAtomicSwitch,
      preflight: async (): Promise<MigrationPreflightResult> => {
        const probe = await probeFirstBindMigrationTarget({
          baseUrl: options.baseUrl,
          authHeaders: options.authHeaders,
          fetchImpl: options.fetchImpl,
        });
        options.onPreflightObserved?.(probe.preflight);
        lastPristineSeedIds = probe.preflight.pristineSeedDocuments.map((d) => d.documentId);
        const localEntities = await options.sourceHandle.stores.replicaStore.listAllEntities();
        const unsupportedFields = detectUnsupportedFirstBindFields(localEntities);
        if (unsupportedFields.length > 0) {
          const preview = unsupportedFields
            .slice(0, 8)
            .map((item) => `${item.entityType}:${item.entityId}:${item.field}`)
            .join(", ");
          throw createHttpError(
            422,
            "UNSUPPORTED_FIELD_MIGRATION",
            `First-bind migration blocked: ${unsupportedFields.length} unsupported non-default field(s) detected (${preview})`,
          );
        }
        const lossyFields = detectLossyFirstBindFields(localEntities);
        options.onPreflightDiagnostics?.({ lossyFields });
        if (lossyFields.length > 0 && !options.onPreflightDiagnostics) {
          console.warn(
            `[first-bind-migration] ${lossyFields.length} local field(s) cannot be preserved verbatim`,
          );
        }
        return {
          state: mapPreflightState(probe.preflight.state),
          binding: probe.binding,
          canWrite: probe.canWrite,
        };
      },
      purgePristineSeeds: async () => {
        if (lastPristineSeedIds.length === 0) return;
        await requestJson("POST", "/api/v1/migration/pristine-seeds/purge", {
          body: { documentIds: lastPristineSeedIds },
        });
      },
      uploadBlob: async (input) => {
        const json = await requestJson("POST", "/api/v1/attachments", {
          idempotencyKey: input.idempotencyKey,
          body: {
            filename: input.filename,
            mimeType: input.mimeType,
            sha256: input.sha256,
            contentBase64: fromByteArray(input.bytes),
          },
        });
        return { remoteBlobId: extractNestedId(json, "attachment") };
      },
      bindBlob: async (input) => {
        await requestJson(
          "POST",
          `/api/v1/attachments/${encodeURIComponent(input.remoteBlobId)}/bind`,
          {
            body: {
              entityType: input.entityType,
              entityId: input.remoteEntityId,
              role: "inline",
            },
          },
        );
      },
      commitEntity: async (input) => {
        const workflowStates =
          input.entityType === CORE_ENTITY_TYPES.byKey.Task
            ? await ensureWorkflowStates()
            : [];
        const req = resolveCommitRequest({
          entityType: input.entityType,
          entity: input.entity,
          blobIdMap: input.blobIdMap,
          entityIdMap: input.entityIdMap,
          workflowStates,
        });
        const json = await requestJson("POST", req.path, {
          idempotencyKey: input.idempotencyKey,
          body: req.body,
        });
        const remoteId = req.extractId(json);
        if (req.postCreate && req.postCreate.length > 0) {
          await executePostCreateActions({
            requestJson,
            remoteId,
            createJson: json,
            actions: req.postCreate,
          });
        }
        return { remoteId };
      },
      applyDeferredLifecycle: async (input) => {
        const progress = readDeferredLifecycleProgress(options.runId, options.readKey);
        const persist = () =>
          writeDeferredLifecycleProgress(options.runId, progress, options.writeKey);
        const completedGuidance = new Set(progress.completedGuidanceSpaces);
        await applySpaceGuidancePatches(
          requestJson,
          input.entities,
          input.entityIdMap,
          completedGuidance,
          (spaceId) => {
            progress.completedGuidanceSpaces.push(spaceId);
            persist();
          },
        );
        const actions = collectDeferredLifecycleActions(input.entities, input.entityIdMap);
        if (actions.length === 0) return;
        const localBlobs = await options.blobs.listBlobs();
        await runDeferredLifecycleActions({
          requestJson,
          actions,
          localEntities: input.entities,
          localBlobs,
          blobIdMap: input.blobIdMap,
          progress,
          fetchBoundIds: (entityType, remoteEntityId) =>
            fetchBoundAttachmentIdsForTarget(requestJson, entityType, remoteEntityId),
          countNodes: (json) => countListItems(json, "nodes"),
          inferEntityType: inferLocalVaultBlobEntityType,
          persist,
        });
      },
      readbackCounts: (): Promise<MigrationEntityCounts> =>
        readRemoteMigrationCounts({ requestJson, options, migrationStore }),
    };

    return mode === "resume"
      ? await resumeFirstBindMigration(deps)
      : await runFirstBindMigration(deps);
  } finally {
    await migrationStore.close();
  }
}
