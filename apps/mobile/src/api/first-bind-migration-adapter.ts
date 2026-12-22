import {
  AUDIT_PRINCIPAL_KINDS,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  ENTITY_LINK_RELATION_KINDS,
  ignoreExpectedError,
  isPlainRecord,
  isValidOrderKey,
  MIGRATION_TARGET_STATES,
  normalizeBaseUrl,
  sha256Hex,
  TASK_PRIORITIES,
  TOKEN_PERMISSIONS,
  WORKFLOW_STATE_CATEGORIES,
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
  resolveMigrationProjectStatus,
  resolveMigrationWorkflowState,
} from "./first-bind-migration-helpers.ts";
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

export { cancelFirstBindMigration, type FirstBindMigrationResult };

export interface MigrationHttpError extends Error {
  readonly status: number;
  readonly code: string;
}

function createHttpError(status: number, code: string, message: string): MigrationHttpError {
  const err = new Error(message) as MigrationHttpError;
  err.name = "MigrationHttpError";
  Object.defineProperty(err, "status", { value: status, enumerable: true });
  Object.defineProperty(err, "code", { value: code, enumerable: true });
  return err;
}

const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const PROJECT_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PROJECT_KEY_PREFIX_RE = /^[A-Z][A-Z0-9]{1,7}$/;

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

function mapEntityIdOrThrow(
  entityIdMap: ReadonlyMap<string, string>,
  entityType: string,
  localId: string | null | undefined,
  fieldLabel: string,
): string | null {
  if (!localId) return null;
  const mapped = entityIdMap.get(`${entityType}:${localId}`);
  if (!mapped) {
    throw createHttpError(
      409,
      "MISSING_ENTITY_MAPPING",
      `Missing remote ID mapping for ${fieldLabel} "${localId}" (${entityType})`,
    );
  }
  return mapped;
}

function rewriteBlobReferences(
  markdown: string,
  blobIdMap: ReadonlyMap<string, string>,
): string {
  let next = markdown;
  for (const [localBlobId, remoteBlobId] of blobIdMap.entries()) {
    if (localBlobId === remoteBlobId || !next.includes(localBlobId)) continue;
    next = next.split(localBlobId).join(remoteBlobId);
  }
  return next;
}

function readStr(data: Record<string, unknown>, key: string): string | undefined {
  const val = data[key];
  return typeof val === "string" ? val : undefined;
}

function readNonEmptyStr(data: Record<string, unknown>, key: string): string | undefined {
  const val = data[key];
  if (typeof val !== "string") return undefined;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readStrEmpty(data: Record<string, unknown>, key: string): string {
  const val = data[key];
  return typeof val === "string" ? val : "";
}

function readStrArray(data: Record<string, unknown>, key: string): string[] {
  const val = data[key];
  return Array.isArray(val) ? val.filter((v): v is string => typeof v === "string") : [];
}

interface CommitRequestContext {
  readonly entityType: string;
  readonly entity: StoredSyncEntity;
  readonly data: Record<string, unknown>;
  readonly mappedSpaceId: string | null;
  readonly blobIdMap: ReadonlyMap<string, string>;
  readonly entityIdMap: ReadonlyMap<string, string>;
  readonly workflowStates: readonly WorkflowStateRecord[];
}

interface CommitRequestSpec {
  readonly path: string;
  readonly body: Record<string, unknown>;
  readonly extractId: (json: unknown) => string;
  readonly markCompletedAfterCreate?: boolean | undefined;
}

function buildSpaceCommit(ctx: CommitRequestContext): CommitRequestSpec {
  const spaceType = CORE_ENTITY_TYPES.byKey.Space;
  const icon = readNonEmptyStr(ctx.data, "icon");
  const color = readNonEmptyStr(ctx.data, "color");
  const defaultKind = readNonEmptyStr(ctx.data, "defaultKind");
  const slug = readNonEmptyStr(ctx.data, "slug") ?? ctx.entity.entityId;
  const sortOrder = ctx.data["sortOrder"];
  return {
    path: "/api/v1/spaces",
    body: {
      name: readNonEmptyStr(ctx.data, "name") ?? ctx.entity.entityId,
      slug,
      parentId: mapEntityIdOrThrow(
        ctx.entityIdMap,
        spaceType,
        readNonEmptyStr(ctx.data, "parentId"),
        "space.parentId",
      ),
      ...(icon ? { icon } : {}),
      ...(color ? { color } : {}),
      ...(defaultKind ? { defaultKind } : {}),
      ...(typeof sortOrder === "number" && Number.isInteger(sortOrder) ? { sortOrder } : {}),
    },
    extractId: (json) => extractNestedId(json, "space"),
  };
}

function requireMappedSpaceId(ctx: CommitRequestContext): string {
  if (!ctx.mappedSpaceId) {
    throw createHttpError(
      409,
      "MISSING_ENTITY_MAPPING",
      `Entity "${ctx.entityType}:${ctx.entity.entityId}" requires a mapped target spaceId`,
    );
  }
  return ctx.mappedSpaceId;
}

function buildDocumentCommit(ctx: CommitRequestContext): CommitRequestSpec {
  const rawMd = readStrEmpty(ctx.data, "contentMarkdown");
  const dailyDate = readNonEmptyStr(ctx.data, "dailyDate");
  const sourceUrl = readNonEmptyStr(ctx.data, "sourceUrl");
  return {
    path: "/api/v1/documents",
    body: {
      spaceId: requireMappedSpaceId(ctx),
      kind: readNonEmptyStr(ctx.data, "kind") ?? DOCUMENT_KINDS.byKey.Article,
      title: readNonEmptyStr(ctx.data, "title") ?? ctx.entity.entityId,
      contentMarkdown: rewriteBlobReferences(rawMd, ctx.blobIdMap),
      tags: readStrArray(ctx.data, "tags"),
      pinned: ctx.data["pinned"] === true,
      ...(dailyDate ? { dailyDate } : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
    },
    extractId: (json) => extractNestedId(json, "document"),
  };
}

function buildOutlineNodeCommit(ctx: CommitRequestContext): CommitRequestSpec {
  const docType = CORE_ENTITY_TYPES.byKey.Document;
  const rawDocId =
    readNonEmptyStr(ctx.data, "documentId") ??
    (ctx.entity.scopeRootId ? ctx.entity.scopeRootId.trim() : undefined);
  const mappedDocId = mapEntityIdOrThrow(ctx.entityIdMap, docType, rawDocId, "outline_node.documentId");
  if (!mappedDocId) {
    throw createHttpError(
      409,
      "MISSING_ENTITY_MAPPING",
      `Outline node "${ctx.entity.entityId}" is missing documentId`,
    );
  }
  const mappedParentId = mapEntityIdOrThrow(
    ctx.entityIdMap,
    CORE_ENTITY_TYPES.byKey.OutlineNode,
    readNonEmptyStr(ctx.data, "parentNodeId"),
    "outline_node.parentNodeId",
  );
  const noteMarkdown = readStr(ctx.data, "noteMarkdown");
  const orderKey = readNonEmptyStr(ctx.data, "orderKey");
  return {
    path: "/api/v1/outline-nodes",
    body: {
      documentId: mappedDocId,
      parentNodeId: mappedParentId,
      ...(orderKey && isValidOrderKey(orderKey) ? { orderKey } : {}),
      contentMarkdown: rewriteBlobReferences(readStrEmpty(ctx.data, "contentMarkdown"), ctx.blobIdMap),
      ...(noteMarkdown !== undefined ? { noteMarkdown } : {}),
      ...(typeof ctx.data["checked"] === "boolean" ? { checked: ctx.data["checked"] } : {}),
    },
    extractId: (json) => extractNestedId(json, "node"),
  };
}

function buildProjectCommit(ctx: CommitRequestContext): CommitRequestSpec {
  const status = resolveMigrationProjectStatus(
    readNonEmptyStr(ctx.data, "status") ?? readNonEmptyStr(ctx.data, "statusId"),
  );
  const icon = readNonEmptyStr(ctx.data, "icon");
  const color = readNonEmptyStr(ctx.data, "color");
  const rawSlug = readNonEmptyStr(ctx.data, "slug");
  const rawKeyPrefix = readNonEmptyStr(ctx.data, "keyPrefix")?.toUpperCase();
  const startDate = readNonEmptyStr(ctx.data, "startDate");
  const targetDate = readNonEmptyStr(ctx.data, "targetDate");
  const sortOrder = ctx.data["sortOrder"];
  return {
    path: "/api/v1/projects",
    body: {
      spaceId: requireMappedSpaceId(ctx),
      name:
        readNonEmptyStr(ctx.data, "name") ??
        readNonEmptyStr(ctx.data, "title") ??
        ctx.entity.entityId,
      summary: readStrEmpty(ctx.data, "summary"),
      ...(status ? { status } : {}),
      ...(rawSlug && PROJECT_SLUG_RE.test(rawSlug) ? { slug: rawSlug } : {}),
      ...(rawKeyPrefix && PROJECT_KEY_PREFIX_RE.test(rawKeyPrefix)
        ? { keyPrefix: rawKeyPrefix }
        : {}),
      ...(icon ? { icon } : {}),
      ...(color ? { color } : {}),
      ...(startDate ? { startDate } : {}),
      ...(targetDate ? { targetDate } : {}),
      ...(typeof sortOrder === "number" && Number.isInteger(sortOrder) ? { sortOrder } : {}),
    },
    extractId: (json) => extractNestedId(json, "project"),
  };
}

function buildTaskCommit(ctx: CommitRequestContext): CommitRequestSpec {
  const rawStatusId = readNonEmptyStr(ctx.data, "statusId");
  const completedAt = readNonEmptyStr(ctx.data, "completedAt");
  const canceledAt = readNonEmptyStr(ctx.data, "canceledAt");
  const matchedState = resolveMigrationWorkflowState(
    ctx.workflowStates,
    rawStatusId,
    completedAt,
    canceledAt,
  );
  const rawPriority = readNonEmptyStr(ctx.data, "priority");
  const orderKey = readNonEmptyStr(ctx.data, "orderKey");
  const dueDate = readNonEmptyStr(ctx.data, "dueDate");
  const scheduledDate = readNonEmptyStr(ctx.data, "scheduledDate");
  const projectId = mapEntityIdOrThrow(
    ctx.entityIdMap,
    CORE_ENTITY_TYPES.byKey.Project,
    readNonEmptyStr(ctx.data, "projectId"),
    "task.projectId",
  );
  const parentTaskId = mapEntityIdOrThrow(
    ctx.entityIdMap,
    CORE_ENTITY_TYPES.byKey.Task,
    readNonEmptyStr(ctx.data, "parentTaskId"),
    "task.parentTaskId",
  );
  const shouldComplete =
    Boolean(completedAt) ||
    matchedState?.category === WORKFLOW_STATE_CATEGORIES.byKey.Completed;
  return {
    path: "/api/v1/tasks",
    body: {
      spaceId: requireMappedSpaceId(ctx),
      title: readNonEmptyStr(ctx.data, "title") ?? ctx.entity.entityId,
      ...(matchedState ? { statusId: matchedState.id } : {}),
      ...(rawPriority && TASK_PRIORITIES.is(rawPriority) ? { priority: rawPriority } : {}),
      ...(orderKey && isValidOrderKey(orderKey) ? { orderKey } : {}),
      projectId,
      parentTaskId,
      dueDate: dueDate ?? null,
      scheduledDate: scheduledDate ?? null,
      descriptionMarkdown: rewriteBlobReferences(
        readStrEmpty(ctx.data, "descriptionMarkdown"),
        ctx.blobIdMap,
      ),
      tags: readStrArray(ctx.data, "tags"),
      parseQuickSyntax: false,
    },
    extractId: (json) => extractNestedId(json, "task"),
    markCompletedAfterCreate: shouldComplete,
  };
}

const VALID_ENTITY_LINK_RELATION_KINDS: ReadonlySet<string> = new Set(
  ENTITY_LINK_RELATION_KINDS.values,
);

function buildEntityLinkCommit(ctx: CommitRequestContext): CommitRequestSpec {
  const docType = CORE_ENTITY_TYPES.byKey.Document;
  const srcType = readNonEmptyStr(ctx.data, "srcType") ?? docType;
  const dstType = readNonEmptyStr(ctx.data, "dstType") ?? docType;
  const rawKind = readNonEmptyStr(ctx.data, "relationKind");
  const relationKind =
    rawKind && VALID_ENTITY_LINK_RELATION_KINDS.has(rawKind)
      ? rawKind
      : ENTITY_LINK_RELATION_KINDS.byKey.RelatesTo;
  const srcId = mapEntityIdOrThrow(
    ctx.entityIdMap,
    srcType,
    readNonEmptyStr(ctx.data, "srcId"),
    "entity_link.srcId",
  );
  if (!srcId) {
    throw createHttpError(
      409,
      "MISSING_ENTITY_MAPPING",
      `Entity link "${ctx.entity.entityId}" is missing srcId`,
    );
  }
  const dstId = mapEntityIdOrThrow(
    ctx.entityIdMap,
    dstType,
    readNonEmptyStr(ctx.data, "dstId"),
    "entity_link.dstId",
  );
  const dstUnresolvedKey = readNonEmptyStr(ctx.data, "dstUnresolvedKey");
  return {
    path: "/api/v1/entity-links",
    body: {
      srcType,
      srcId,
      dstType,
      dstId,
      ...(dstId === null && dstUnresolvedKey ? { dstUnresolvedKey } : {}),
      relationKind,
    },
    extractId: (json) => {
      if (isPlainRecord(json)) {
        if (isPlainRecord(json["link"]) && typeof json["link"]["id"] === "string" && json["link"]["id"].trim()) {
          return json["link"]["id"];
        }
        if (isPlainRecord(json["entityLink"]) && typeof json["entityLink"]["id"] === "string" && json["entityLink"]["id"].trim()) {
          return json["entityLink"]["id"];
        }
      }
      return extractNestedId(json, "link");
    },
  };
}

function buildCustomObjectCommit(ctx: CommitRequestContext): CommitRequestSpec {
  const coverLocal = readNonEmptyStr(ctx.data, "coverBlobId");
  const coverRemote = coverLocal ? (ctx.blobIdMap.get(coverLocal) ?? null) : null;
  if (coverLocal && !coverRemote) {
    throw createHttpError(
      409,
      "MISSING_ENTITY_MAPPING",
      `Missing remote blob mapping for custom object coverBlobId "${coverLocal}"`,
    );
  }
  const nestedData = ctx.data["data"];
  const icon = readNonEmptyStr(ctx.data, "icon");
  return {
    path: "/api/v1/objects",
    body: {
      typeId: ctx.entityType,
      spaceId: requireMappedSpaceId(ctx),
      title: readNonEmptyStr(ctx.data, "title") ?? ctx.entity.entityId,
      summary: readStrEmpty(ctx.data, "summary"),
      ...(icon ? { icon } : {}),
      data: isPlainRecord(nestedData) ? nestedData : {},
      tags: readStrArray(ctx.data, "tags"),
      ...(coverRemote ? { coverBlobId: coverRemote } : {}),
    },
    extractId: (json) => extractNestedId(json, "object"),
  };
}

const COMMIT_BUILDERS: Readonly<Record<string, (ctx: CommitRequestContext) => CommitRequestSpec>> = {
  [CORE_ENTITY_TYPES.byKey.Space]: buildSpaceCommit,
  [CORE_ENTITY_TYPES.byKey.Document]: buildDocumentCommit,
  [CORE_ENTITY_TYPES.byKey.OutlineNode]: buildOutlineNodeCommit,
  [CORE_ENTITY_TYPES.byKey.Project]: buildProjectCommit,
  [CORE_ENTITY_TYPES.byKey.Task]: buildTaskCommit,
  [CORE_ENTITY_TYPES.byKey.EntityLink]: buildEntityLinkCommit,
};

function resolveCommitRequest(input: {
  readonly entityType: string;
  readonly entity: StoredSyncEntity;
  readonly blobIdMap: ReadonlyMap<string, string>;
  readonly entityIdMap: ReadonlyMap<string, string>;
  readonly workflowStates: readonly WorkflowStateRecord[];
}): CommitRequestSpec {
  const data = isPlainRecord(input.entity.data) ? input.entity.data : {};
  const needsMappedSpace =
    input.entityType !== CORE_ENTITY_TYPES.byKey.Space &&
    input.entityType !== CORE_ENTITY_TYPES.byKey.EntityLink;
  const rawSpaceId = needsMappedSpace
    ? (input.entity.spaceId ?? readNonEmptyStr(data, "spaceId") ?? null)
    : null;
  const ctx: CommitRequestContext = {
    entityType: input.entityType,
    entity: input.entity,
    data,
    mappedSpaceId: mapEntityIdOrThrow(
      input.entityIdMap,
      CORE_ENTITY_TYPES.byKey.Space,
      rawSpaceId,
      `${input.entityType}.spaceId`,
    ),
    blobIdMap: input.blobIdMap,
    entityIdMap: input.entityIdMap,
    workflowStates: input.workflowStates,
  };
  const builder = COMMIT_BUILDERS[input.entityType];
  return builder ? builder(ctx) : buildCustomObjectCommit(ctx);
}

function extractNestedId(json: unknown, key: string): string {
  if (!isPlainRecord(json)) {
    throw createHttpError(
      502,
      "INVALID_REMOTE_RESPONSE",
      `Remote response for "${key}" is not a JSON object`,
    );
  }
  const nested = json[key];
  if (isPlainRecord(nested) && typeof nested["id"] === "string" && nested["id"].trim()) {
    return nested["id"];
  }
  if (typeof json["id"] === "string" && json["id"].trim()) {
    return json["id"];
  }
  throw createHttpError(
    502,
    "INVALID_REMOTE_RESPONSE",
    `Remote response missing valid "${key}.id"`,
  );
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
}

type RequestJsonFn = (
  method: "GET" | "POST",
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
        if (req.markCompletedAfterCreate) {
          const taskObj = isPlainRecord(json) && isPlainRecord(json["task"]) ? json["task"] : null;
          if (!taskObj || taskObj["completedAt"] === null || taskObj["completedAt"] === undefined) {
            await requestJson(
              "POST",
              `/api/v1/tasks/${encodeURIComponent(remoteId)}/complete`,
              { body: { completed: true } },
            );
          }
        }
        return { remoteId };
      },
      readbackCounts: async (): Promise<MigrationEntityCounts> => {
        const [spaces, documents, projects, tasks, links, attachments] = await Promise.all([
          requestJson("GET", "/api/v1/spaces"),
          requestJson("GET", "/api/v1/documents?limit=1"),
          requestJson("GET", "/api/v1/projects"),
          requestJson("GET", "/api/v1/tasks?limit=1&includeCompleted=true"),
          requestJson("GET", "/api/v1/entity-links?limit=500"),
          requestJson("GET", "/api/v1/attachments"),
        ]);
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
