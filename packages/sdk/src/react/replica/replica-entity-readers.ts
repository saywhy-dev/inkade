import type {
  CommentAnchorKind,
  CommentStatus,
  EntityCommentListItem,
  EntityCommentRecord,
  EntityLinkRecord,
  EntityLinkRelationKind,
  EntityPropertySchema,
  EntityType,
  ProjectRecord,
  ProjectStatus,
  PropertySchemaScopeType,
  SpaceId,
  WorkflowScopeType,
  WorkflowStateRecord,
} from "@inkade/core";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import {
  compareLexicalAsc,
  compareLexicalDesc,
  isStoredEntityCommentRecord,
  isStoredEntityLinkRecord,
  isStoredEntityPropertySchemaRecord,
  isStoredProjectRecord,
  isStoredWorkflowStateRecord,
  toReplicaSyncEntityType,
} from "./replica-reader-primitives.ts";

export interface ReadReplicaEntityCommentsFilter {
  readonly targetType?: EntityType | undefined;
  readonly targetId?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly anchorKind?: CommentAnchorKind | undefined;
  readonly status?: CommentStatus | "all" | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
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
  readonly srcType?: EntityType | undefined;
  readonly srcId?: string | undefined;
  readonly dstType?: EntityType | undefined;
  readonly dstId?: string | undefined;
  readonly relationKind?: EntityLinkRelationKind | undefined;
}

export interface ReadReplicaPropertySchemasParams {
  readonly entityType?: EntityType | undefined;
  readonly scopeType?: PropertySchemaScopeType | undefined;
  readonly scopeId?: string | undefined;
}

export async function readReplicaEntityComments(
  replicaStore: LocalReplicaStore,
  filter: ReadReplicaEntityCommentsFilter = {},
): Promise<EntityCommentListItem[]> {
  const scopeRootType =
    filter.targetType !== undefined ? toReplicaSyncEntityType(filter.targetType) : null;
  const entities = await replicaStore.listEntities("entity_comment", {
    ...(filter.spaceId !== undefined ? { spaceId: filter.spaceId } : {}),
    ...(scopeRootType && filter.targetId !== undefined
      ? { scopeRootType, scopeRootId: filter.targetId }
      : {}),
  });
  const comments: EntityCommentRecord[] = [];
  for (const entity of entities) {
    if (!isStoredEntityCommentRecord(entity.data)) continue;
    const comment = entity.data;
    if (comment.deletedAt !== null) continue;
    if (filter.spaceId !== undefined && comment.spaceId !== filter.spaceId) continue;
    if (filter.targetType !== undefined && comment.targetType !== filter.targetType) continue;
    if (filter.targetId !== undefined && comment.targetId !== filter.targetId) continue;
    if (filter.anchorKind !== undefined && comment.anchorKind !== filter.anchorKind) continue;
    if (filter.status && filter.status !== "all" && comment.status !== filter.status) continue;
    comments.push(comment);
  }
  const sorted = [...comments].sort((a, b) => {
    const createdCmp = compareLexicalDesc(a.createdAt, b.createdAt);
    return createdCmp !== 0 ? createdCmp : compareLexicalAsc(a.id, b.id);
  });
  const offset = filter.offset !== undefined && filter.offset > 0 ? filter.offset : 0;
  const end = filter.limit !== undefined && filter.limit >= 0 ? offset + filter.limit : undefined;
  return sorted.slice(offset, end);
}

export async function readReplicaProjects(
  replicaStore: LocalReplicaStore,
  params: ReadReplicaProjectsParams = {},
): Promise<ProjectRecord[]> {
  const entities = await replicaStore.listEntities("project", {
    ...(params.spaceId !== undefined ? { spaceId: params.spaceId } : {}),
  });
  const projects: ProjectRecord[] = [];
  for (const entity of entities) {
    if (!isStoredProjectRecord(entity.data)) continue;
    const p = entity.data;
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
  const entities = await replicaStore.listEntities("workflow_state");
  const states: WorkflowStateRecord[] = [];
  for (const entity of entities) {
    if (!isStoredWorkflowStateRecord(entity.data)) continue;
    if (params.scopeType !== undefined && entity.data.scopeType !== params.scopeType) continue;
    if (params.scopeId !== undefined && entity.data.scopeId !== params.scopeId) continue;
    states.push(entity.data);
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
  const entities = await replicaStore.listEntities("entity_link", scopeFilter);
  const links: EntityLinkRecord[] = [];
  for (const entity of entities) {
    if (!isStoredEntityLinkRecord(entity.data)) continue;
    const link = entity.data;
    if (params.srcType !== undefined && link.srcType !== params.srcType) continue;
    if (params.srcId !== undefined && link.srcId !== params.srcId) continue;
    if (params.dstType !== undefined && link.dstType !== params.dstType) continue;
    if (params.dstId !== undefined && link.dstId !== params.dstId) continue;
    if (params.relationKind !== undefined && link.relationKind !== params.relationKind) continue;
    links.push(link);
  }
  return [...links].sort((a, b) => compareLexicalDesc(a.updatedAt, b.updatedAt) || compareLexicalAsc(a.id, b.id));
}

export async function readReplicaPropertySchemas(
  replicaStore: LocalReplicaStore,
  params: ReadReplicaPropertySchemasParams = {},
): Promise<EntityPropertySchema[]> {
  const entities = await replicaStore.listEntities("entity_property_schema");
  const schemas: EntityPropertySchema[] = [];
  for (const entity of entities) {
    if (!isStoredEntityPropertySchemaRecord(entity.data)) continue;
    if (params.entityType !== undefined && entity.data.entityType !== params.entityType) continue;
    if (params.scopeType !== undefined && entity.data.scopeType !== params.scopeType) continue;
    if (params.scopeId !== undefined && entity.data.scopeId !== params.scopeId) continue;
    schemas.push(entity.data);
  }
  return [...schemas].sort((a, b) => compareLexicalAsc(a.id, b.id));
}
