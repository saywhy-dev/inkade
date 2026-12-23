import {
  AUDIT_PRINCIPAL_KINDS,
  CORE_ENTITY_TYPES,
  ignoreExpectedError,
  isPlainRecord,
  MIGRATION_TARGET_STATES,
  normalizeBaseUrl,
  sha256Hex,
  TOKEN_PERMISSIONS,
  type MigrationTargetPreflight,
  type WorkflowStateRecord,
} from "@inkade/core";
import type { FetchLike, WhoAmIScopeResponse } from "@inkade/sdk";
import type { StoredSyncEntity } from "@inkade/sync-engine";
import { openFirstBindMigrationStore } from "../storage/first-bind-migration-store.ts";
import type { LocalVaultBlobStore } from "../storage/local-vault-blobs.ts";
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
  type LossyFirstBindField,
} from "./first-bind-migration-helpers.ts";
import {
  createHttpError,
  extractNestedId,
  mapEntityIdOrThrow,
  readNonEmptyStr,
  resolveCommitRequest,
  type CommitPostCreateAction,
} from "./first-bind-migration-payloads.ts";
import {
  cancelFirstBindMigration,
  resumeFirstBindMigration,
  runFirstBindMigration,
  type FirstBindMigrationBackupStorage,
  type FirstBindMigrationDeps,
  type FirstBindMigrationResult,
  type MigrationEntityCounts,
  type MigrationPreflightResult,
  type MigrationPreflightState,
} from "./first-bind-migration-runner.ts";

export { cancelFirstBindMigration, detectLossyFirstBindFields, type FirstBindMigrationResult };
export type { LossyFirstBindField };
export type { MigrationHttpError } from "./first-bind-migration-payloads.ts";

const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function encodeBytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.byteLength; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    const triple = (b0 << 16) | ((b1 ?? 0) << 8) | (b2 ?? 0);
    out += BASE64_CHARS[(triple >> 18) & 63];
    out += BASE64_CHARS[(triple >> 12) & 63];
    out += b1 !== undefined ? BASE64_CHARS[(triple >> 6) & 63] : "=";
    out += b2 !== undefined ? BASE64_CHARS[triple & 63] : "=";
  }
  return out;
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
    principalKey = `user:${whoami.userId ? whoami.userId : "unknown"}`;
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
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    payload = null;
  }
  if (!response.ok) {
    const errRecord = isPlainRecord(payload) && isPlainRecord(payload["error"]) ? payload["error"] : null;
    const code = errRecord && typeof errRecord["code"] === "string" ? errRecord["code"] : `HTTP_${response.status}`;
    const message =
      errRecord && typeof errRecord["message"] === "string"
        ? errRecord["message"]
        : `${path} failed with HTTP ${response.status}`;
    throw createHttpError(response.status, code, message);
  }
  return payload;
}

function countListItems(json: unknown, key: string): number {
  if (!isPlainRecord(json)) return 0;
  if (typeof json["total"] === "number") return json["total"];
  const list = json[key];
  return Array.isArray(list) ? list.length : 0;
}

function extractArrayItems(json: unknown, key: string): readonly unknown[] {
  if (!isPlainRecord(json)) return [];
  const list = json[key];
  return Array.isArray(list) ? list : [];
}

function createDefaultBackupStorage(): FirstBindMigrationBackupStorage {
  return {
    async writeBackup(relativePath, bytes) {
      const fs = await import("expo-file-system");
      const parts = relativePath.split("/").filter((seg) => seg.length > 0 && seg !== "." && seg !== "..");
      const parentParts = parts.slice(0, -1);
      if (parentParts.length > 0) {
        const dir = new fs.Directory(fs.Paths.document, ...parentParts);
        if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
      }
      const file = new fs.File(fs.Paths.document, ...parts);
      await file.write(bytes);
    },
    async readBackupSha256(relativePath) {
      const fs = await import("expo-file-system");
      const parts = relativePath.split("/").filter((seg) => seg.length > 0 && seg !== "." && seg !== "..");
      const file = new fs.File(fs.Paths.document, ...parts);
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
  const whoami = (await requestJson("GET", "/api/v1/whoami")) as WhoAmIScopeResponse;
  const preflight = (await requestJson(
    "GET",
    "/api/v1/migration/target-preflight",
  )) as MigrationTargetPreflight;
  const permission = whoami.effectiveSummary.permission;
  const canWrite =
    permission === TOKEN_PERMISSIONS.byKey.Write ||
    permission === TOKEN_PERMISSIONS.byKey.Admin;
  return {
    preflight,
    whoami,
    binding: buildMigrationBindingTuple(options.baseUrl, whoami),
    canWrite,
  };
}

async function countRemoteEntityLinks(
  requestJson: RequestJsonFn,
  initialLinksJson: unknown,
  localEntities: readonly StoredSyncEntity[],
  entityIdMap: ReadonlyMap<string, string>,
): Promise<number> {
  const initialItems = extractArrayItems(initialLinksJson, "links");
  if (initialItems.length < 500) {
    return countListItems(initialLinksJson, "links");
  }
  const seenLinkIds = new Set<string>();
  const queriedSources = new Set<string>();
  const docType = CORE_ENTITY_TYPES.byKey.Document;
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
    const page = await requestJson(
      "GET",
      `/api/v1/entity-links?srcType=${encodeURIComponent(srcType)}&srcId=${encodeURIComponent(remoteSrcId)}&limit=500`,
    );
    for (const item of extractArrayItems(page, "links")) {
      if (isPlainRecord(item) && typeof item["id"] === "string") {
        seenLinkIds.add(item["id"]);
      }
    }
  }
  return seenLinkIds.size;
}

async function countVerifiedRemoteBlobs(
  requestJson: RequestJsonFn,
  blobsJson: unknown,
  localBlobs: Awaited<ReturnType<LocalVaultBlobStore["listBlobs"]>>,
  blobIdMap: ReadonlyMap<string, string>,
  entityIdMap: ReadonlyMap<string, string>,
): Promise<number> {
  const globalIds = new Set<string>();
  for (const item of extractArrayItems(blobsJson, "attachments")) {
    if (isPlainRecord(item) && typeof item["id"] === "string") {
      globalIds.add(item["id"]);
    }
  }
  if (localBlobs.length === 0) return globalIds.size;

  const docType = CORE_ENTITY_TYPES.byKey.Document;
  const boundIdsByRemoteDoc = new Map<string, Set<string>>();
  const verifiedUniqueIds = new Set<string>();

  for (const record of localBlobs) {
    const remoteBlobId = blobIdMap.get(record.attachmentId);
    if (!remoteBlobId || !globalIds.has(remoteBlobId)) continue;
    if (!record.documentId) {
      verifiedUniqueIds.add(remoteBlobId);
      continue;
    }
    const remoteDocId = entityIdMap.get(`${docType}:${record.documentId}`);
    if (!remoteDocId) continue;
    let docBlobSet = boundIdsByRemoteDoc.get(remoteDocId);
    if (!docBlobSet) {
      const page = await requestJson(
        "GET",
        `/api/v1/attachments?entityType=document&entityId=${encodeURIComponent(remoteDocId)}`,
      );
      docBlobSet = new Set<string>();
      for (const item of extractArrayItems(page, "attachments")) {
        if (isPlainRecord(item) && typeof item["id"] === "string") {
          docBlobSet.add(item["id"]);
        }
      }
      boundIdsByRemoteDoc.set(remoteDocId, docBlobSet);
    }
    if (docBlobSet.has(remoteBlobId)) {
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
    if (action.kind === "trash_task") {
      await params.requestJson("PATCH", `/api/v1/tasks/${encodedId}`, {
        body: { trashed: true },
      });
      continue;
    }
    if (action.kind === "archive_space") {
      await params.requestJson("POST", `/api/v1/spaces/${encodedId}/archive`);
      continue;
    }
    if (action.kind === "archive_project") {
      await params.requestJson("PATCH", `/api/v1/projects/${encodedId}`, {
        body: { archived: true },
      });
      continue;
    }
    if (action.kind === "trash_document") {
      await params.requestJson("DELETE", `/api/v1/documents/${encodedId}`);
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
): Promise<void> {
  const spaceType = CORE_ENTITY_TYPES.byKey.Space;
  const docType = CORE_ENTITY_TYPES.byKey.Document;
  for (const entity of localEntities) {
    if (entity.entityType !== spaceType) continue;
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
  let cachedWorkflowStates: readonly WorkflowStateRecord[] | null = null;
  const ensureWorkflowStates = async (): Promise<readonly WorkflowStateRecord[]> => {
    if (cachedWorkflowStates !== null) return cachedWorkflowStates;
    const json = await requestJson("GET", "/api/v1/workflow-states");
    const states = extractArrayItems(json, "states").filter(
      (item): item is WorkflowStateRecord =>
        isPlainRecord(item) &&
        typeof item["id"] === "string" &&
        typeof item["name"] === "string" &&
        typeof item["category"] === "string",
    );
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
            contentBase64: encodeBytesToBase64(input.bytes),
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
              entityType: CORE_ENTITY_TYPES.byKey.Document,
              entityId: input.remoteDocumentId,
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
      readbackCounts: async (): Promise<MigrationEntityCounts> => {
        const [localEntities, localBlobs, mappings, blobMaps] = await Promise.all([
          options.sourceHandle.stores.replicaStore.listAllEntities(),
          options.blobs.listBlobs(),
          migrationStore.listEntityMaps(options.runId),
          migrationStore.listBlobMaps(options.runId),
        ]);
        const entityIdMap = new Map<string, string>();
        for (const row of mappings) {
          if (row.status === "committed") {
            entityIdMap.set(`${row.entityType}:${row.localId}`, row.remoteId);
          }
        }
        const blobIdMap = new Map<string, string>();
        for (const row of blobMaps) {
          if (row.status === "uploaded" && row.remoteBlobId) {
            blobIdMap.set(row.localBlobId, row.remoteBlobId);
          }
        }
        await applySpaceGuidancePatches(requestJson, localEntities, entityIdMap);
        const [spaces, documents, projects, tasks, links, attachments] = await Promise.all([
          requestJson("GET", "/api/v1/spaces?includeArchived=true"),
          requestJson("GET", "/api/v1/documents?limit=1&includeTrashed=true"),
          requestJson("GET", "/api/v1/projects?includeArchived=true"),
          requestJson("GET", "/api/v1/tasks?limit=1&includeCompleted=true&includeTrashed=true"),
          requestJson("GET", "/api/v1/entity-links?limit=500"),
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
          const remoteDocIds = new Set<string>();
          for (const localDocId of localOutlineDocIds) {
            const remoteDocId = entityIdMap.get(`${CORE_ENTITY_TYPES.byKey.Document}:${localDocId}`);
            if (remoteDocId) remoteDocIds.add(remoteDocId);
          }
          const nodePages = await Promise.all(
            Array.from(remoteDocIds).map((remoteDocId) =>
              requestJson("GET", `/api/v1/documents/${encodeURIComponent(remoteDocId)}/nodes`),
            ),
          );
          for (const page of nodePages) {
            remoteOutlineNodeCount += countListItems(page, "nodes");
          }
        }
        const [linkCount, blobCount] = await Promise.all([
          countRemoteEntityLinks(requestJson, links, localEntities, entityIdMap),
          countVerifiedRemoteBlobs(requestJson, attachments, localBlobs, blobIdMap, entityIdMap),
        ]);
        return {
          spaces: countListItems(spaces, "spaces"),
          documents: countListItems(documents, "documents"),
          outlineNodes: remoteOutlineNodeCount,
          projects: countListItems(projects, "projects"),
          tasks: countListItems(tasks, "tasks"),
          links: linkCount,
          blobs: blobCount,
        };
      },
    };

    return mode === "resume"
      ? await resumeFirstBindMigration(deps)
      : await runFirstBindMigration(deps);
  } finally {
    await migrationStore.close();
  }
}
