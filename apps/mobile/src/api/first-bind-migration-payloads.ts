import {
  CORE_ENTITY_TYPES, DOCUMENT_KINDS, DOCUMENT_VISIBILITIES, ENTITY_LINK_REANCHOR_STATUSES,
  ENTITY_LINK_RELATION_KINDS, ID_PREFIXES, OBJECT_BLOB_ROLES, SYNC_LIFECYCLE_TRANSITIONS, SYNC_MUTATION_STATUSES,
  SYNC_OP_NAMES, TASK_PRIORITIES, WORKFLOW_STATE_CATEGORIES, asAttachmentId, dailyDateSchema, documentSlugSchema,
  documentStatusSchema, entityLinkAnchorSchema, entityLinkReanchorStatusSchema,
  isBuiltinSeedSpaceId, isClientDeterministicId, isPlainRecord, isSystemSpaceId, isValidOrderKey,
  normalizeTagKey, taskRecurrenceModeSchema, taskRecurrenceRuleSchema, taskScheduleSlotSchema,
  taskSourceKindSchema, type AttachmentId, type DocumentId,
  type EntityType, type LinkId, type ObjectId, type OpenObjectUpsertPayload,
  type ProjectId, type SpaceId, type SyncMutationOp,
  type SyncOutlineBatchOperation, type TaskId,
} from "@inkade/core";
import {
  SYNC_LOCAL_INBOX_SPACE_ID, createClientDeterministicId, getEntitySyncMetadata,
  remapSyncEntityReferences, resolveSyncPushConflictRemap, sha256Hex,
} from "@inkade/core/pure";
import { rewriteMarkdownAttachmentsAndLinks, type MigrationOpBuildContext } from "@inkade/migration-core";
import type { StoredSyncEntity } from "@inkade/sync-engine";
import {
  resolveMigrationProjectStatus, resolveMigrationWorkflowState, sortEntitiesTopologically,
  type MigrationWorkflowState, type ReconciledTaskAssignedFields,
} from "./first-bind-migration-helpers.ts";

export interface MigrationHttpError extends Error { readonly status: number; readonly code: string; }

export function createHttpError(status: number, code: string, message: string): MigrationHttpError {
  const err = new Error(message) as MigrationHttpError;
  err.name = "MigrationHttpError";
  Object.defineProperty(err, "status", { value: status, enumerable: true });
  Object.defineProperty(err, "code", { value: code, enumerable: true });
  return err;
}

export const readNonEmptyStr = (data: Record<string, unknown>, key: string): string | undefined =>
  typeof data[key] === "string" && data[key].trim().length > 0 ? data[key].trim() : undefined;
const readStr = (d: Record<string, unknown>, k: string): string | undefined => (typeof d[k] === "string" ? d[k] : undefined);
const readStrEmpty = (d: Record<string, unknown>, k: string): string => (typeof d[k] === "string" ? d[k] : "");
const readBool = (d: Record<string, unknown>, k: string): boolean | undefined => (typeof d[k] === "boolean" ? d[k] : undefined);
const readStrArr = (d: Record<string, unknown>, k: string): string[] => (Array.isArray(d[k]) ? d[k].filter((v): v is string => typeof v === "string") : []);
const readObj = (d: Record<string, unknown>, k: string): Record<string, unknown> | undefined => (isPlainRecord(d[k]) ? d[k] : undefined);
const readInt = (d: Record<string, unknown>, k: string): number | undefined => (typeof d[k] === "number" && Number.isInteger(d[k]) ? d[k] : undefined);
const readNum = (d: Record<string, unknown>, k: string, min: number, max: number): number | undefined =>
  typeof d[k] === "number" && Number.isFinite(d[k]) && d[k] >= min && d[k] <= max ? d[k] : undefined;
const readMinute = (d: Record<string, unknown>, k: string): number | undefined => {
  const v = readInt(d, k); return v !== undefined && v >= 0 && v <= 1439 ? v : undefined;
};
const parseOpt = <T>(schema: { safeParse(x: unknown): { readonly success: true; readonly data: T } | { readonly success: false } }, raw: unknown): T | undefined => {
  if (raw === undefined || raw === null) return undefined;
  const p = schema.safeParse(raw); return p.success ? p.data : undefined;
};
const compact = (rec: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rec)) { if (v !== undefined) out[k] = v; }
  return out;
};

/** Delegates fenced/inline-code-safe attachment rewriting to `@inkade/migration-core`. */
export const rewriteBlobReferences = (markdown: string, blobIdMap: ReadonlyMap<string, string>): string =>
  rewriteMarkdownAttachmentsAndLinks(markdown, blobIdMap);

/** Allocates deterministic ULID replacements for short local IDs failing `assertSyncDeterministicId`. */
export function buildDeterministicEntityIdMap(
  entities: readonly StoredSyncEntity[],
  persistedEntries: readonly (readonly [string, string])[],
): Map<string, string> {
  const idMap = new Map<string, string>(persistedEntries);
  for (const entity of entities) {
    if (idMap.has(entity.entityId)) continue;
    if (entity.entityType === CORE_ENTITY_TYPES.byKey.Space && (entity.entityId === SYNC_LOCAL_INBOX_SPACE_ID || isSystemSpaceId(entity.entityId) || isBuiltinSeedSpaceId(entity.entityId))) continue;
    const prefix = getEntitySyncMetadata(entity.entityType)?.idPrefix ?? null;
    if (!prefix || isClientDeterministicId(prefix, entity.entityId)) continue;
    idMap.set(entity.entityId, createClientDeterministicId(prefix));
  }
  return idMap;
}

function resolveRef(idMap: ReadonlyMap<string, string>, entityType: string, rawId: string | null | undefined, label: string): string | null {
  if (!rawId) return null;
  const trimmed = rawId.trim();
  if (!trimmed) return null;
  const mapped = idMap.get(trimmed) ?? idMap.get(`${entityType}:${trimmed}`);
  if (mapped) return mapped;
  if (entityType === CORE_ENTITY_TYPES.byKey.Space && trimmed === SYNC_LOCAL_INBOX_SPACE_ID) {
    throw createHttpError(409, "MISSING_ENTITY_MAPPING", `Missing remote ID mapping for ${label} "${trimmed}"`);
  }
  return trimmed;
}

const requireSpaceId = (env: SyncOpBuildEnv, data: Record<string, unknown>, label: string): SpaceId => {
  const spaceId = resolveRef(env.context.idMap, CORE_ENTITY_TYPES.byKey.Space, env.entity.spaceId ?? readNonEmptyStr(data, "spaceId") ?? null, label);
  if (!spaceId) throw createHttpError(409, "MISSING_ENTITY_MAPPING", `${label} "${env.entity.entityId}" requires a mapped spaceId`);
  return spaceId as SpaceId;
};
function remapInbox<T>(v: T, inboxId: string | null): T {
  if (!inboxId || v === undefined || v === null) return v;
  return remapSyncEntityReferences(v, new Map(), { fallbackInboxSpaceId: inboxId, localInboxSpaceId: SYNC_LOCAL_INBOX_SPACE_ID, rewriteAttachmentTokens: false });
}

export interface SyncOpBuildEnv {
  readonly entity: StoredSyncEntity; readonly context: MigrationOpBuildContext;
  readonly blobIdMap: ReadonlyMap<string, string>; readonly workflowStates: readonly MigrationWorkflowState[];
  readonly targetInboxSpaceId: string | null;
}

function buildDocumentOps(env: SyncOpBuildEnv, d: Record<string, unknown>): SyncMutationOp[] {
  const rawSlug = readNonEmptyStr(d, "slug");
  const parsedSlug = rawSlug ? parseOpt(documentSlugSchema, rawSlug) : undefined;
  const slug = parsedSlug && /^[\x21-\x7E]+$/.test(parsedSlug) ? parsedSlug : undefined;
  const validRemoteBlobIds = new Set(env.blobIdMap.values());
  const refs = [...new Set(readStrArr(d, "referencedAttachmentIds").map((id) => {
    const trimmed = id.trim();
    return env.blobIdMap.get(trimmed) ?? env.context.idMap.get(trimmed) ?? (validRemoteBlobIds.has(trimmed) ? trimmed : undefined);
  }).filter((id): id is string => Boolean(id)))].map((id) => asAttachmentId(id));
  const spaceId = requireSpaceId(env, d, "document.spaceId");
  const kind = readNonEmptyStr(d, "kind") ?? DOCUMENT_KINDS.byKey.Article;
  const nextContentMarkdown = env.context.rewrittenMarkdown ?? rewriteBlobReferences(readStrEmpty(d, "contentMarkdown"), env.blobIdMap);
  const properties = remapInbox(readObj(d, "properties"), env.targetInboxSpaceId);
  const sourceMeta = remapInbox(readObj(d, "sourceMeta"), env.targetInboxSpaceId);
  if (env.context.isRedirectRewrite) {
    const ops: SyncMutationOp[] = [];
    const docState = env.context.targetDocumentState;
    if (kind !== DOCUMENT_KINDS.byKey.Outline && docState) {
      const baseMarkdown = docState.contentMarkdown === undefined ? "" : docState.contentMarkdown;
      const baseSha = (docState.contentSha256 ? docState.contentSha256 : sha256Hex(baseMarkdown)).toLowerCase();
      const nextSha = sha256Hex(nextContentMarkdown).toLowerCase();
      if (nextSha !== baseSha) {
        ops.push({
          op: SYNC_OP_NAMES.byKey.ProsePatch,
          documentId: env.context.mappedEntityId as DocumentId,
          baseVersion: docState.version,
          baseContentSha256: baseSha,
          contentSha256: nextSha,
          contentMarkdown: nextContentMarkdown,
          referencedAttachmentIds: refs,
        });
      }
    }
    const hasProps = properties !== undefined && Object.keys(properties).length > 0;
    const origSpaceId = env.entity.spaceId ?? readNonEmptyStr(isPlainRecord(env.entity.data) ? env.entity.data : {}, "spaceId");
    const metaPatch = compact({
      spaceId: hasProps || sourceMeta !== undefined || spaceId !== origSpaceId ? spaceId : undefined,
      propertiesPatch: hasProps ? properties : undefined,
      sourceMeta,
    });
    if (Object.keys(metaPatch).length > 0) {
      ops.push({
        op: SYNC_OP_NAMES.byKey.ObjectPatch,
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        entityId: env.context.mappedEntityId as DocumentId,
        patch: metaPatch,
      });
    }
    return ops;
  }
  return [{
    op: SYNC_OP_NAMES.byKey.ObjectUpsert, entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: env.context.mappedEntityId as DocumentId,
    payload: compact({
      spaceId, kind,
      title: readNonEmptyStr(d, "title") ?? env.entity.entityId,
      contentMarkdown: nextContentMarkdown,
      tags: readStrArr(d, "tags"), pinned: d["pinned"] === true, dailyDate: readNonEmptyStr(d, "dailyDate"),
      sourceUrl: readNonEmptyStr(d, "sourceUrl"), docStatus: parseOpt(documentStatusSchema, readNonEmptyStr(d, "docStatus")),
      icon: readNonEmptyStr(d, "icon"), slug,
      properties,
      sourceMeta,
      ...(refs.length > 0 ? { referencedAttachmentIds: refs } : {}),
    }) as Extract<SyncMutationOp, { op: "object.upsert"; entityType: "document" }>["payload"],
  }];
}

function buildOutlineNodeOp(env: SyncOpBuildEnv, d: Record<string, unknown>): SyncMutationOp {
  const rawDocId = readNonEmptyStr(d, "documentId") ?? env.entity.scopeRootId?.trim();
  const docId = resolveRef(env.context.idMap, CORE_ENTITY_TYPES.byKey.Document, rawDocId, "outline_node.documentId");
  if (!docId) throw createHttpError(409, "MISSING_ENTITY_MAPPING", `Outline node "${env.entity.entityId}" is missing documentId`);
  const nodeType = CORE_ENTITY_TYPES.byKey.OutlineNode;
  const orderKey = readNonEmptyStr(d, "orderKey");
  const rawNote = readStr(d, "noteMarkdown");
  return {
    op: SYNC_OP_NAMES.byKey.OutlineBatch, entityId: docId as DocumentId,
    operations: [compact({
      op: "create", id: env.context.mappedEntityId,
      parentNodeId: resolveRef(env.context.idMap, nodeType, readNonEmptyStr(d, "parentNodeId"), "outline_node.parentNodeId"),
      explicitOrderKey: orderKey && isValidOrderKey(orderKey) ? orderKey : undefined,
      contentMarkdown: env.context.rewrittenMarkdown ?? rewriteBlobReferences(readStrEmpty(d, "contentMarkdown"), env.blobIdMap),
      noteMarkdown: rawNote !== undefined ? rewriteBlobReferences(rawNote, env.context.idMap.size > 0 ? env.context.idMap : env.blobIdMap) : undefined,
      checked: readBool(d, "checked"), collapsed: readBool(d, "collapsed"),
      // Omit `embeddedEntity` and `rolledOverToDocId` on Tier 5 create so `task`/target docs exist before deferred update.
      mirrorOfNodeId: resolveRef(env.context.idMap, nodeType, readNonEmptyStr(d, "mirrorOfNodeId"), "outline_node.mirrorOfNodeId") ?? undefined,
    }) as SyncOutlineBatchOperation],
  };
}

function buildProjectOp(env: SyncOpBuildEnv, d: Record<string, unknown>): SyncMutationOp {
  const rawSlug = readNonEmptyStr(d, "slug");
  const rawPrefix = readNonEmptyStr(d, "keyPrefix")?.toUpperCase();
  // Omit `tags` (strict project upsert forbids it; sent via `entity_tag:attach`) and `descriptionDocId` (Tier 4 doc doesn't exist in Tier 3).
  return {
    op: SYNC_OP_NAMES.byKey.ObjectUpsert, entityType: CORE_ENTITY_TYPES.byKey.Project, entityId: env.context.mappedEntityId as ProjectId,
    payload: compact({
      spaceId: requireSpaceId(env, d, "project.spaceId"),
      name: readNonEmptyStr(d, "name") ?? readNonEmptyStr(d, "title") ?? env.entity.entityId,
      summary: readStrEmpty(d, "summary"),
      status: resolveMigrationProjectStatus(readNonEmptyStr(d, "status") ?? readNonEmptyStr(d, "statusId")),
      slug: env.context.slugOverride ?? (rawSlug && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(rawSlug) ? rawSlug : undefined),
      keyPrefix: env.context.keyPrefixOverride ?? (rawPrefix && /^[A-Z][A-Z0-9]{1,7}$/.test(rawPrefix) ? rawPrefix : undefined),
      icon: readNonEmptyStr(d, "icon"), color: readNonEmptyStr(d, "color"),
      startDate: readNonEmptyStr(d, "startDate"), targetDate: readNonEmptyStr(d, "targetDate"),
      sortOrder: readInt(d, "sortOrder"), properties: remapInbox(readObj(d, "properties"), env.targetInboxSpaceId),
      leadId: readNonEmptyStr(d, "leadId"),
    }) as Extract<SyncMutationOp, { op: "object.upsert"; entityType: "project" }>["payload"],
  };
}

function buildTaskOps(env: SyncOpBuildEnv, d: Record<string, unknown>): SyncMutationOp[] {
  const spaceId = requireSpaceId(env, d, "task.spaceId");
  const projectId = resolveRef(env.context.idMap, CORE_ENTITY_TYPES.byKey.Project, readNonEmptyStr(d, "projectId"), "task.projectId");
  const rawStatusId = readNonEmptyStr(d, "statusId");
  const completedAt = readNonEmptyStr(d, "completedAt");
  const canceledAt = readNonEmptyStr(d, "canceledAt");
  const matched = resolveMigrationWorkflowState(env.workflowStates, rawStatusId, completedAt, canceledAt, { spaceId, projectId });
  if (rawStatusId && !matched) {
    throw createHttpError(422, "UNMAPPED_WORKFLOW_STATE", `Task "${env.entity.entityId}" statusId "${rawStatusId}" could not be mapped to any remote workflow state`);
  }
  const rawPriority = readNonEmptyStr(d, "priority");
  const orderKey = readNonEmptyStr(d, "orderKey");
  const rawTz = readNonEmptyStr(d, "timezone");
  const ops: SyncMutationOp[] = [{
    op: SYNC_OP_NAMES.byKey.ObjectUpsert, entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: env.context.mappedEntityId as TaskId,
    payload: compact({
      spaceId, title: readNonEmptyStr(d, "title") ?? env.entity.entityId, statusId: matched?.id,
      priority: rawPriority && TASK_PRIORITIES.is(rawPriority) ? rawPriority : undefined,
      orderKey: orderKey && isValidOrderKey(orderKey) ? orderKey : undefined,
      projectId,
      parentTaskId: resolveRef(env.context.idMap, CORE_ENTITY_TYPES.byKey.Task, readNonEmptyStr(d, "parentTaskId"), "task.parentTaskId"),
      milestoneId: resolveRef(env.context.idMap, CORE_ENTITY_TYPES.byKey.ProjectMilestone, readNonEmptyStr(d, "milestoneId"), "task.milestoneId") ?? undefined,
      dueDate: readNonEmptyStr(d, "dueDate") ?? null, scheduledDate: readNonEmptyStr(d, "scheduledDate") ?? null,
      descriptionMarkdown: env.context.rewrittenMarkdown ?? rewriteBlobReferences(readStrEmpty(d, "descriptionMarkdown"), env.blobIdMap),
      tags: readStrArr(d, "tags"), parseQuickSyntax: false,
      dueTimeMin: readMinute(d, "dueTimeMin"), scheduledEndDate: parseOpt(dailyDateSchema, readNonEmptyStr(d, "scheduledEndDate")),
      scheduledSlot: parseOpt(taskScheduleSlotSchema, readNonEmptyStr(d, "scheduledSlot")), scheduledStartMin: readMinute(d, "scheduledStartMin"),
      durationMin: readNum(d, "durationMin", 1, 1440), timezone: rawTz && rawTz.length <= 80 ? rawTz : undefined,
      properties: remapInbox(readObj(d, "properties"), env.targetInboxSpaceId),
      recurrenceRule: parseOpt(taskRecurrenceRuleSchema, readNonEmptyStr(d, "recurrenceRule")),
      recurrenceMode: parseOpt(taskRecurrenceModeSchema, readNonEmptyStr(d, "recurrenceMode")),
      estimate: readNum(d, "estimate", 0, 10_000), assigneeId: readNonEmptyStr(d, "assigneeId"),
      sourceKind: parseOpt(taskSourceKindSchema, readNonEmptyStr(d, "sourceKind")),
    }) as Extract<SyncMutationOp, { op: "object.upsert"; entityType: "task" }>["payload"],
  }];
  if (completedAt || matched?.category === WORKFLOW_STATE_CATEGORIES.byKey.Completed) {
    ops.push({ op: SYNC_OP_NAMES.byKey.ObjectPatch, entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: env.context.mappedEntityId as TaskId, patch: { completed: true } });
  }
  if (canceledAt || matched?.category === WORKFLOW_STATE_CATEGORIES.byKey.Canceled) {
    ops.push({ op: SYNC_OP_NAMES.byKey.ObjectPatch, entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: env.context.mappedEntityId as TaskId, patch: { canceled: true } });
  }
  return ops;
}

const VALID_LINK_KINDS: ReadonlySet<string> = new Set(ENTITY_LINK_RELATION_KINDS.values);

function buildEntityLinkOps(env: SyncOpBuildEnv, d: Record<string, unknown>): SyncMutationOp[] {
  const docType = CORE_ENTITY_TYPES.byKey.Document;
  const srcType = readNonEmptyStr(d, "srcType") ?? docType;
  const dstType = readNonEmptyStr(d, "dstType") ?? docType;
  const rawKind = readNonEmptyStr(d, "relationKind");
  const srcId = resolveRef(env.context.idMap, srcType, readNonEmptyStr(d, "srcId"), "entity_link.srcId");
  if (!srcId) throw createHttpError(409, "MISSING_ENTITY_MAPPING", `Entity link "${env.entity.entityId}" is missing srcId`);
  const dstId = resolveRef(env.context.idMap, dstType, readNonEmptyStr(d, "dstId"), "entity_link.dstId");
  let anchor: Record<string, unknown> | undefined;
  if (d["anchor"] !== null && d["anchor"] !== undefined) {
    const parsed = entityLinkAnchorSchema.safeParse(d["anchor"]);
    if (!parsed.success) throw createHttpError(422, "INVALID_ENTITY_LINK_ANCHOR", `Entity link "${env.entity.entityId}" has an invalid anchor payload`);
    anchor = remapSyncEntityReferences(parsed.data, env.context.idMap);
  }
  const ops: SyncMutationOp[] = [{
    op: SYNC_OP_NAMES.byKey.RelationMutate, relation: CORE_ENTITY_TYPES.byKey.EntityLink, action: "create", entityId: env.context.mappedEntityId as LinkId,
    input: compact({
      srcType, srcId, dstType, dstId,
      dstUnresolvedKey: dstId === null ? readNonEmptyStr(d, "dstUnresolvedKey") : undefined,
      relationKind: rawKind && VALID_LINK_KINDS.has(rawKind) ? rawKind : ENTITY_LINK_RELATION_KINDS.byKey.RelatesTo,
      anchor,
    }) as Extract<SyncMutationOp, { op: "relation.mutate"; relation: "entity_link"; action: "create" }>["input"],
  }];
  const reanchorStatus = parseOpt(entityLinkReanchorStatusSchema, readNonEmptyStr(d, "reanchorStatus"));
  if (reanchorStatus && reanchorStatus !== ENTITY_LINK_REANCHOR_STATUSES.byKey.Anchored) {
    ops.push({ op: SYNC_OP_NAMES.byKey.RelationMutate, relation: CORE_ENTITY_TYPES.byKey.EntityLink, action: "update", entityId: env.context.mappedEntityId as LinkId, patch: { reanchorStatus } });
  }
  return ops;
}

/** Builds Sync V4 Push mutation op(s) for a single local vault entity. */
export function buildFirstBindSyncMutationOps(env: SyncOpBuildEnv): SyncMutationOp | readonly SyncMutationOp[] {
  let d: Record<string, unknown> = {};
  if (env.context.remappedData !== undefined && isPlainRecord(env.context.remappedData)) d = env.context.remappedData;
  else if (isPlainRecord(env.entity.data)) d = env.entity.data;
  switch (env.entity.entityType) {
    case CORE_ENTITY_TYPES.byKey.Space: {
      const spaceType = CORE_ENTITY_TYPES.byKey.Space;
      return {
        op: SYNC_OP_NAMES.byKey.ObjectUpsert, entityType: spaceType, entityId: env.context.mappedEntityId as SpaceId,
        payload: compact({
          name: readNonEmptyStr(d, "name") ?? env.entity.entityId,
          slug: env.context.slugOverride ?? readNonEmptyStr(d, "slug") ?? (env.entity.entityId === SYNC_LOCAL_INBOX_SPACE_ID ? "inbox" : env.entity.entityId),
          parentId: resolveRef(env.context.idMap, spaceType, readNonEmptyStr(d, "parentId"), "space.parentId"),
          icon: readNonEmptyStr(d, "icon"), color: readNonEmptyStr(d, "color"),
          defaultKind: readNonEmptyStr(d, "defaultKind"), sortOrder: readInt(d, "sortOrder"),
        }) as Extract<SyncMutationOp, { op: "object.upsert"; entityType: "space" }>["payload"],
      };
    }
    case CORE_ENTITY_TYPES.byKey.Document: return buildDocumentOps(env, d);
    case CORE_ENTITY_TYPES.byKey.OutlineNode: return buildOutlineNodeOp(env, d);
    case CORE_ENTITY_TYPES.byKey.Project: return buildProjectOp(env, d);
    case CORE_ENTITY_TYPES.byKey.Task: return buildTaskOps(env, d);
    case CORE_ENTITY_TYPES.byKey.EntityLink: return buildEntityLinkOps(env, d);
    default: {
      const coverLocal = readNonEmptyStr(d, "coverBlobId");
      const coverRemote = coverLocal ? (env.blobIdMap.get(coverLocal) ?? null) : null;
      if (coverLocal && !coverRemote) throw createHttpError(409, "MISSING_ENTITY_MAPPING", `Missing remote blob mapping for custom object coverBlobId "${coverLocal}"`);
      const payload: OpenObjectUpsertPayload = {
        title: readNonEmptyStr(d, "title") ?? env.entity.entityId,
        spaceId: requireSpaceId(env, d, `${env.entity.entityType}.spaceId`),
        summary: readStrEmpty(d, "summary"),
        ...(readNonEmptyStr(d, "icon") ? { icon: readNonEmptyStr(d, "icon") } : {}),
        ...(coverRemote ? { coverBlobId: coverRemote as AttachmentId } : {}),
        data: isPlainRecord(d["data"]) ? remapInbox(d["data"], env.targetInboxSpaceId) : {},
      };
      return { op: SYNC_OP_NAMES.byKey.ObjectUpsert, entityType: env.entity.entityType as `custom:${string}`, entityId: env.context.mappedEntityId as ObjectId, payload };
    }
  }
}

export const buildObjectBlobBindOp = (target: EntityAttachmentTarget): SyncMutationOp => ({
  op: SYNC_OP_NAMES.byKey.RelationMutate, relation: CORE_ENTITY_TYPES.byKey.ObjectBlob, action: "bind",
  entityId: createClientDeterministicId(ID_PREFIXES.entityAttachment),
  blobId: target.remoteBlobId as AttachmentId, targetType: target.entityType, targetId: target.remoteEntityId, role: OBJECT_BLOB_ROLES.byKey.Inline,
});
export const buildEntityTagAttachOps = (targetType: string, remoteId: string, tags: readonly string[]): SyncMutationOp[] =>
  tags.map((tag) => ({
    op: SYNC_OP_NAMES.byKey.RelationMutate, relation: CORE_ENTITY_TYPES.byKey.EntityTag, action: "attach",
    entityId: createClientDeterministicId(ID_PREFIXES.entityTag),
    targetType: targetType as Extract<EntityType, "project"> | `custom:${string}`, targetId: remoteId, tagKey: normalizeTagKey(tag),
  }));
type DeferredLifecycleEntityType = Extract<EntityType, "task"> | Extract<EntityType, "document"> | Extract<EntityType, "project"> | Extract<EntityType, "space">;
const buildDeferredLifecycleSyncOp = (action: DeferredLifecycleAction): SyncMutationOp => ({
  op: SYNC_OP_NAMES.byKey.ObjectLifecycle,
  entityType: action.entityType as DeferredLifecycleEntityType,
  entityId: action.remoteId as TaskId & DocumentId & ProjectId & SpaceId,
  transition: action.kind === "trash_task" || action.kind === "trash_document" ? SYNC_LIFECYCLE_TRANSITIONS.byKey.Trash : SYNC_LIFECYCLE_TRANSITIONS.byKey.Archive,
});

export function extractDocumentCommitId(json: unknown, localEntityId: string): string {
  if (isPlainRecord(json)) {
    const canonical = readNonEmptyStr(json, "canonicalEntityId") ?? readNonEmptyStr(json, "canonicalDocumentId");
    if (canonical) {
      return resolveSyncPushConflictRemap({
        entityType: CORE_ENTITY_TYPES.byKey.Document, localEntityId, canonicalEntityId: canonical,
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
  const seq = readInt(src, "sequenceNumber");
  const sequenceNumber = seq !== undefined && seq >= 0 ? seq : null;
  const taskKey = readNonEmptyStr(src, "taskKey") ?? null;
  return sequenceNumber === null && taskKey === null ? null : { sequenceNumber, taskKey };
}

export interface EntityAttachmentTarget {
  readonly key: string; readonly entityType: Extract<EntityType, "document"> | Extract<EntityType, "task">;
  readonly localEntityId: string; readonly remoteEntityId: string; readonly localBlobId: string; readonly remoteBlobId: string;
}
export const formatAttachmentBindKey = (entityType: Extract<EntityType, "document"> | Extract<EntityType, "task">, remoteEntityId: string, remoteBlobId: string): string =>
  `${entityType}:${remoteEntityId}:${remoteBlobId}`;

export function collectReferencedAttachmentTargets(
  entities: readonly StoredSyncEntity[], blobIdMap: ReadonlyMap<string, string>, entityIdMap: ReadonlyMap<string, string>,
): EntityAttachmentTarget[] {
  const targets: EntityAttachmentTarget[] = [];
  const seen = new Set<string>();
  for (const entity of entities) {
    if (entity.entityType !== CORE_ENTITY_TYPES.byKey.Document && entity.entityType !== CORE_ENTITY_TYPES.byKey.Task) continue;
    const refs = readStrArr(isPlainRecord(entity.data) ? entity.data : {}, "referencedAttachmentIds").map((s) => s.trim()).filter(Boolean);
    if (refs.length === 0) continue;
    const targetType = entity.entityType === CORE_ENTITY_TYPES.byKey.Task ? "task" : "document";
    const remoteEntityId = entityIdMap.get(`${entity.entityType}:${entity.entityId}`);
    if (!remoteEntityId) throw createHttpError(409, "MISSING_ENTITY_MAPPING", `Missing remote ID mapping for ${entity.entityType}.referencedAttachmentIds "${entity.entityId}"`);
    for (const localBlobId of refs) {
      const remoteBlobId = blobIdMap.get(localBlobId);
      if (!remoteBlobId) throw createHttpError(409, "MISSING_ENTITY_MAPPING", `Missing remote blob mapping for referencedAttachmentIds "${localBlobId}"`);
      const key = formatAttachmentBindKey(targetType, remoteEntityId, remoteBlobId);
      if (!seen.has(key)) { seen.add(key); targets.push({ key, entityType: targetType, localEntityId: entity.entityId, remoteEntityId, localBlobId, remoteBlobId }); }
    }
  }
  return targets;
}

export interface OutlineNodeDeferredPatch {
  readonly localId: string; readonly remoteDocId: string; readonly remoteId: string; readonly isMirror: boolean; readonly body: Record<string, unknown>;
}

export function collectOutlineNodeDeferredPatches(entities: readonly StoredSyncEntity[], entityIdMap: ReadonlyMap<string, string>): OutlineNodeDeferredPatch[] {
  const out: OutlineNodeDeferredPatch[] = [];
  const nodeType = CORE_ENTITY_TYPES.byKey.OutlineNode;
  const docType = CORE_ENTITY_TYPES.byKey.Document;
  for (const entity of entities) {
    if (entity.entityType !== nodeType || !isPlainRecord(entity.data)) continue;
    const rolledLocal = readNonEmptyStr(entity.data, "rolledOverToDocId");
    const embeddedRaw = entity.data["embeddedEntity"];
    if (!rolledLocal && (embeddedRaw === null || embeddedRaw === undefined)) continue;
    const remoteId = entityIdMap.get(`${nodeType}:${entity.entityId}`);
    const rawDocId = readNonEmptyStr(entity.data, "documentId") ?? entity.scopeRootId;
    const remoteDocId = rawDocId ? entityIdMap.get(`${docType}:${rawDocId}`) : undefined;
    if (!remoteId || !remoteDocId) throw createHttpError(409, "MISSING_ENTITY_MAPPING", `Missing remote ID mapping for outline_node.deferredPatch "${entity.entityId}"`);
    const body: Record<string, unknown> = {};
    if (rolledLocal) {
      const mappedRoll = entityIdMap.get(`${docType}:${rolledLocal}`);
      if (!mappedRoll) throw createHttpError(409, "MISSING_ENTITY_MAPPING", `Missing remote ID mapping for outline_node.rolledOverToDocId "${rolledLocal}"`);
      body["rolledOverToDocId"] = mappedRoll;
    }
    if (embeddedRaw !== null && embeddedRaw !== undefined) {
      const embType = isPlainRecord(embeddedRaw) ? readNonEmptyStr(embeddedRaw, "entityType") : undefined;
      const embLocalId = isPlainRecord(embeddedRaw) ? readNonEmptyStr(embeddedRaw, "entityId") : undefined;
      if (!embType || !embLocalId) throw createHttpError(422, "INVALID_EMBEDDED_ENTITY", `Outline node "${entity.entityId}" has an invalid embeddedEntity payload`);
      const mappedEmb = entityIdMap.get(`${embType}:${embLocalId}`);
      if (!mappedEmb) throw createHttpError(409, "MISSING_ENTITY_MAPPING", `Missing remote ID mapping for outline_node.embeddedEntity.entityId "${embLocalId}"`);
      body["embeddedEntity"] = { entityType: embType, entityId: mappedEmb };
    }
    out.push({ localId: entity.entityId, remoteDocId, remoteId, isMirror: Boolean(readNonEmptyStr(entity.data, "mirrorOfNodeId")), body });
  }
  return out.sort((a, b) => Number(a.isMirror) - Number(b.isMirror));
}

export function collectProjectDescriptionPatches(entities: readonly StoredSyncEntity[], entityIdMap: ReadonlyMap<string, string>): Array<{ readonly localId: string; readonly remoteId: string; readonly descriptionDocId: string }> {
  const out: Array<{ readonly localId: string; readonly remoteId: string; readonly descriptionDocId: string }> = [];
  for (const entity of entities) {
    if (entity.entityType !== CORE_ENTITY_TYPES.byKey.Project || !isPlainRecord(entity.data)) continue;
    const localDocId = readNonEmptyStr(entity.data, "descriptionDocId");
    if (!localDocId) continue;
    const remoteId = entityIdMap.get(`${CORE_ENTITY_TYPES.byKey.Project}:${entity.entityId}`);
    const descriptionDocId = entityIdMap.get(`${CORE_ENTITY_TYPES.byKey.Document}:${localDocId}`);
    if (!remoteId || !descriptionDocId) throw createHttpError(409, "MISSING_ENTITY_MAPPING", `Missing remote ID mapping for project.descriptionDocId "${localDocId}"`);
    out.push({ localId: entity.entityId, remoteId, descriptionDocId });
  }
  return out;
}

export function collectEntityTagAttachments(entities: readonly StoredSyncEntity[], entityIdMap: ReadonlyMap<string, string>): Array<{ readonly localId: string; readonly targetType: string; readonly remoteId: string; readonly tags: string[] }> {
  const out: Array<{ readonly localId: string; readonly targetType: string; readonly remoteId: string; readonly tags: string[] }> = [];
  for (const entity of entities) {
    if ((entity.entityType !== CORE_ENTITY_TYPES.byKey.Project && !entity.entityType.startsWith("custom:")) || !isPlainRecord(entity.data)) continue;
    const tags = [...new Set(readStrArr(entity.data, "tags").map((t) => t.trim()).filter(Boolean))];
    if (tags.length === 0) continue;
    const remoteId = entityIdMap.get(`${entity.entityType}:${entity.entityId}`);
    if (!remoteId) throw createHttpError(409, "MISSING_ENTITY_MAPPING", `Missing remote ID mapping for ${entity.entityType}.tags "${entity.entityId}"`);
    out.push({ localId: entity.entityId, targetType: entity.entityType, remoteId, tags });
  }
  return out;
}

export interface DeferredGuidancePlan {
  readonly docTargetsToAttest: Array<{ readonly localId: string; readonly remoteId: string }>;
  readonly spacePatches: Array<{ readonly localId: string; readonly remoteId: string; readonly guidanceDocId: string }>;
  readonly projectPatches: Array<{ readonly localId: string; readonly remoteId: string; readonly guidanceDocId: string }>;
}

/** Only `kind === "article" && visibility === "user" && trashedAt === null` docs are attested before guidance patches. */
export function collectDeferredGuidancePlan(entities: readonly StoredSyncEntity[], entityIdMap: ReadonlyMap<string, string>): DeferredGuidancePlan {
  const docType = CORE_ENTITY_TYPES.byKey.Document;
  const docEligibility = new Map<string, { readonly remoteId: string; readonly eligible: boolean }>();
  for (const entity of entities) {
    if (entity.entityType !== docType || !isPlainRecord(entity.data)) continue;
    const remoteId = entityIdMap.get(`${docType}:${entity.entityId}`);
    if (!remoteId) continue;
    const isArticle = (readNonEmptyStr(entity.data, "kind") ?? DOCUMENT_KINDS.byKey.Article) === DOCUMENT_KINDS.byKey.Article;
    const isUser = (readNonEmptyStr(entity.data, "visibility") ?? DOCUMENT_VISIBILITIES.byKey.User) === DOCUMENT_VISIBILITIES.byKey.User;
    docEligibility.set(entity.entityId, { remoteId, eligible: isArticle && isUser && !readNonEmptyStr(entity.data, "trashedAt") });
  }
  const spacePatches: DeferredGuidancePlan["spacePatches"] = [];
  const projectPatches: DeferredGuidancePlan["projectPatches"] = [];
  const attestIds = new Map<string, string>();
  for (const entity of entities) {
    if (!isPlainRecord(entity.data)) continue;
    if (entity.entityType === docType) {
      const info = docEligibility.get(entity.entityId);
      if ((readNonEmptyStr(entity.data, "ownerAttestedAt") ?? readNonEmptyStr(entity.data, "ownerAttestedHash")) && info?.eligible && !attestIds.has(entity.entityId)) {
        attestIds.set(entity.entityId, info.remoteId);
      }
      continue;
    }
    const isSpace = entity.entityType === CORE_ENTITY_TYPES.byKey.Space;
    if (!isSpace && entity.entityType !== CORE_ENTITY_TYPES.byKey.Project) continue;
    const localDocId = readNonEmptyStr(entity.data, "guidanceDocId");
    if (!localDocId) continue;
    const remoteOwnerId = entityIdMap.get(`${entity.entityType}:${entity.entityId}`);
    const remoteDocId = entityIdMap.get(`${docType}:${localDocId}`);
    if (!remoteOwnerId || !remoteDocId) throw createHttpError(409, "MISSING_ENTITY_MAPPING", `Missing remote ID mapping for ${isSpace ? "space" : "project"}.guidanceDocId`);
    const info = docEligibility.get(localDocId);
    if ((!info || info.eligible) && !attestIds.has(localDocId)) attestIds.set(localDocId, remoteDocId);
    (isSpace ? spacePatches : projectPatches).push({ localId: entity.entityId, remoteId: remoteOwnerId, guidanceDocId: remoteDocId });
  }
  return { docTargetsToAttest: [...attestIds.entries()].map(([localId, remoteId]) => ({ localId, remoteId })), spacePatches, projectPatches };
}

type DeferredLifecycleActionKind = "trash_task" | "trash_document" | "archive_project" | "archive_space";
export interface DeferredLifecycleAction {
  readonly key: string; readonly kind: DeferredLifecycleActionKind; readonly entityType: string; readonly localId: string; readonly remoteId: string;
}
const DEFERRED_ORDER: Readonly<Record<DeferredLifecycleActionKind, number>> = { trash_task: 0, trash_document: 1, archive_project: 2, archive_space: 3 };
const lifecycleKey = (kind: DeferredLifecycleActionKind, entityType: string, localId: string): string => `${kind}:${entityType}:${localId}`;

export const isEntityAlreadyDeferredTrashed = (
  progress: { readonly completedActions: readonly string[] } | undefined,
  entityType: Extract<EntityType, "document"> | Extract<EntityType, "task">,
  localEntityId: string,
): boolean => progress ? progress.completedActions.includes(lifecycleKey(entityType === CORE_ENTITY_TYPES.byKey.Task ? "trash_task" : "trash_document", entityType, localEntityId)) : false;

export function collectDeferredLifecycleActions(
  entities: readonly StoredSyncEntity[], entityIdMap: ReadonlyMap<string, string>, skippedArchiveSpaceIds?: ReadonlySet<string>,
): DeferredLifecycleAction[] {
  const ordered = sortEntitiesTopologically(entities);
  const actions: Array<DeferredLifecycleAction & { readonly topoIndex: number }> = [];
  for (let i = 0; i < ordered.length; i += 1) {
    const entity = ordered[i];
    if (!entity || !isPlainRecord(entity.data)) continue;
    const remoteId = entityIdMap.get(`${entity.entityType}:${entity.entityId}`);
    if (!remoteId) continue;
    let kind: DeferredLifecycleActionKind | null = null;
    if (entity.entityType === CORE_ENTITY_TYPES.byKey.Task && readNonEmptyStr(entity.data, "trashedAt")) kind = "trash_task";
    else if (entity.entityType === CORE_ENTITY_TYPES.byKey.Document && readNonEmptyStr(entity.data, "trashedAt")) kind = "trash_document";
    else if (entity.entityType === CORE_ENTITY_TYPES.byKey.Project && (readNonEmptyStr(entity.data, "archivedAt") || (readNonEmptyStr(entity.data, "status") ?? readNonEmptyStr(entity.data, "statusId"))?.toLowerCase() === "archived")) kind = "archive_project";
    else if (entity.entityType === CORE_ENTITY_TYPES.byKey.Space && readNonEmptyStr(entity.data, "archivedAt") && !skippedArchiveSpaceIds?.has(entity.entityId)) kind = "archive_space";
    if (kind) actions.push({ key: lifecycleKey(kind, entity.entityType, entity.entityId), kind, entityType: entity.entityType, localId: entity.entityId, remoteId, topoIndex: i });
  }
  return actions
    .sort((a, b) => DEFERRED_ORDER[a.kind] - DEFERRED_ORDER[b.kind] || (a.kind === "archive_space" || a.kind === "trash_task" ? b.topoIndex - a.topoIndex : a.topoIndex - b.topoIndex))
    .map(({ topoIndex: _topoIndex, ...action }) => action);
}

export async function runDeferredLifecycleActions(params: {
  readonly requestJson: (method: "GET" | "POST" | "PATCH" | "DELETE", path: string, options?: { readonly body?: Record<string, unknown> | undefined }) => Promise<unknown>;
  readonly pushSyncOps: (ops: readonly SyncMutationOp[], actionTag: string) => Promise<void>;
  readonly actions: readonly DeferredLifecycleAction[]; readonly localEntities: readonly StoredSyncEntity[];
  readonly localBlobs: readonly { readonly attachmentId: string; readonly entityType: Extract<EntityType, "document"> | Extract<EntityType, "task"> | null; readonly documentId: string | null }[];
  readonly blobIdMap: ReadonlyMap<string, string>;
  readonly progress: { readonly completedActions: string[]; readonly verifiedOutlineNodeCounts: Record<string, number>; readonly verifiedBlobIds: string[] };
  readonly fetchBoundIds: (entityType: Extract<EntityType, "document"> | Extract<EntityType, "task">, remoteEntityId: string) => Promise<Set<string>>;
  readonly countNodes: (json: unknown) => number;
  readonly inferEntityType: (entityType: string | null | undefined, documentId: string | null | undefined) => Extract<EntityType, "document"> | Extract<EntityType, "task"> | null;
  readonly persist: () => void;
}): Promise<void> {
  const completedSet = new Set(params.progress.completedActions);
  const verifiedBlobSet = new Set(params.progress.verifiedBlobIds);
  const docOutlineCount = new Map<string, number>();
  for (const e of params.localEntities) {
    if (e.entityType !== CORE_ENTITY_TYPES.byKey.OutlineNode) continue;
    const docId = readNonEmptyStr(isPlainRecord(e.data) ? e.data : {}, "documentId") ?? e.scopeRootId;
    if (docId) docOutlineCount.set(docId, (docOutlineCount.get(docId) ?? 0) + 1);
  }
  for (const action of params.actions) {
    if (completedSet.has(action.key) || (action.kind !== "trash_document" && action.kind !== "trash_task")) continue;
    if (action.kind === "trash_document" && (docOutlineCount.get(action.localId) ?? 0) > 0 && params.progress.verifiedOutlineNodeCounts[action.localId] === undefined) {
      params.progress.verifiedOutlineNodeCounts[action.localId] = params.countNodes(await params.requestJson("GET", `/api/v1/documents/${encodeURIComponent(action.remoteId)}/nodes`));
      params.persist();
    }
    const entityType: Extract<EntityType, "document"> | Extract<EntityType, "task"> = action.kind === "trash_task" ? "task" : "document";
    const pendingBlobs = params.localBlobs.filter((r) => r.documentId === action.localId && params.inferEntityType(r.entityType, r.documentId) === entityType && !verifiedBlobSet.has(r.attachmentId));
    if (pendingBlobs.length === 0) continue;
    const boundIds = await params.fetchBoundIds(entityType, action.remoteId);
    for (const r of pendingBlobs) {
      const remoteBlobId = params.blobIdMap.get(r.attachmentId);
      if (!remoteBlobId || !boundIds.has(remoteBlobId)) throw createHttpError(409, "READBACK_MISMATCH", `Bound blob "${r.attachmentId}" missing on ${entityType} "${action.localId}" before trash`);
      verifiedBlobSet.add(r.attachmentId); params.progress.verifiedBlobIds.push(r.attachmentId);
    }
    params.persist();
  }
  for (const kind of ["trash_task", "trash_document", "archive_project", "archive_space"] as const) {
    const group = params.actions.filter((a) => !completedSet.has(a.key) && a.kind === kind);
    if (group.length === 0) continue;
    await params.pushSyncOps(group.map(buildDeferredLifecycleSyncOp), `lifecycle_${kind}`);
    for (const a of group) { completedSet.add(a.key); params.progress.completedActions.push(a.key); }
    params.persist();
  }
}

export function extractNestedId(json: unknown, key: string): string {
  if (!isPlainRecord(json)) throw createHttpError(502, "INVALID_REMOTE_RESPONSE", `Remote response for "${key}" is not a JSON object`);
  const nested = json[key];
  if (isPlainRecord(nested) && typeof nested["id"] === "string" && nested["id"].trim()) return nested["id"];
  if (typeof json["id"] === "string" && json["id"].trim()) return json["id"];
  throw createHttpError(502, "INVALID_REMOTE_RESPONSE", `Remote response missing valid "${key}.id"`);
}
