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
  isPlainRecord,
  isValidOrderKey,
  TASK_PRIORITIES,
  taskRecurrenceModeSchema,
  taskRecurrenceRuleSchema,
  taskScheduleSlotSchema,
  taskSourceKindSchema,
  WORKFLOW_STATE_CATEGORIES,
} from "@inkade/core";
import type { StoredSyncEntity } from "@inkade/sync-engine";
import {
  resolveMigrationProjectStatus,
  resolveMigrationWorkflowState,
  type MigrationWorkflowState,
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
  return typeof val === "string" ? val : undefined;
}

function readStrEmpty(data: Record<string, unknown>, key: string): string {
  const val = data[key];
  return typeof val === "string" ? val : "";
}

function readStrArray(data: Record<string, unknown>, key: string): string[] {
  const val = data[key];
  return Array.isArray(val) ? val.filter((v): v is string => typeof v === "string") : [];
}

function readPlainRecord(
  data: Record<string, unknown>,
  key: string,
): Record<string, unknown> | undefined {
  const val = data[key];
  return isPlainRecord(val) ? val : undefined;
}

function readInteger(data: Record<string, unknown>, key: string): number | undefined {
  const val = data[key];
  return typeof val === "number" && Number.isInteger(val) ? val : undefined;
}

function readBoundedNumber(
  data: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
): number | undefined {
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

export function mapEntityIdOrThrow(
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

export interface CommitRequestContext {
  readonly entityType: string;
  readonly entity: StoredSyncEntity;
  readonly data: Record<string, unknown>;
  readonly mappedSpaceId: string | null;
  readonly blobIdMap: ReadonlyMap<string, string>;
  readonly entityIdMap: ReadonlyMap<string, string>;
  readonly workflowStates: readonly MigrationWorkflowState[];
}

export type CommitPostCreateAction =
  | { readonly kind: "complete_task" }
  | { readonly kind: "cancel_task" }
  | { readonly kind: "trash_task" }
  | { readonly kind: "archive_space" }
  | { readonly kind: "archive_project" }
  | { readonly kind: "trash_document" }
  | { readonly kind: "patch_entity_link"; readonly body: Record<string, unknown> };

export interface CommitRequestSpec {
  readonly path: string;
  readonly body: Record<string, unknown>;
  readonly extractId: (json: unknown) => string;
  readonly postCreate?: readonly CommitPostCreateAction[] | undefined;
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

function buildSpaceCommit(ctx: CommitRequestContext): CommitRequestSpec {
  const spaceType = CORE_ENTITY_TYPES.byKey.Space;
  const postCreate: CommitPostCreateAction[] = [];
  if (readNonEmptyStr(ctx.data, "archivedAt")) {
    postCreate.push({ kind: "archive_space" });
  }
  const body = compactRecord({
    name: readNonEmptyStr(ctx.data, "name") ?? ctx.entity.entityId,
    slug: readNonEmptyStr(ctx.data, "slug") ?? ctx.entity.entityId,
    parentId: mapEntityIdOrThrow(
      ctx.entityIdMap,
      spaceType,
      readNonEmptyStr(ctx.data, "parentId"),
      "space.parentId",
    ),
    icon: readNonEmptyStr(ctx.data, "icon"),
    color: readNonEmptyStr(ctx.data, "color"),
    defaultKind: readNonEmptyStr(ctx.data, "defaultKind"),
    sortOrder: readInteger(ctx.data, "sortOrder"),
  });
  return {
    path: "/api/v1/spaces",
    body,
    extractId: (json) => extractNestedId(json, "space"),
    ...(postCreate.length > 0 ? { postCreate } : {}),
  };
}

function parseDocumentSlug(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const parsed = documentSlugSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  return /^[\x21-\x7E]+$/.test(parsed.data) ? parsed.data : undefined;
}

function buildDocumentCommit(ctx: CommitRequestContext): CommitRequestSpec {
  const rawMd = readStrEmpty(ctx.data, "contentMarkdown");
  const postCreate: CommitPostCreateAction[] = [];
  if (readNonEmptyStr(ctx.data, "trashedAt")) {
    postCreate.push({ kind: "trash_document" });
  }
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
    properties: readPlainRecord(ctx.data, "properties"),
    sourceMeta: readPlainRecord(ctx.data, "sourceMeta"),
  });
  return {
    path: "/api/v1/documents",
    body,
    extractId: (json) => extractNestedId(json, "document"),
    ...(postCreate.length > 0 ? { postCreate } : {}),
  };
}

function buildOutlineNodeCommit(ctx: CommitRequestContext): CommitRequestSpec {
  const docType = CORE_ENTITY_TYPES.byKey.Document;
  const rawDocId =
    readNonEmptyStr(ctx.data, "documentId") ??
    (ctx.entity.scopeRootId ? ctx.entity.scopeRootId.trim() : undefined);
  const mappedDocId = mapEntityIdOrThrow(
    ctx.entityIdMap,
    docType,
    rawDocId,
    "outline_node.documentId",
  );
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
  const orderKey = readNonEmptyStr(ctx.data, "orderKey");
  const body = compactRecord({
    documentId: mappedDocId,
    parentNodeId: mappedParentId,
    orderKey: orderKey && isValidOrderKey(orderKey) ? orderKey : undefined,
    contentMarkdown: rewriteBlobReferences(
      readStrEmpty(ctx.data, "contentMarkdown"),
      ctx.blobIdMap,
    ),
    noteMarkdown: readStr(ctx.data, "noteMarkdown"),
    checked: typeof ctx.data["checked"] === "boolean" ? ctx.data["checked"] : undefined,
  });
  return {
    path: "/api/v1/outline-nodes",
    body,
    extractId: (json) => extractNestedId(json, "node"),
  };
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
  const postCreate: CommitPostCreateAction[] = [];
  if (readNonEmptyStr(ctx.data, "archivedAt") || rawStatus?.toLowerCase() === "archived") {
    postCreate.push({ kind: "archive_project" });
  }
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
    properties: readPlainRecord(ctx.data, "properties"),
    leadId: readNonEmptyStr(ctx.data, "leadId"),
    descriptionDocId: mapOptionalDocumentId(ctx, "descriptionDocId", "project.descriptionDocId"),
    guidanceDocId: mapOptionalDocumentId(ctx, "guidanceDocId", "project.guidanceDocId"),
  });
  return {
    path: "/api/v1/projects",
    body,
    extractId: (json) => extractNestedId(json, "project"),
    ...(postCreate.length > 0 ? { postCreate } : {}),
  };
}

function readTaskScheduleBody(ctx: CommitRequestContext): Record<string, unknown> {
  const scheduledSlot = parseOptional(
    taskScheduleSlotSchema,
    readNonEmptyStr(ctx.data, "scheduledSlot"),
  );
  const scheduledEndDate = parseOptional(
    dailyDateSchema,
    readNonEmptyStr(ctx.data, "scheduledEndDate"),
  );
  const recurrenceRule = parseOptional(
    taskRecurrenceRuleSchema,
    readNonEmptyStr(ctx.data, "recurrenceRule"),
  );
  const recurrenceMode = parseOptional(
    taskRecurrenceModeSchema,
    readNonEmptyStr(ctx.data, "recurrenceMode"),
  );
  const sourceKind = parseOptional(
    taskSourceKindSchema,
    readNonEmptyStr(ctx.data, "sourceKind"),
  );
  const rawTimezone = readNonEmptyStr(ctx.data, "timezone");
  const timezone = rawTimezone && rawTimezone.length <= 80 ? rawTimezone : undefined;
  const assigneeId = readNonEmptyStr(ctx.data, "assigneeId");
  const milestoneId = mapEntityIdOrThrow(
    ctx.entityIdMap,
    CORE_ENTITY_TYPES.byKey.ProjectMilestone,
    readNonEmptyStr(ctx.data, "milestoneId"),
    "task.milestoneId",
  );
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
  const matchedState = resolveMigrationWorkflowState(
    ctx.workflowStates,
    rawStatusId,
    completedAt,
    canceledAt,
  );
  const rawPriority = readNonEmptyStr(ctx.data, "priority");
  const orderKey = readNonEmptyStr(ctx.data, "orderKey");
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
  const shouldCancel =
    Boolean(canceledAt) ||
    matchedState?.category === WORKFLOW_STATE_CATEGORIES.byKey.Canceled;
  const postCreate: CommitPostCreateAction[] = [];
  if (shouldComplete) postCreate.push({ kind: "complete_task" });
  if (shouldCancel) postCreate.push({ kind: "cancel_task" });
  if (readNonEmptyStr(ctx.data, "trashedAt")) postCreate.push({ kind: "trash_task" });
  const body = compactRecord({
    spaceId: requireMappedSpaceId(ctx),
    title: readNonEmptyStr(ctx.data, "title") ?? ctx.entity.entityId,
    statusId: matchedState?.id,
    priority: rawPriority && TASK_PRIORITIES.is(rawPriority) ? rawPriority : undefined,
    orderKey: orderKey && isValidOrderKey(orderKey) ? orderKey : undefined,
    projectId,
    parentTaskId,
    dueDate: readNonEmptyStr(ctx.data, "dueDate") ?? null,
    scheduledDate: readNonEmptyStr(ctx.data, "scheduledDate") ?? null,
    descriptionMarkdown: rewriteBlobReferences(
      readStrEmpty(ctx.data, "descriptionMarkdown"),
      ctx.blobIdMap,
    ),
    tags: readStrArray(ctx.data, "tags"),
    parseQuickSyntax: false,
    ...readTaskScheduleBody(ctx),
  });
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
  if (!parsed.success) {
    throw createHttpError(
      422,
      "INVALID_ENTITY_LINK_ANCHOR",
      `Entity link "${ctx.entity.entityId}" has an invalid anchor payload`,
    );
  }
  return parsed.data;
}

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
  const anchor = parseEntityLinkAnchor(ctx);
  const reanchorStatus = parseOptional(
    entityLinkReanchorStatusSchema,
    readNonEmptyStr(ctx.data, "reanchorStatus"),
  );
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
        if (
          isPlainRecord(json["link"]) &&
          typeof json["link"]["id"] === "string" &&
          json["link"]["id"].trim()
        ) {
          return json["link"]["id"];
        }
        if (
          isPlainRecord(json["entityLink"]) &&
          typeof json["entityLink"]["id"] === "string" &&
          json["entityLink"]["id"].trim()
        ) {
          return json["entityLink"]["id"];
        }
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
    throw createHttpError(
      409,
      "MISSING_ENTITY_MAPPING",
      `Missing remote blob mapping for custom object coverBlobId "${coverLocal}"`,
    );
  }
  const nestedData = ctx.data["data"];
  const icon = readNonEmptyStr(ctx.data, "icon");
  const body = compactRecord({
    typeId: ctx.entityType,
    spaceId: requireMappedSpaceId(ctx),
    title: readNonEmptyStr(ctx.data, "title") ?? ctx.entity.entityId,
    summary: readStrEmpty(ctx.data, "summary"),
    icon,
    data: isPlainRecord(nestedData) ? nestedData : {},
    tags: readStrArray(ctx.data, "tags"),
    coverBlobId: coverRemote ?? undefined,
  });
  return {
    path: "/api/v1/objects",
    body,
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

export function resolveCommitRequest(input: {
  readonly entityType: string;
  readonly entity: StoredSyncEntity;
  readonly blobIdMap: ReadonlyMap<string, string>;
  readonly entityIdMap: ReadonlyMap<string, string>;
  readonly workflowStates: readonly MigrationWorkflowState[];
}): CommitRequestSpec {
  const data = isPlainRecord(input.entity.data) ? input.entity.data : {};
  const needsMappedSpace =
    input.entityType !== CORE_ENTITY_TYPES.byKey.Space &&
    input.entityType !== CORE_ENTITY_TYPES.byKey.EntityLink;
  let rawSpaceId: string | null = null;
  if (needsMappedSpace) {
    rawSpaceId = input.entity.spaceId ?? readNonEmptyStr(data, "spaceId") ?? null;
  }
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

export function extractNestedId(json: unknown, key: string): string {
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
