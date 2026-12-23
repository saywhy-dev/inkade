import type {
  AttachmentId,
  AttachmentRecord,
  CommentAnchorKind,
  CommentColor,
  CommentStatus,
  EntityCommentListItem,
  EntityCommentRecord,
  EntityLinkRecord,
  EntityLinkRelationKind,
  EntityPropertySchema,
  EntityTagRecord,
  ObjectBlobRecord,
  OpenEntityType,
  ProjectId,
  ProjectMilestoneRecord,
  ProjectRecord,
  ProjectStatus,
  PropertySchemaScopeType,
  SpaceId,
  WorkflowScopeType,
  WorkflowStateRecord,
} from "@inkade/core";
import { COMMENT_STATUS_FILTERS, CORE_ENTITY_TYPES, isPlainRecord } from "@inkade/core/pure";
import type { LocalReplicaStore, StoredSyncEntity } from "@inkade/sync-engine";
import { queryAllReplicaEntitiesByAst } from "./replica-ast-query.ts";
import {
  compareLexicalAsc,
  compareLexicalDesc,
  parseStoredEntity,
  toReplicaSyncEntityType,
} from "./replica-reader-primitives.ts";

export interface ReadReplicaEntityCommentsFilter {
  readonly targetType?: OpenEntityType | undefined;
  readonly targetId?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly anchorKind?: CommentAnchorKind | undefined;
  readonly status?: CommentStatus | "all" | undefined;
  readonly color?: CommentColor | undefined;
  readonly query?: string | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export interface ReadReplicaAttachmentsFilter {
  readonly entityType?: OpenEntityType | undefined;
  readonly entityId?: string | undefined;
  readonly orphanOnly?: boolean | undefined;
}

export interface ReadReplicaObjectBlobsFilter {
  readonly objectType?: OpenEntityType | undefined;
  readonly objectId?: string | undefined;
  readonly blobId?: AttachmentId | undefined;
}

export interface ReadReplicaProjectsParams {
  readonly spaceId?: SpaceId | undefined;
  readonly status?: ProjectStatus | undefined;
  readonly includeArchived?: boolean | undefined;
}

export interface ReadReplicaWorkflowStatesParams {
  readonly scopeType?: WorkflowScopeType | undefined;
  readonly scopeId?: string | undefined;
}

export interface ReadReplicaEntityLinksParams {
  readonly srcType?: OpenEntityType | undefined;
  readonly srcId?: string | undefined;
  readonly dstType?: OpenEntityType | undefined;
  readonly dstId?: string | undefined;
  readonly relationKind?: EntityLinkRelationKind | undefined;
}

export interface ReadReplicaPropertySchemasParams {
  readonly entityType?: OpenEntityType | undefined;
  readonly scopeType?: PropertySchemaScopeType | undefined;
  readonly scopeId?: string | undefined;
}

function extractTargetTitleFromEntity(
  entity: StoredSyncEntity | null | undefined,
): string | undefined {
  if (!entity) return undefined;
  if (isPlainRecord(entity.data)) {
    if (entity.entityType === CORE_ENTITY_TYPES.byKey.Project && typeof entity.data.name === "string" && entity.data.name.trim()) {
      return entity.data.name.trim();
    }
    if (
      entity.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode &&
      typeof entity.data.contentText === "string" &&
      entity.data.contentText.trim()
    ) {
      return entity.data.contentText.trim();
    }
    if (typeof entity.data.title === "string" && entity.data.title.trim()) {
      return entity.data.title.trim();
    }
  }
  return undefined;
}

async function resolveCommentTargetTitles(
  replicaStore: LocalReplicaStore,
  comments: readonly EntityCommentRecord[],
): Promise<ReadonlyMap<string, string>> {
  const titles = new Map<string, string>();
  if (comments.length === 0) return titles;

  const uniqueTargets = new Map<string, { readonly targetType: OpenEntityType; readonly targetId: string }>();
  for (const comment of comments) {
    const entityType = toReplicaSyncEntityType(comment.targetType);
    if (!entityType) continue;
    const key = `${entityType}:${comment.targetId}`;
    if (!uniqueTargets.has(key)) {
      uniqueTargets.set(key, { targetType: entityType, targetId: comment.targetId });
    }
  }
  if (uniqueTargets.size === 0) return titles;

  const entities: readonly StoredSyncEntity[] = replicaStore.getEntitiesByKeys
    ? await replicaStore.getEntitiesByKeys([...uniqueTargets.keys()])
    : (
        await Promise.all(
          [...uniqueTargets.values()].map((t) => replicaStore.getEntity(t.targetType, t.targetId)),
        )
      ).filter((entry): entry is StoredSyncEntity => entry !== null);

  for (const entity of entities) {
    const title = extractTargetTitleFromEntity(entity);
    if (title) {
      titles.set(`${entity.entityType}:${entity.entityId}`, title);
    }
  }
  return titles;
}

export async function readReplicaEntityComments(
  replicaStore: LocalReplicaStore,
  filter: ReadReplicaEntityCommentsFilter = {},
): Promise<EntityCommentListItem[]> {
  const scopeRootType =
    filter.targetType !== undefined ? toReplicaSyncEntityType(filter.targetType) : null;
  const entities = await queryAllReplicaEntitiesByAst(
    replicaStore,
    {
      entityTypes: ["entity_comment"],
      ...(filter.spaceId?.trim() ? { spaceIds: [filter.spaceId.trim()] } : {}),
      includeSystem: true,
      includeTrashed: true,
    },
    () =>
      replicaStore.listEntities("entity_comment", {
        ...(filter.spaceId !== undefined ? { spaceId: filter.spaceId } : {}),
        ...(scopeRootType && filter.targetId !== undefined
          ? { scopeRootType, scopeRootId: filter.targetId }
          : {}),
      }),
  );
  const comments: EntityCommentRecord[] = [];
  for (const entity of entities) {
    const comment = parseStoredEntity("entity_comment", entity.data);
    if (!comment) continue;
    if (comment.deletedAt !== null) continue;
    if (filter.spaceId !== undefined && comment.spaceId !== filter.spaceId) continue;
    if (filter.targetType !== undefined && comment.targetType !== filter.targetType) continue;
    if (filter.targetId !== undefined && comment.targetId !== filter.targetId) continue;
    if (filter.anchorKind !== undefined && comment.anchorKind !== filter.anchorKind) continue;
    if (filter.status && filter.status !== COMMENT_STATUS_FILTERS.byKey.All && comment.status !== filter.status) continue;
    if (filter.color !== undefined && comment.color !== filter.color) continue;
    if (filter.query?.trim()) {
      const needle = filter.query.trim().toLowerCase();
      const hay = `${comment.bodyMarkdown}\n${comment.anchor?.quote ?? ""}`.toLowerCase();
      if (!hay.includes(needle)) continue;
    }
    comments.push(comment);
  }
  const sorted = [...comments].sort((a, b) => {
    const createdCmp = compareLexicalDesc(a.createdAt, b.createdAt);
    return createdCmp !== 0 ? createdCmp : compareLexicalAsc(a.id, b.id);
  });
  const offset = filter.offset !== undefined && filter.offset > 0 ? filter.offset : 0;
  const end = filter.limit !== undefined && filter.limit >= 0 ? offset + filter.limit : undefined;
  const sliced = sorted.slice(offset, end);
  const titlesByKey = await resolveCommentTargetTitles(replicaStore, sliced);
  return sliced.map((comment) => {
    const entityType = toReplicaSyncEntityType(comment.targetType);
    const resolvedTitle = entityType ? titlesByKey.get(`${entityType}:${comment.targetId}`) : undefined;
    return resolvedTitle ? { ...comment, targetTitle: resolvedTitle } : comment;
  });
}

export async function readReplicaProjects(
  replicaStore: LocalReplicaStore,
  params: ReadReplicaProjectsParams = {},
): Promise<ProjectRecord[]> {
  const entities = await queryAllReplicaEntitiesByAst(
    replicaStore,
    {
      entityTypes: ["project"],
      ...(params.spaceId?.trim() ? { spaceIds: [params.spaceId.trim()] } : {}),
      includeSystem: true,
      includeTrashed: true,
    },
    () =>
      replicaStore.listEntities("project", {
        ...(params.spaceId !== undefined ? { spaceId: params.spaceId } : {}),
      }),
  );
  const projects: ProjectRecord[] = [];
  for (const entity of entities) {
    const p = parseStoredEntity("project", entity.data);
    if (!p) continue;
    if (!params.includeArchived && p.archivedAt !== null) continue;
    if (params.spaceId !== undefined && p.spaceId !== params.spaceId) continue;
    if (params.status !== undefined && p.status !== params.status) continue;
    projects.push(p);
  }
  return [...projects].sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return compareLexicalAsc(a.createdAt, b.createdAt) || compareLexicalAsc(a.id, b.id);
  });
}

export async function readReplicaWorkflowStates(
  replicaStore: LocalReplicaStore,
  params: ReadReplicaWorkflowStatesParams = {},
): Promise<WorkflowStateRecord[]> {
  const entities = await queryAllReplicaEntitiesByAst(
    replicaStore,
    { entityTypes: ["workflow_state"], includeSystem: true, includeTrashed: true },
    () => replicaStore.listEntities("workflow_state"),
  );
  const states: WorkflowStateRecord[] = [];
  for (const entity of entities) {
    const state = parseStoredEntity("workflow_state", entity.data);
    if (!state) continue;
    if (params.scopeType !== undefined && state.scopeType !== params.scopeType) continue;
    if (params.scopeId !== undefined && state.scopeId !== params.scopeId) continue;
    states.push(state);
  }
  return [...states].sort((a, b) => {
    if (a.position !== b.position) return a.position - b.position;
    return compareLexicalAsc(a.id, b.id);
  });
}

export async function readReplicaEntityLinks(
  replicaStore: LocalReplicaStore,
  params: ReadReplicaEntityLinksParams = {},
): Promise<EntityLinkRecord[]> {
  const srcScope = params.srcType ? toReplicaSyncEntityType(params.srcType) : null;
  const scopeFilter =
    srcScope && params.srcId
      ? { scopeRootType: srcScope, scopeRootId: params.srcId }
      : undefined;
  const entities = await queryAllReplicaEntitiesByAst(
    replicaStore,
    { entityTypes: ["entity_link"], includeSystem: true, includeTrashed: true },
    () => replicaStore.listEntities("entity_link", scopeFilter),
  );
  const links: EntityLinkRecord[] = [];
  for (const entity of entities) {
    const link = parseStoredEntity("entity_link", entity.data);
    if (!link) continue;
    if (params.srcType !== undefined && link.srcType !== params.srcType) continue;
    if (params.srcId !== undefined && link.srcId !== params.srcId) continue;
    if (params.dstType !== undefined && link.dstType !== params.dstType) continue;
    if (params.dstId !== undefined && link.dstId !== params.dstId) continue;
    if (params.relationKind !== undefined && link.relationKind !== params.relationKind) continue;
    links.push(link);
  }
  return [...links].sort((a, b) => compareLexicalDesc(a.updatedAt, b.updatedAt) || compareLexicalAsc(a.id, b.id));
}

/** Reads non-deleted `object_blob` bindings from `replicaStore` matching `filter`. */
export async function readReplicaObjectBlobs(
  replicaStore: LocalReplicaStore,
  filter: ReadReplicaObjectBlobsFilter = {},
): Promise<ObjectBlobRecord[]> {
  const scopeRootType = filter.objectType ? toReplicaSyncEntityType(filter.objectType) : null;
  const scopeFilter =
    scopeRootType && filter.objectId
      ? { scopeRootType, scopeRootId: filter.objectId }
      : undefined;
  const entities = await queryAllReplicaEntitiesByAst(
    replicaStore,
    { entityTypes: ["object_blob"], includeSystem: true, includeTrashed: true },
    () => replicaStore.listEntities("object_blob", scopeFilter),
  );
  const bindings: ObjectBlobRecord[] = [];
  for (const entity of entities) {
    const binding = parseStoredEntity("object_blob", entity.data);
    if (!binding) continue;
    if (binding.deletedAt !== null) continue;
    if (filter.objectType !== undefined && binding.objectType !== filter.objectType) continue;
    if (filter.objectId !== undefined && binding.objectId !== filter.objectId) continue;
    if (filter.blobId !== undefined && binding.blobId !== filter.blobId) continue;
    bindings.push(binding);
  }
  return [...bindings].sort(
    (a, b) => compareLexicalAsc(a.createdAt, b.createdAt) || compareLexicalAsc(a.id, b.id),
  );
}

/** Projects `AttachmentRecord` items from `object_blob` + `attachment_meta` in `replicaStore`. */
export async function readReplicaAttachments(
  replicaStore: LocalReplicaStore,
  filter: ReadReplicaAttachmentsFilter = {},
  fallbackById?: ReadonlyMap<AttachmentId, AttachmentRecord>,
): Promise<AttachmentRecord[]> {
  if (filter.entityType !== undefined && filter.entityId !== undefined) {
    const bindings = await readReplicaObjectBlobs(replicaStore, {
      objectType: filter.entityType,
      objectId: filter.entityId,
    });
    const seenIds = new Set<AttachmentId>();
    const items: AttachmentRecord[] = [];
    for (const binding of bindings) {
      if (seenIds.has(binding.blobId)) continue;
      seenIds.add(binding.blobId);
      const metaEntity = await replicaStore.getEntity("attachment_meta", binding.blobId);
      const record =
        (metaEntity ? parseStoredEntity("attachment_meta", metaEntity.data) : null) ??
        fallbackById?.get(binding.blobId);
      if (record) items.push(record);
    }
    return items;
  }

  const [metaEntities, allBindings] = await Promise.all([
    queryAllReplicaEntitiesByAst(
      replicaStore,
      { entityTypes: ["attachment_meta"], includeSystem: true, includeTrashed: true },
      () => replicaStore.listEntities("attachment_meta"),
    ),
    filter.orphanOnly ? readReplicaObjectBlobs(replicaStore, {}) : Promise.resolve([]),
  ]);
  const boundIds = new Set(allBindings.map((b) => b.blobId));
  const byId = new Map<AttachmentId, AttachmentRecord>();
  for (const entity of metaEntities) {
    const attachment = parseStoredEntity("attachment_meta", entity.data);
    if (!attachment) continue;
    if (filter.orphanOnly && boundIds.has(attachment.id)) continue;
    byId.set(attachment.id, attachment);
  }
  if (fallbackById) {
    for (const [id, record] of fallbackById) {
      if (filter.orphanOnly && boundIds.has(id)) continue;
      if (!byId.has(id)) byId.set(id, record);
    }
  }
  return [...byId.values()].sort(
    (a, b) => compareLexicalDesc(a.createdAt, b.createdAt) || compareLexicalAsc(a.id, b.id),
  );
}

export interface ReadReplicaEntityTagsParams {
  readonly entityType?: OpenEntityType | undefined;
  readonly entityId?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly tagKey?: string | undefined;
}

export async function readReplicaEntityTags(
  replicaStore: LocalReplicaStore,
  params: ReadReplicaEntityTagsParams = {},
): Promise<EntityTagRecord[]> {
  const scopeRootType = params.entityType ? toReplicaSyncEntityType(params.entityType) : null;
  const scopeFilter =
    scopeRootType && params.entityId
      ? { scopeRootType, scopeRootId: params.entityId }
      : params.spaceId !== undefined
        ? { spaceId: params.spaceId }
        : undefined;
  const entities = await queryAllReplicaEntitiesByAst(
    replicaStore,
    {
      entityTypes: ["entity_tag"],
      ...(params.spaceId?.trim() ? { spaceIds: [params.spaceId.trim()] } : {}),
      includeSystem: true,
      includeTrashed: true,
    },
    () => replicaStore.listEntities("entity_tag", scopeFilter),
  );
  const tags: EntityTagRecord[] = [];
  for (const entity of entities) {
    const tag = parseStoredEntity("entity_tag", entity.data);
    if (!tag) continue;
    if (tag.deletedAt !== null) continue;
    if (params.entityType !== undefined && tag.entityType !== params.entityType) continue;
    if (params.entityId !== undefined && tag.entityId !== params.entityId) continue;
    if (params.spaceId !== undefined && tag.spaceId !== params.spaceId) continue;
    if (params.tagKey !== undefined && tag.tagKey !== params.tagKey) continue;
    tags.push(tag);
  }
  return [...tags].sort(
    (a, b) => compareLexicalAsc(a.tagKey, b.tagKey) || compareLexicalAsc(a.id, b.id),
  );
}

export async function readReplicaPropertySchemas(
  replicaStore: LocalReplicaStore,
  params: ReadReplicaPropertySchemasParams = {},
): Promise<EntityPropertySchema[]> {
  const entities = await queryAllReplicaEntitiesByAst(
    replicaStore,
    { entityTypes: ["entity_property_schema"], includeSystem: true, includeTrashed: true },
    () => replicaStore.listEntities("entity_property_schema"),
  );
  const schemas: EntityPropertySchema[] = [];
  for (const entity of entities) {
    const schema = parseStoredEntity("entity_property_schema", entity.data);
    if (!schema) continue;
    if (params.entityType !== undefined && schema.entityType !== params.entityType) continue;
    if (params.scopeType !== undefined && schema.scopeType !== params.scopeType) continue;
    if (params.scopeId !== undefined && schema.scopeId !== params.scopeId) continue;
    schemas.push(schema);
  }
  return [...schemas].sort((a, b) => compareLexicalAsc(a.id, b.id));
}

export async function readReplicaProjectMilestones(
  replicaStore: LocalReplicaStore,
  projectId: ProjectId,
): Promise<ProjectMilestoneRecord[]> {
  const entities = await queryAllReplicaEntitiesByAst(
    replicaStore,
    { entityTypes: ["project_milestone"], includeSystem: true, includeTrashed: true },
    () => replicaStore.listEntities("project_milestone", { scopeRootType: CORE_ENTITY_TYPES.byKey.Project, scopeRootId: projectId }),
  );
  const milestones: ProjectMilestoneRecord[] = [];
  for (const entity of entities) {
    const milestone = parseStoredEntity("project_milestone", entity.data);
    if (!milestone) continue;
    if (milestone.projectId !== projectId) continue;
    milestones.push(milestone);
  }
  return milestones.sort(
    (a, b) =>
      a.sortOrder - b.sortOrder ||
      compareLexicalAsc(a.createdAt, b.createdAt) ||
      compareLexicalAsc(a.id, b.id),
  );
}
