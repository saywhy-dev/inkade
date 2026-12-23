import {
  asEntityPropertySchemaId,
  asSavedViewId,
  asSpaceId,
  asTemplateId,
  asWorkflowStateId,
  SYNC_LIFECYCLE_TRANSITIONS,
  type CreateDocumentTemplateInput,
  type CreateSavedViewInput,
  type CreateSpaceInput,
  type CreateWorkflowStateInput,
  type EntityPropertySchema,
  type ObjectTypeRecord,
  type SavedView,
  type Space,
  type SyncMutationOp,
  type SyncObjectTypeUpsertPayload,
  type WorkflowStateRecord,
  type WorkspaceTagMeta,
  type DocumentTemplate,
} from "@inkade/core";
import { rewriteMarkdownReferences } from "./attachments.ts";
import { mapSavedViewFilter, mapSchemaFields } from "./remap.ts";
import type { MigrationContext, PulledPreferencesEntry } from "./types.ts";

export function buildObjectTypeOp(ot: ObjectTypeRecord): SyncMutationOp {
  const payload: SyncObjectTypeUpsertPayload = {
    name: ot.name,
    pluralName: ot.pluralName,
    icon: ot.icon,
    description: ot.description,
    capabilities: [...ot.capabilities],
    defaultLayout: ot.defaultLayout,
    allowAgentWrite: ot.allowAgentWrite,
  };
  return {
    op: "object.upsert",
    entityType: "object_type",
    entityId: ot.typeId,
    payload,
  };
}

export function buildSpaceOps(
  ctx: MigrationContext,
  space: Space,
  mapId: (raw: string) => string,
): SyncMutationOp[] {
  if (ctx.remapPlan.skipSpaceIds.has(space.id)) return [];
  const mappedSpaceId = asSpaceId(mapId(space.id));
  const spaceInput: CreateSpaceInput = {
    name: space.name,
    slug: ctx.remapPlan.spaceSlugByLocalId.get(space.id) ?? space.slug,
    parentId: space.parentId ? asSpaceId(mapId(space.parentId)) : null,
    ...(space.icon !== null ? { icon: space.icon } : {}),
    ...(space.color !== null ? { color: space.color } : {}),
    ...(space.defaultKind !== null ? { defaultKind: space.defaultKind } : {}),
    sortOrder: space.sortOrder,
  };
  const ops: SyncMutationOp[] = [
    {
      op: "object.upsert",
      entityType: "space",
      entityId: mappedSpaceId,
      payload: spaceInput,
    },
  ];
  if (space.archivedAt !== null) {
    ops.push({
      op: "object.lifecycle",
      entityType: "space",
      entityId: mappedSpaceId,
      transition: SYNC_LIFECYCLE_TRANSITIONS.byKey.Archive,
      transitionParams: { archived: true },
    });
  }
  return ops;
}

export function buildWorkflowStateOp(
  ctx: MigrationContext,
  ws: WorkflowStateRecord,
  mapId: (raw: string) => string,
): SyncMutationOp | null {
  if (ctx.remapPlan.skipWorkflowStateIds.has(ws.id)) return null;
  const mappedId = asWorkflowStateId(mapId(ws.id));
  const wsInput: CreateWorkflowStateInput = {
    scopeType: ws.scopeType,
    scopeId: (ws.scopeId ? mapId(ws.scopeId) : null) as CreateWorkflowStateInput["scopeId"],
    name: ctx.remapPlan.workflowStateNameByLocalId.get(ws.id) ?? ws.name,
    category: ws.category,
    color: ws.color,
    position: ctx.remapPlan.workflowStatePositionByLocalId.get(ws.id) ?? ws.position,
    isDefault: ctx.remapPlan.workflowStateIsDefaultByLocalId.get(ws.id) ?? ws.isDefault,
  };
  return {
    op: "object.upsert",
    entityType: "workflow_state",
    entityId: mappedId,
    payload: wsInput,
  };
}

export function buildPropertySchemaOp(
  ctx: MigrationContext,
  schema: EntityPropertySchema,
  mapId: (raw: string) => string,
): SyncMutationOp {
  const mappedSchemaId = asEntityPropertySchemaId(mapId(schema.id));
  const fields = ctx.remapPlan.mergedSchemaFieldsByLocalId.get(schema.id) ?? schema.fields;
  return {
    op: "relation.mutate",
    relation: "entity_property_schema",
    action: "upsert",
    entityId: mappedSchemaId,
    entityType: schema.entityType,
    scopeType: schema.scopeType,
    scopeId: schema.scopeId ? mapId(schema.scopeId) : null,
    fields: mapSchemaFields(fields),
  };
}

export function buildTemplateOp(
  ctx: MigrationContext,
  tpl: DocumentTemplate,
  mapId: (raw: string) => string,
): SyncMutationOp {
  const tplInput: CreateDocumentTemplateInput = {
    name: tpl.name,
    kind: tpl.kind,
    description: tpl.description,
    contentMarkdown: rewriteMarkdownReferences(tpl.contentMarkdown, ctx.state.idMap),
    isDefaultDaily: tpl.isDefaultDaily,
  };
  return {
    op: "object.upsert",
    entityType: "document_template",
    entityId: asTemplateId(mapId(tpl.id)),
    payload: tplInput,
  };
}

export function buildSavedViewOp(
  ctx: MigrationContext,
  view: SavedView,
  mapId: (raw: string) => string,
): SyncMutationOp {
  const viewInput: CreateSavedViewInput = {
    targetEntityType: view.targetEntityType,
    name: view.name,
    ...(view.icon !== undefined ? { icon: view.icon } : {}),
    ...(view.color !== undefined ? { color: view.color } : {}),
    filter: mapSavedViewFilter(view.filter, ctx.state.idMap),
    displayMode: view.displayMode,
    groupByField: view.groupByField,
    visibleColumns: view.visibleColumns ? [...view.visibleColumns] : null,
    columnWidths: view.columnWidths ? { ...view.columnWidths } : null,
    sortRules: view.sortRules ? [...view.sortRules] : null,
    sortOrder: view.sortOrder,
  };
  return {
    op: "object.upsert",
    entityType: "saved_view",
    entityId: asSavedViewId(mapId(view.id)),
    payload: viewInput,
  };
}

export function buildWorkspaceTagOp(tag: WorkspaceTagMeta): SyncMutationOp {
  return {
    op: "object.upsert",
    entityType: "workspace_tag",
    entityId: tag.tagKey,
    payload: {
      displayName: tag.displayName,
      color: tag.color,
      icon: tag.icon,
      description: tag.description,
    },
  };
}

export function buildPreferencesOp(
  latestPref: PulledPreferencesEntry,
  targetPrincipalKey: string,
): SyncMutationOp {
  return {
    op: "object.patch",
    entityType: "user_preferences",
    entityId: targetPrincipalKey,
    patch: latestPref.preferences,
  };
}
