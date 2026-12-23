import {
  CORE_ENTITY_TYPES,
  dailyDateSchema,
  DOCUMENT_KINDS,
  documentSlugSchema,
  documentStatusSchema,
  ENTITY_LINK_REANCHOR_STATUSES,
  ENTITY_LINK_RELATION_KINDS,
  entityLinkAnchorSchema,
  entityLinkReanchorStatusSchema,
  extractReferencedBlobIds,
  isPlainRecord,
  isValidOrderKey,
  SYNC_MUTATION_STATUSES,
  TASK_PRIORITIES,
  taskRecurrenceModeSchema,
  taskRecurrenceRuleSchema,
  taskScheduleSlotSchema,
  taskSourceKindSchema,
  WORKFLOW_STATE_CATEGORIES,
  type EntityType,
} from "@inkade/core";
import {
  remapSyncEntityReferences,
  resolveSyncPushConflictRemap,
  SYNC_LOCAL_INBOX_SPACE_ID,
} from "@inkade/core/pure";
import type { StoredSyncEntity } from "@inkade/sync-engine";
import {
  resolveMigrationProjectStatus,
  resolveMigrationWorkflowState,
  sortEntitiesTopologically,
  type MigrationWorkflowState,
  type ReconciledTaskAssignedFields,
} from "./first-bind-migration-helpers.ts";

export interface MigrationHttpError extends Error {
  readonly status: number;
  readonly code: string;
}

export function createHttpError(status: number, code: string, message: string): MigrationHttpError {
  const err = new Error(message) as MigrationHttpError;
  err.name = "MigrationHttpError";
  Object.defineProperty(err, "status", { value: status, enumerable: true });
  Object.defineProperty(err, "code", { value: code, enumerable: true });
  return err;
}

export function readNonEmptyStr(data: Record<string, unknown>, key: string): string | undefined {
  const val = data[key];
  if (typeof val !== "string") return undefined;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readStr(data: Record<string, unknown>, key: string): string | undefined {
  const val = data[key];
  if (typeof val === "string") return val;
  return undefined;
}
function readStrEmpty(data: Record<string, unknown>, key: string): string {
  const val = data[key];
  if (typeof val === "string") return val;
  return "";
}
function readBoolOptional(data: Record<string, unknown>, key: string): boolean | undefined {
  const val = data[key];
  if (typeof val === "boolean") return val;
  return undefined;
}
function readNonNegInt(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) return value;
  return null;
}
function readStrArray(data: Record<string, unknown>, key: string): string[] {
  const val = data[key];
  return Array.isArray(val) ? val.filter((v): v is string => typeof v === "string") : [];
}
function readPlainRecord(data: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
  const val = data[key];
  return isPlainRecord(val) ? val : undefined;
}
function readInteger(data: Record<string, unknown>, key: string): number | undefined {
  const val = data[key];
  return typeof val === "number" && Number.isInteger(val) ? val : undefined;
}
function readBoundedNumber(data: Record<string, unknown>, key: string, min: number, max: number): number | undefined {
  const val = data[key];
  if (typeof val !== "number" || !Number.isFinite(val)) return undefined;
  return val >= min && val <= max ? val : undefined;
}
function readScheduledMinute(data: Record<string, unknown>, key: string): number | undefined {
  const val = data[key];
  if (typeof val !== "number" || !Number.isInteger(val)) return undefined;
  return val >= 0 && val <= 1439 ? val : undefined;
}

interface SafeParser<T> {
  safeParse(input: unknown): { readonly success: true; readonly data: T } | { readonly success: false };
}

function parseOptional<T>(schema: SafeParser<T>, raw: unknown): T | undefined {
  if (raw === undefined || raw === null) return undefined;
  const parsed = schema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

function compactRecord(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function mapEntityIdOrThrow(entityIdMap: ReadonlyMap<string, string>, entityType: string, localId: string | null | undefined, fieldLabel: string): string | null {
  if (!localId) return null;
  const mapped = entityIdMap.get(`${entityType}:${localId}`);
  if (!mapped) throw createHttpError(409, "MISSING_ENTITY_MAPPING", `Missing remote ID mapping for ${fieldLabel} "${localId}" (${entityType})`);
  return mapped;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function replaceAttachmentReferencesInLine(
  line: string,
  pattern: RegExp,
  remoteById: ReadonlyMap<string, string>,
): string {
  pattern.lastIndex = 0;
  return line.replace(
    pattern,
    (
      match: string,
      apiPrefix: string | undefined,
      apiId: string | undefined,
      apiSuffix: string | undefined,
      protoPrefix: string | undefined,
      protoId: string | undefined,
    ): string => {
      if (apiPrefix !== undefined && apiId !== undefined && apiSuffix !== undefined) {
        const remote = remoteById.get(apiId);
        return remote ? `${apiPrefix}${remote}${apiSuffix}` : match;
      }
      if (protoPrefix !== undefined && protoId !== undefined) {
        const remote = remoteById.get(protoId);
        return remote ? `${protoPrefix}${remote}` : match;
      }
      return match;
    },
  );
}

function isFenceOpener(line: string): { readonly char: string; readonly length: number } | null {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return null;
  const marker = match[1];
  const info = match[2];
  if (marker === undefined || info === undefined) return null;
  const char = marker.charAt(0);
  if (char === "`" && info.includes("`")) return null;
  return { char, length: marker.length };
}

function isFenceCloser(line: string, fence: { readonly char: string; readonly length: number }): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?$/.exec(line);
  if (!match) return false;
  const marker = match[1];
  if (marker === undefined) return false;
  return marker.charAt(0) === fence.char && marker.length >= fence.length;
}

/**
 * Rewrites local attachment references inside non-fenced Markdown only, using a single
 * length-descending alternation pass so short IDs never consume long ID prefixes and
 * fenced code examples remain untouched.
 */
export function rewriteBlobReferences(
  markdown: string,
  blobIdMap: ReadonlyMap<string, string>,
): string {
  const entries = [...blobIdMap.entries()]
    .filter(([localId, remoteId]) => localId !== remoteId)
    .sort((a, b) => b[0].length - a[0].length || a[0].localeCompare(b[0]));
  if (entries.length === 0) return markdown;
  const alternation = entries.map(([localId]) => escapeRegExp(localId)).join("|");
  const remoteById = new Map(entries);
  const pattern = new RegExp(
    `(\\/api\\/v1\\/attachments\\/)(${alternation})(\\/download(?=[)\\s"'<>?#]|$))|(inkade-attachment:\\/\\/)(${alternation})(?=[)\\s"'<>?#/]|$)`,
    "g",
  );
  const lines = markdown.split("\n");
  let fence: { readonly char: string; readonly length: number } | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === undefined) continue;
    if (fence) {
      if (isFenceCloser(line, fence)) fence = null;
      continue;
    }
    const opener = isFenceOpener(line);
    if (opener) {
      fence = opener;
      continue;
    }
    lines[i] = replaceAttachmentReferencesInLine(line, pattern, remoteById);
  }
  return lines.join("\n");
}

export function isEntityAlreadyDeferredTrashed(
  progress: { readonly completedActions: readonly string[] } | undefined,
  entityType: Extract<EntityType, "document"> | Extract<EntityType, "task">,
  localEntityId: string,
): boolean {
  if (!progress) return false;
  const kind = entityType === CORE_ENTITY_TYPES.byKey.Task ? "trash_task" : "trash_document";
  return progress.completedActions.includes(
    formatDeferredLifecycleActionKey(kind, entityType, localEntityId),
  );
}

export async function runDeferredLifecycleActions(params: {
  readonly requestJson: (
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    options?: { readonly body?: Record<string, unknown> | undefined },
  ) => Promise<unknown>;
  readonly actions: readonly DeferredLifecycleAction[];
  readonly localEntities: readonly StoredSyncEntity[];
  readonly localBlobs: readonly {
    readonly attachmentId: string;
    readonly entityType: Extract<EntityType, "document"> | Extract<EntityType, "task"> | null;
    readonly documentId: string | null;
  }[];
  readonly blobIdMap: ReadonlyMap<string, string>;
  readonly progress: {
    readonly completedActions: string[];
    readonly verifiedOutlineNodeCounts: Record<string, number>;
    readonly verifiedBlobIds: string[];
  };
  readonly fetchBoundIds: (
    entityType: Extract<EntityType, "document"> | Extract<EntityType, "task">,
    remoteEntityId: string,
  ) => Promise<Set<string>>;
  readonly countNodes: (json: unknown) => number;
  readonly inferEntityType: (
    entityType: string | null | undefined,
    documentId: string | null | undefined,
  ) => Extract<EntityType, "document"> | Extract<EntityType, "task"> | null;
  readonly persist: () => void;
}): Promise<void> {
  const completedSet = new Set(params.progress.completedActions);
  const verifiedBlobSet = new Set(params.progress.verifiedBlobIds);
  const docOutlineCount = new Map<string, number>();
  for (const entity of params.localEntities) {
    if (entity.entityType !== CORE_ENTITY_TYPES.byKey.OutlineNode) continue;
    const data = isPlainRecord(entity.data) ? entity.data : {};
    const docId = readNonEmptyStr(data, "documentId") ?? entity.scopeRootId;
    if (docId) {
      const prevCount = docOutlineCount.get(docId);
      docOutlineCount.set(docId, prevCount !== undefined ? prevCount + 1 : 1);
    }
  }
  for (const action of params.actions) {
    if (completedSet.has(action.key)) continue;
    if (action.kind !== "trash_document" && action.kind !== "trash_task") continue;
    const outlineCount = docOutlineCount.get(action.localId);
    if (
      action.kind === "trash_document" &&
      outlineCount !== undefined &&
      outlineCount > 0 &&
      params.progress.verifiedOutlineNodeCounts[action.localId] === undefined
    ) {
      const page = await params.requestJson(
        "GET",
        `/api/v1/documents/${encodeURIComponent(action.remoteId)}/nodes`,
      );
      params.progress.verifiedOutlineNodeCounts[action.localId] = params.countNodes(page);
      params.persist();
    }
    const entityType: Extract<EntityType, "document"> | Extract<EntityType, "task"> = action.kind === "trash_task" ? "task" : "document";
    const pendingBlobs = params.localBlobs.filter((record) => {
      if (!record.documentId || record.documentId !== action.localId) return false;
      return params.inferEntityType(record.entityType, record.documentId) === entityType &&
        !verifiedBlobSet.has(record.attachmentId);
    });
    if (pendingBlobs.length === 0) continue;
    const boundIds = await params.fetchBoundIds(entityType, action.remoteId);
    let updated = false;
    for (const record of pendingBlobs) {
      const remoteBlobId = params.blobIdMap.get(record.attachmentId);
      if (!remoteBlobId || !boundIds.has(remoteBlobId)) {
        throw createHttpError(
          409,
          "READBACK_MISMATCH",
          `Bound blob "${record.attachmentId}" missing on ${entityType} "${action.localId}" before trash`,
        );
      }
      verifiedBlobSet.add(record.attachmentId);
      params.progress.verifiedBlobIds.push(record.attachmentId);
      updated = true;
    }
    if (updated) params.persist();
  }
  for (const action of params.actions) {
    if (completedSet.has(action.key)) continue;
    const encodedId = encodeURIComponent(action.remoteId);
    if (action.kind === "trash_task") {
      await params.requestJson("PATCH", `/api/v1/tasks/${encodedId}`, { body: { trashed: true } });
    } else if (action.kind === "trash_document") {
      await params.requestJson("DELETE", `/api/v1/documents/${encodedId}`);
    } else if (action.kind === "archive_project") {
      await params.requestJson("PATCH", `/api/v1/projects/${encodedId}`, { body: { archived: true } });
    } else {
      await params.requestJson("POST", `/api/v1/spaces/${encodedId}/archive`);
    }
    completedSet.add(action.key);
    params.progress.completedActions.push(action.key);
    params.persist();
  }
}

export interface CommitRequestContext {
  readonly entityType: string;
  readonly entity: StoredSyncEntity;
  readonly data: Record<string, unknown>;
  readonly mappedSpaceId: string | null;
  readonly targetInboxSpaceId?: string | null | undefined;
  readonly blobIdMap: ReadonlyMap<string, string>;
  readonly entityIdMap: ReadonlyMap<string, string>;
  readonly workflowStates: readonly MigrationWorkflowState[];
}

export type CommitPostCreateAction =
  | { readonly kind: "complete_task" }
  | { readonly kind: "cancel_task" }
  | { readonly kind: "patch_entity_link"; readonly body: Record<string, unknown> };

type DeferredLifecycleActionKind =
  | "trash_task"
  | "trash_document"
  | "archive_project"
  | "archive_space";

export interface DeferredLifecycleAction {
  readonly key: string;
  readonly kind: DeferredLifecycleActionKind;
  readonly entityType: string;
  readonly localId: string;
  readonly remoteId: string;
}

const DEFERRED_LIFECYCLE_ORDER: Readonly<Record<DeferredLifecycleActionKind, number>> = {
  trash_task: 0,
  trash_document: 1,
  archive_project: 2,
  archive_space: 3,
};

function formatDeferredLifecycleActionKey(
  kind: DeferredLifecycleActionKind,
  entityType: string,
  localId: string,
): string {
  return `${kind}:${entityType}:${localId}`;
}

/**
 * Derives blocking lifecycle transitions (`trash_task`, `trash_document`, `archive_project`,
 * `archive_space`) strictly from committed `(entities, entityIdMap)` so fresh and resumed runs
 * execute them bottom-up AFTER all child entity commits, blob bindings, and guidance patches.
 */
export function collectDeferredLifecycleActions(
  entities: readonly StoredSyncEntity[],
  entityIdMap: ReadonlyMap<string, string>,
  skippedArchiveSpaceIds?: ReadonlySet<string>,
): DeferredLifecycleAction[] {
  const ordered = sortEntitiesTopologically(entities);
  const actions: Array<DeferredLifecycleAction & { readonly topoIndex: number }> = [];
  const taskType = CORE_ENTITY_TYPES.byKey.Task;
  const docType = CORE_ENTITY_TYPES.byKey.Document;
  const projectType = CORE_ENTITY_TYPES.byKey.Project;
  const spaceType = CORE_ENTITY_TYPES.byKey.Space;

  for (let i = 0; i < ordered.length; i += 1) {
    const entity = ordered[i];
    if (!entity || !isPlainRecord(entity.data)) continue;
    const data = entity.data;
    const remoteId = entityIdMap.get(`${entity.entityType}:${entity.entityId}`);
    if (!remoteId) continue;

    let kind: DeferredLifecycleActionKind | null = null;
    if (entity.entityType === taskType && readNonEmptyStr(data, "trashedAt")) {
      kind = "trash_task";
    } else if (entity.entityType === docType && readNonEmptyStr(data, "trashedAt")) {
      kind = "trash_document";
    } else if (entity.entityType === projectType) {
      const rawStatus = readNonEmptyStr(data, "status") ?? readNonEmptyStr(data, "statusId");
      if (readNonEmptyStr(data, "archivedAt") || rawStatus?.toLowerCase() === "archived") {
        kind = "archive_project";
      }
    } else if (
      entity.entityType === spaceType &&
      readNonEmptyStr(data, "archivedAt") &&
      !skippedArchiveSpaceIds?.has(entity.entityId)
    ) {
      kind = "archive_space";
    }
    if (!kind) continue;
    actions.push({
      key: formatDeferredLifecycleActionKey(kind, entity.entityType, entity.entityId),
      kind,
      entityType: entity.entityType,
      localId: entity.entityId,
      remoteId,
      topoIndex: i,
    });
  }

  actions.sort((a, b) => {
    const rankDiff = DEFERRED_LIFECYCLE_ORDER[a.kind] - DEFERRED_LIFECYCLE_ORDER[b.kind];
    if (rankDiff !== 0) return rankDiff;
    if (a.kind === "archive_space" || a.kind === "trash_task") return b.topoIndex - a.topoIndex;
    return a.topoIndex - b.topoIndex;
  });
  return actions.map(({ topoIndex: _topoIndex, ...action }) => action);
}

export interface CommitRequestSpec {
  readonly path: string;
  readonly body: Record<string, unknown>;
  readonly extractId: (json: unknown) => string;
  readonly postCreate?: readonly CommitPostCreateAction[] | undefined;
}

function requireMappedSpaceId(ctx: CommitRequestContext): string {
  if (!ctx.mappedSpaceId) throw createHttpError(409, "MISSING_ENTITY_MAPPING", `Entity "${ctx.entityType}:${ctx.entity.entityId}" requires a mapped target spaceId`);
  return ctx.mappedSpaceId;
}

function remapInboxRefs<T>(value: T, targetInboxSpaceId: string | null | undefined): T {
  if (!targetInboxSpaceId || value === undefined || value === null) return value;
  return remapSyncEntityReferences(value, new Map(), {
    fallbackInboxSpaceId: targetInboxSpaceId,
    localInboxSpaceId: SYNC_LOCAL_INBOX_SPACE_ID,
    rewriteAttachmentTokens: false,
  });
}

function buildSpaceCommit(ctx: CommitRequestContext): CommitRequestSpec {
  const spaceType = CORE_ENTITY_TYPES.byKey.Space;
  const fallbackSlug = ctx.entity.entityId === SYNC_LOCAL_INBOX_SPACE_ID ? "inbox" : ctx.entity.entityId;
  const body = compactRecord({
    name: readNonEmptyStr(ctx.data, "name") ?? ctx.entity.entityId,
    slug: readNonEmptyStr(ctx.data, "slug") ?? fallbackSlug,
    parentId: mapEntityIdOrThrow(ctx.entityIdMap, spaceType, readNonEmptyStr(ctx.data, "parentId"), "space.parentId"),
    icon: readNonEmptyStr(ctx.data, "icon"),
    color: readNonEmptyStr(ctx.data, "color"),
    defaultKind: readNonEmptyStr(ctx.data, "defaultKind"),
    sortOrder: readInteger(ctx.data, "sortOrder"),
  });
  return { path: "/api/v1/spaces", body, extractId: (json) => extractNestedId(json, "space") };
}

function parseDocumentSlug(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const parsed = documentSlugSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  return /^[\x21-\x7E]+$/.test(parsed.data) ? parsed.data : undefined;
}

function buildDocumentCommit(ctx: CommitRequestContext): CommitRequestSpec {
  const rawMd = readStrEmpty(ctx.data, "contentMarkdown");
  const properties = readPlainRecord(ctx.data, "properties");
  const sourceMeta = readPlainRecord(ctx.data, "sourceMeta");
  const body = compactRecord({
    spaceId: requireMappedSpaceId(ctx),
    kind: readNonEmptyStr(ctx.data, "kind") ?? DOCUMENT_KINDS.byKey.Article,
    title: readNonEmptyStr(ctx.data, "title") ?? ctx.entity.entityId,
    contentMarkdown: rewriteBlobReferences(rawMd, ctx.blobIdMap),
    tags: readStrArray(ctx.data, "tags"),
    pinned: ctx.data["pinned"] === true,
    dailyDate: readNonEmptyStr(ctx.data, "dailyDate"),
    sourceUrl: readNonEmptyStr(ctx.data, "sourceUrl"),
    docStatus: parseOptional(documentStatusSchema, readNonEmptyStr(ctx.data, "docStatus")),
    icon: readNonEmptyStr(ctx.data, "icon"),
    slug: parseDocumentSlug(readNonEmptyStr(ctx.data, "slug")),
    properties: remapInboxRefs(properties, ctx.targetInboxSpaceId),
    sourceMeta: remapInboxRefs(sourceMeta, ctx.targetInboxSpaceId),
  });
  return {
    path: "/api/v1/documents",
    body,
    extractId: (json) => extractDocumentCommitId(json, ctx.entity.entityId),
  };
}

function buildOutlineNodeCommit(ctx: CommitRequestContext): CommitRequestSpec {
  const rawDocId =
    readNonEmptyStr(ctx.data, "documentId") ??
    (ctx.entity.scopeRootId ? ctx.entity.scopeRootId.trim() : undefined);
  const mappedDocId = mapEntityIdOrThrow(ctx.entityIdMap, CORE_ENTITY_TYPES.byKey.Document, rawDocId, "outline_node.documentId");
  if (!mappedDocId) {
    throw createHttpError(409, "MISSING_ENTITY_MAPPING", `Outline node "${ctx.entity.entityId}" is missing documentId`);
  }
  const nodeType = CORE_ENTITY_TYPES.byKey.OutlineNode;
  const mappedParentId = mapEntityIdOrThrow(ctx.entityIdMap, nodeType, readNonEmptyStr(ctx.data, "parentNodeId"), "outline_node.parentNodeId");
  const mappedMirrorId = mapEntityIdOrThrow(ctx.entityIdMap, nodeType, readNonEmptyStr(ctx.data, "mirrorOfNodeId"), "outline_node.mirrorOfNodeId");
  const orderKey = readNonEmptyStr(ctx.data, "orderKey");
  const rawNoteMarkdown = readStr(ctx.data, "noteMarkdown");
  const body = compactRecord({
    documentId: mappedDocId,
    parentNodeId: mappedParentId,
    orderKey: orderKey && isValidOrderKey(orderKey) ? orderKey : undefined,
    contentMarkdown: rewriteBlobReferences(readStrEmpty(ctx.data, "contentMarkdown"), ctx.blobIdMap),
    noteMarkdown: rawNoteMarkdown !== undefined ? rewriteBlobReferences(rawNoteMarkdown, ctx.blobIdMap) : undefined,
    checked: readBoolOptional(ctx.data, "checked"),
    collapsed: readBoolOptional(ctx.data, "collapsed"),
    mirrorOfNodeId: mappedMirrorId ?? undefined,
  });
  return { path: "/api/v1/outline-nodes", body, extractId: (json) => extractNestedId(json, "node") };
}

function parseProjectSlug(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(raw) ? raw : undefined;
}

function parseProjectKeyPrefix(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const upper = raw.toUpperCase();
  return /^[A-Z][A-Z0-9]{1,7}$/.test(upper) ? upper : undefined;
}

function parseProjectStatusValue(raw: string | undefined): string | undefined {
  return resolveMigrationProjectStatus(raw);
}

function mapOptionalDocumentId(
  ctx: CommitRequestContext,
  field: string,
  label: string,
): string | undefined {
  const mapped = mapEntityIdOrThrow(
    ctx.entityIdMap,
    CORE_ENTITY_TYPES.byKey.Document,
    readNonEmptyStr(ctx.data, field),
    label,
  );
  return mapped ?? undefined;
}

function buildProjectCommit(ctx: CommitRequestContext): CommitRequestSpec {
  const rawStatus = readNonEmptyStr(ctx.data, "status") ?? readNonEmptyStr(ctx.data, "statusId");
  const body = compactRecord({
    spaceId: requireMappedSpaceId(ctx),
    name:
      readNonEmptyStr(ctx.data, "name") ??
      readNonEmptyStr(ctx.data, "title") ??
      ctx.entity.entityId,
    summary: readStrEmpty(ctx.data, "summary"),
    status: parseProjectStatusValue(rawStatus),
    slug: parseProjectSlug(readNonEmptyStr(ctx.data, "slug")),
    keyPrefix: parseProjectKeyPrefix(readNonEmptyStr(ctx.data, "keyPrefix")),
    icon: readNonEmptyStr(ctx.data, "icon"),
    color: readNonEmptyStr(ctx.data, "color"),
    startDate: readNonEmptyStr(ctx.data, "startDate"),
    targetDate: readNonEmptyStr(ctx.data, "targetDate"),
    sortOrder: readInteger(ctx.data, "sortOrder"),
    properties: remapInboxRefs(readPlainRecord(ctx.data, "properties"), ctx.targetInboxSpaceId),
    leadId: readNonEmptyStr(ctx.data, "leadId"),
    descriptionDocId: mapOptionalDocumentId(ctx, "descriptionDocId", "project.descriptionDocId"),
  });
  return {
    path: "/api/v1/projects",
    body,
    extractId: (json) => extractNestedId(json, "project"),
  };
}

function readTaskScheduleBody(ctx: CommitRequestContext): Record<string, unknown> {
  const scheduledSlot = parseOptional(taskScheduleSlotSchema, readNonEmptyStr(ctx.data, "scheduledSlot"));
  const scheduledEndDate = parseOptional(dailyDateSchema, readNonEmptyStr(ctx.data, "scheduledEndDate"));
  const recurrenceRule = parseOptional(taskRecurrenceRuleSchema, readNonEmptyStr(ctx.data, "recurrenceRule"));
  const recurrenceMode = parseOptional(taskRecurrenceModeSchema, readNonEmptyStr(ctx.data, "recurrenceMode"));
  const sourceKind = parseOptional(taskSourceKindSchema, readNonEmptyStr(ctx.data, "sourceKind"));
  const rawTimezone = readNonEmptyStr(ctx.data, "timezone");
  const timezone = rawTimezone && rawTimezone.length <= 80 ? rawTimezone : undefined;
  const assigneeId = readNonEmptyStr(ctx.data, "assigneeId");
  const milestoneId = mapEntityIdOrThrow(ctx.entityIdMap, CORE_ENTITY_TYPES.byKey.ProjectMilestone, readNonEmptyStr(ctx.data, "milestoneId"), "task.milestoneId");
  return {
    dueTimeMin: readScheduledMinute(ctx.data, "dueTimeMin"),
    scheduledEndDate,
    scheduledSlot,
    scheduledStartMin: readScheduledMinute(ctx.data, "scheduledStartMin"),
    durationMin: readBoundedNumber(ctx.data, "durationMin", 1, 1440),
    timezone,
    properties: readPlainRecord(ctx.data, "properties"),
    recurrenceRule,
    recurrenceMode,
    estimate: readBoundedNumber(ctx.data, "estimate", 0, 10_000),
    assigneeId,
    milestoneId: milestoneId ?? undefined,
    sourceKind,
  };
}

function buildTaskCommit(ctx: CommitRequestContext): CommitRequestSpec {
  const rawStatusId = readNonEmptyStr(ctx.data, "statusId");
  const completedAt = readNonEmptyStr(ctx.data, "completedAt");
  const canceledAt = readNonEmptyStr(ctx.data, "canceledAt");
  const mappedSpaceId = requireMappedSpaceId(ctx);
  const projectId = mapEntityIdOrThrow(ctx.entityIdMap, CORE_ENTITY_TYPES.byKey.Project, readNonEmptyStr(ctx.data, "projectId"), "task.projectId");
  const matchedState = resolveMigrationWorkflowState(ctx.workflowStates, rawStatusId, completedAt, canceledAt, { spaceId: mappedSpaceId, projectId });
  if (rawStatusId && !matchedState) {
    throw createHttpError(422, "UNMAPPED_WORKFLOW_STATE", `Task "${ctx.entity.entityId}" statusId "${rawStatusId}" could not be mapped to any remote workflow state`);
  }
  const rawPriority = readNonEmptyStr(ctx.data, "priority");
  const orderKey = readNonEmptyStr(ctx.data, "orderKey");
  const parentTaskId = mapEntityIdOrThrow(ctx.entityIdMap, CORE_ENTITY_TYPES.byKey.Task, readNonEmptyStr(ctx.data, "parentTaskId"), "task.parentTaskId");
  const shouldComplete = Boolean(completedAt) || matchedState?.category === WORKFLOW_STATE_CATEGORIES.byKey.Completed;
  const shouldCancel = Boolean(canceledAt) || matchedState?.category === WORKFLOW_STATE_CATEGORIES.byKey.Canceled;
  const postCreate: CommitPostCreateAction[] = [];
  if (shouldComplete) postCreate.push({ kind: "complete_task" });
  if (shouldCancel) postCreate.push({ kind: "cancel_task" });
  const body = compactRecord({
    spaceId: mappedSpaceId,
    title: readNonEmptyStr(ctx.data, "title") ?? ctx.entity.entityId,
    statusId: matchedState?.id,
    priority: rawPriority && TASK_PRIORITIES.is(rawPriority) ? rawPriority : undefined,
    orderKey: orderKey && isValidOrderKey(orderKey) ? orderKey : undefined,
    projectId,
    parentTaskId,
    dueDate: readNonEmptyStr(ctx.data, "dueDate") ?? null,
    scheduledDate: readNonEmptyStr(ctx.data, "scheduledDate") ?? null,
    descriptionMarkdown: rewriteBlobReferences(readStrEmpty(ctx.data, "descriptionMarkdown"), ctx.blobIdMap),
    tags: readStrArray(ctx.data, "tags"),
    parseQuickSyntax: false,
    ...readTaskScheduleBody(ctx),
  });
  body["properties"] = remapInboxRefs(body["properties"], ctx.targetInboxSpaceId);
  if (body["properties"] === undefined) delete body["properties"];
  return {
    path: "/api/v1/tasks",
    body,
    extractId: (json) => extractNestedId(json, "task"),
    ...(postCreate.length > 0 ? { postCreate } : {}),
  };
}

const VALID_ENTITY_LINK_RELATION_KINDS: ReadonlySet<string> = new Set(
  ENTITY_LINK_RELATION_KINDS.values,
);

function parseEntityLinkAnchor(ctx: CommitRequestContext): Record<string, unknown> | undefined {
  const raw = ctx.data["anchor"];
  if (raw === null || raw === undefined) return undefined;
  const parsed = entityLinkAnchorSchema.safeParse(raw);
  if (!parsed.success) throw createHttpError(422, "INVALID_ENTITY_LINK_ANCHOR", `Entity link "${ctx.entity.entityId}" has an invalid anchor payload`);
  return parsed.data;
}

function buildEntityLinkCommit(ctx: CommitRequestContext): CommitRequestSpec {
  const docType = CORE_ENTITY_TYPES.byKey.Document;
  const srcType = readNonEmptyStr(ctx.data, "srcType") ?? docType;
  const dstType = readNonEmptyStr(ctx.data, "dstType") ?? docType;
  const rawKind = readNonEmptyStr(ctx.data, "relationKind");
  const relationKind = rawKind && VALID_ENTITY_LINK_RELATION_KINDS.has(rawKind) ? rawKind : ENTITY_LINK_RELATION_KINDS.byKey.RelatesTo;
  const srcId = mapEntityIdOrThrow(ctx.entityIdMap, srcType, readNonEmptyStr(ctx.data, "srcId"), "entity_link.srcId");
  if (!srcId) throw createHttpError(409, "MISSING_ENTITY_MAPPING", `Entity link "${ctx.entity.entityId}" is missing srcId`);
  const dstId = mapEntityIdOrThrow(ctx.entityIdMap, dstType, readNonEmptyStr(ctx.data, "dstId"), "entity_link.dstId");
  const dstUnresolvedKey = readNonEmptyStr(ctx.data, "dstUnresolvedKey");
  const anchor = parseEntityLinkAnchor(ctx);
  const reanchorStatus = parseOptional(entityLinkReanchorStatusSchema, readNonEmptyStr(ctx.data, "reanchorStatus"));
  const postCreate: CommitPostCreateAction[] = [];
  if (reanchorStatus && reanchorStatus !== ENTITY_LINK_REANCHOR_STATUSES.byKey.Anchored) {
    postCreate.push({ kind: "patch_entity_link", body: { reanchorStatus } });
  }
  const body = compactRecord({
    srcType,
    srcId,
    dstType,
    dstId,
    dstUnresolvedKey: dstId === null && dstUnresolvedKey ? dstUnresolvedKey : undefined,
    relationKind,
    anchor,
  });
  return {
    path: "/api/v1/entity-links",
    body,
    extractId: (json) => {
      if (isPlainRecord(json)) {
        if (isPlainRecord(json["link"]) && typeof json["link"]["id"] === "string" && json["link"]["id"].trim()) return json["link"]["id"];
        if (isPlainRecord(json["entityLink"]) && typeof json["entityLink"]["id"] === "string" && json["entityLink"]["id"].trim()) return json["entityLink"]["id"];
      }
      return extractNestedId(json, "link");
    },
    ...(postCreate.length > 0 ? { postCreate } : {}),
  };
}

function buildCustomObjectCommit(ctx: CommitRequestContext): CommitRequestSpec {
  const coverLocal = readNonEmptyStr(ctx.data, "coverBlobId");
  const coverRemote = coverLocal ? (ctx.blobIdMap.get(coverLocal) ?? null) : null;
  if (coverLocal && !coverRemote) {
    throw createHttpError(409, "MISSING_ENTITY_MAPPING", `Missing remote blob mapping for custom object coverBlobId "${coverLocal}"`);
  }
  const nestedData = ctx.data["data"];
  const body = compactRecord({
    typeId: ctx.entityType,
    spaceId: requireMappedSpaceId(ctx),
    title: readNonEmptyStr(ctx.data, "title") ?? ctx.entity.entityId,
    summary: readStrEmpty(ctx.data, "summary"),
    icon: readNonEmptyStr(ctx.data, "icon"),
    data: isPlainRecord(nestedData) ? remapInboxRefs(nestedData, ctx.targetInboxSpaceId) : {},
    tags: readStrArray(ctx.data, "tags"),
    coverBlobId: coverRemote ?? undefined,
  });
  return { path: "/api/v1/objects", body, extractId: (json) => extractNestedId(json, "object") };
}

const COMMIT_BUILDERS: Readonly<Record<string, (ctx: CommitRequestContext) => CommitRequestSpec>> = {
  [CORE_ENTITY_TYPES.byKey.Space]: buildSpaceCommit,
  [CORE_ENTITY_TYPES.byKey.Document]: buildDocumentCommit,
  [CORE_ENTITY_TYPES.byKey.OutlineNode]: buildOutlineNodeCommit,
  [CORE_ENTITY_TYPES.byKey.Project]: buildProjectCommit,
  [CORE_ENTITY_TYPES.byKey.Task]: buildTaskCommit,
  [CORE_ENTITY_TYPES.byKey.EntityLink]: buildEntityLinkCommit,
};

export function resolveCommitRequest(input: {
  readonly entityType: string;
  readonly entity: StoredSyncEntity;
  readonly blobIdMap: ReadonlyMap<string, string>;
  readonly entityIdMap: ReadonlyMap<string, string>;
  readonly workflowStates: readonly MigrationWorkflowState[];
  readonly targetInboxSpaceId?: string | null | undefined;
}): CommitRequestSpec {
  const data = isPlainRecord(input.entity.data) ? input.entity.data : {};
  const needsMappedSpace =
    input.entityType !== CORE_ENTITY_TYPES.byKey.Space &&
    input.entityType !== CORE_ENTITY_TYPES.byKey.EntityLink;
  const rawSpaceId = needsMappedSpace ? (input.entity.spaceId ?? readNonEmptyStr(data, "spaceId") ?? null) : null;
  const ctx: CommitRequestContext = {
    entityType: input.entityType,
    entity: input.entity,
    data,
    mappedSpaceId: mapEntityIdOrThrow(input.entityIdMap, CORE_ENTITY_TYPES.byKey.Space, rawSpaceId, `${input.entityType}.spaceId`),
    targetInboxSpaceId: input.targetInboxSpaceId,
    blobIdMap: input.blobIdMap,
    entityIdMap: input.entityIdMap,
    workflowStates: input.workflowStates,
  };
  const builder = COMMIT_BUILDERS[input.entityType];
  return builder ? builder(ctx) : buildCustomObjectCommit(ctx);
}

export function extractDocumentCommitId(json: unknown, localEntityId: string): string {
  if (isPlainRecord(json)) {
    const canonical = readNonEmptyStr(json, "canonicalEntityId") ?? readNonEmptyStr(json, "canonicalDocumentId");
    if (canonical) {
      return resolveSyncPushConflictRemap({
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        localEntityId,
        canonicalEntityId: canonical,
        pushStatus: json["status"] === SYNC_MUTATION_STATUSES.byKey.Redirected ? SYNC_MUTATION_STATUSES.byKey.Redirected : undefined,
      }).resolvedEntityId;
    }
  }
  return extractNestedId(json, "document");
}

export function extractTaskAssignedFields(json: unknown): ReconciledTaskAssignedFields | null {
  if (!isPlainRecord(json)) return null;
  let src: Record<string, unknown> | null = null;
  if (isPlainRecord(json["assignedFields"])) src = json["assignedFields"];
  else if (isPlainRecord(json["task"])) src = json["task"];
  if (!src) return null;
  const sequenceNumber = readNonNegInt(src["sequenceNumber"]);
  const taskKey = readNonEmptyStr(src, "taskKey") ?? null;
  return sequenceNumber === null && taskKey === null ? null : { sequenceNumber, taskKey };
}

export interface EntityAttachmentTarget {
  readonly key: string;
  readonly entityType: Extract<EntityType, "document"> | Extract<EntityType, "task">;
  readonly localEntityId: string;
  readonly remoteEntityId: string;
  readonly localBlobId: string;
  readonly remoteBlobId: string;
}

export function formatAttachmentBindKey(
  entityType: Extract<EntityType, "document"> | Extract<EntityType, "task">,
  remoteEntityId: string,
  remoteBlobId: string,
): string {
  return `${entityType}:${remoteEntityId}:${remoteBlobId}`;
}

export function collectInlineBlobBindKeys(
  entityType: string,
  remoteEntityId: string,
  body: Record<string, unknown>,
): string[] {
  let field: string | null = null;
  if (entityType === CORE_ENTITY_TYPES.byKey.Document) field = "contentMarkdown";
  else if (entityType === CORE_ENTITY_TYPES.byKey.Task) field = "descriptionMarkdown";
  const text = field ? body[field] : undefined;
  if (typeof text !== "string" || !text.includes("att_")) return [];
  const targetType = entityType === CORE_ENTITY_TYPES.byKey.Task ? "task" : "document";
  return [...new Set(extractReferencedBlobIds(text))].map((blobId) =>
    formatAttachmentBindKey(targetType, remoteEntityId, blobId),
  );
}

export function collectReferencedAttachmentTargets(
  entities: readonly StoredSyncEntity[],
  blobIdMap: ReadonlyMap<string, string>,
  entityIdMap: ReadonlyMap<string, string>,
): EntityAttachmentTarget[] {
  const targets: EntityAttachmentTarget[] = [];
  const seen = new Set<string>();
  for (const entity of entities) {
    if (entity.entityType !== CORE_ENTITY_TYPES.byKey.Document && entity.entityType !== CORE_ENTITY_TYPES.byKey.Task) continue;
    const data = isPlainRecord(entity.data) ? entity.data : {};
    const refs = readStrArray(data, "referencedAttachmentIds").map((s) => s.trim()).filter(Boolean);
    if (refs.length === 0) continue;
    const targetType = entity.entityType === CORE_ENTITY_TYPES.byKey.Task ? "task" : "document";
    const remoteEntityId = mapEntityIdOrThrow(entityIdMap, entity.entityType, entity.entityId, `${entity.entityType}.referencedAttachmentIds`);
    if (!remoteEntityId) continue;
    for (const localBlobId of refs) {
      const remoteBlobId = blobIdMap.get(localBlobId);
      if (!remoteBlobId) {
        throw createHttpError(409, "MISSING_ENTITY_MAPPING", `Missing remote blob mapping for referencedAttachmentIds "${localBlobId}"`);
      }
      const key = formatAttachmentBindKey(targetType, remoteEntityId, remoteBlobId);
      if (seen.has(key)) continue;
      seen.add(key);
      targets.push({ key, entityType: targetType, localEntityId: entity.entityId, remoteEntityId, localBlobId, remoteBlobId });
    }
  }
  return targets;
}

export function collectOutlineNodeDeferredPatches(
  entities: readonly StoredSyncEntity[],
  entityIdMap: ReadonlyMap<string, string>,
): Array<{ readonly localId: string; readonly remoteId: string; readonly body: Record<string, unknown> }> {
  const out: Array<{ readonly localId: string; readonly remoteId: string; readonly body: Record<string, unknown> }> = [];
  for (const entity of entities) {
    if (entity.entityType !== CORE_ENTITY_TYPES.byKey.OutlineNode || !isPlainRecord(entity.data)) continue;
    const rolledOverLocal = readNonEmptyStr(entity.data, "rolledOverToDocId");
    const embeddedRaw = entity.data["embeddedEntity"];
    if (!rolledOverLocal && (embeddedRaw === null || embeddedRaw === undefined)) continue;
    const remoteId = mapEntityIdOrThrow(entityIdMap, CORE_ENTITY_TYPES.byKey.OutlineNode, entity.entityId, "outline_node.deferredPatch.nodeId");
    if (!remoteId) continue;
    const body: Record<string, unknown> = {};
    if (rolledOverLocal) {
      body["rolledOverToDocId"] = mapEntityIdOrThrow(entityIdMap, CORE_ENTITY_TYPES.byKey.Document, rolledOverLocal, "outline_node.rolledOverToDocId");
    }
    if (embeddedRaw !== null && embeddedRaw !== undefined) {
      const embType = isPlainRecord(embeddedRaw) ? readNonEmptyStr(embeddedRaw, "entityType") : undefined;
      const embLocalId = isPlainRecord(embeddedRaw) ? readNonEmptyStr(embeddedRaw, "entityId") : undefined;
      if (!embType || !embLocalId) {
        throw createHttpError(422, "INVALID_EMBEDDED_ENTITY", `Outline node "${entity.entityId}" has an invalid embeddedEntity payload`);
      }
      body["embeddedEntity"] = {
        entityType: embType,
        entityId: mapEntityIdOrThrow(entityIdMap, embType, embLocalId, "outline_node.embeddedEntity.entityId"),
      };
    }
    out.push({ localId: entity.entityId, remoteId, body });
  }
  return out;
}

export function collectProjectTagReplacements(
  entities: readonly StoredSyncEntity[],
  entityIdMap: ReadonlyMap<string, string>,
): Array<{ readonly localId: string; readonly remoteId: string; readonly tags: string[] }> {
  const out: Array<{ readonly localId: string; readonly remoteId: string; readonly tags: string[] }> = [];
  for (const entity of entities) {
    if (entity.entityType !== CORE_ENTITY_TYPES.byKey.Project || !isPlainRecord(entity.data)) continue;
    const tags = [...new Set(readStrArray(entity.data, "tags").map((t) => t.trim()).filter(Boolean))];
    if (tags.length === 0) continue;
    const remoteId = mapEntityIdOrThrow(entityIdMap, CORE_ENTITY_TYPES.byKey.Project, entity.entityId, "project.tags.projectId");
    if (!remoteId) continue;
    out.push({ localId: entity.entityId, remoteId, tags });
  }
  return out;
}

export interface DeferredGuidancePlan {
  readonly docTargetsToAttest: Array<{ readonly localId: string; readonly remoteId: string }>;
  readonly spacePatches: Array<{ readonly localId: string; readonly remoteId: string; readonly guidanceDocId: string }>;
  readonly projectPatches: Array<{ readonly localId: string; readonly remoteId: string; readonly guidanceDocId: string }>;
}

export function collectDeferredGuidancePlan(
  entities: readonly StoredSyncEntity[],
  entityIdMap: ReadonlyMap<string, string>,
): DeferredGuidancePlan {
  const docType = CORE_ENTITY_TYPES.byKey.Document;
  const spacePatches: DeferredGuidancePlan["spacePatches"] = [];
  const projectPatches: DeferredGuidancePlan["projectPatches"] = [];
  const attestIds = new Map<string, string>();
  const addAttest = (localDocId: string, remoteDocId: string): void => {
    if (!attestIds.has(localDocId)) attestIds.set(localDocId, remoteDocId);
  };
  for (const entity of entities) {
    if (!isPlainRecord(entity.data)) continue;
    if (entity.entityType === docType) {
      const hasAttest = Boolean(readNonEmptyStr(entity.data, "ownerAttestedAt") ?? readNonEmptyStr(entity.data, "ownerAttestedHash"));
      const isTrashed = Boolean(readNonEmptyStr(entity.data, "trashedAt"));
      const isArticle = (readNonEmptyStr(entity.data, "kind") ?? DOCUMENT_KINDS.byKey.Article) === DOCUMENT_KINDS.byKey.Article;
      if (hasAttest && !isTrashed && isArticle) {
        const remoteDocId = entityIdMap.get(`${docType}:${entity.entityId}`);
        if (remoteDocId) addAttest(entity.entityId, remoteDocId);
      }
      continue;
    }
    const isSpace = entity.entityType === CORE_ENTITY_TYPES.byKey.Space;
    const isProject = entity.entityType === CORE_ENTITY_TYPES.byKey.Project;
    if (!isSpace && !isProject) continue;
    const localDocId = readNonEmptyStr(entity.data, "guidanceDocId");
    if (!localDocId) continue;
    const label = isSpace ? "space" : "project";
    const remoteOwnerId = mapEntityIdOrThrow(entityIdMap, entity.entityType, entity.entityId, `${label}.guidanceDocId.${label}Id`);
    const remoteDocId = mapEntityIdOrThrow(entityIdMap, docType, localDocId, `${label}.guidanceDocId`);
    if (!remoteOwnerId || !remoteDocId) continue;
    addAttest(localDocId, remoteDocId);
    (isSpace ? spacePatches : projectPatches).push({ localId: entity.entityId, remoteId: remoteOwnerId, guidanceDocId: remoteDocId });
  }
  return {
    docTargetsToAttest: [...attestIds.entries()].map(([localId, remoteId]) => ({ localId, remoteId })),
    spacePatches,
    projectPatches,
  };
}

export function extractNestedId(json: unknown, key: string): string {
  if (!isPlainRecord(json)) throw createHttpError(502, "INVALID_REMOTE_RESPONSE", `Remote response for "${key}" is not a JSON object`);
  const nested = json[key];
  if (isPlainRecord(nested) && typeof nested["id"] === "string" && nested["id"].trim()) return nested["id"];
  if (typeof json["id"] === "string" && json["id"].trim()) return json["id"];
  throw createHttpError(502, "INVALID_REMOTE_RESPONSE", `Remote response missing valid "${key}.id"`);
}
