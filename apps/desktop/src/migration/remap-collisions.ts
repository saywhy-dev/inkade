import {
  CORE_ENTITY_TYPES,
  DOCUMENT_VISIBILITIES,
  getEntitySyncMetadata,
  isSystemSpaceId,
  type EntityPropertySchema,
  type OpenEntityType,
  type PropertyFieldDefinition,
  type Space,
} from "@inkade/core";
import { buildMergeCollisionPlan, type MigrationEntityRecord } from "@inkade/migration-core";
import { createIdMapper, mergeSchemaFieldLists, planWorkflowStates } from "./remap-helpers.ts";
import { recordMappedExistingEntity } from "./state.ts";
import type {
  MigrationRemapPlan,
  MutableMigrationState,
  PulledWorkspaceBundle,
} from "./types.ts";

const EXTRA_REGISTRY_TYPES: readonly OpenEntityType[] = [
  CORE_ENTITY_TYPES.byKey.ProjectMilestone,
  CORE_ENTITY_TYPES.byKey.DocumentTemplate,
  CORE_ENTITY_TYPES.byKey.SavedView,
  CORE_ENTITY_TYPES.byKey.AttachmentMeta,
  CORE_ENTITY_TYPES.byKey.DocumentAsset,
  CORE_ENTITY_TYPES.byKey.DocumentArtifact,
  CORE_ENTITY_TYPES.byKey.EntityTag,
  CORE_ENTITY_TYPES.byKey.EntityLink,
  CORE_ENTITY_TYPES.byKey.ObjectBlob,
  CORE_ENTITY_TYPES.byKey.TaskReminder,
  CORE_ENTITY_TYPES.byKey.ContextPack,
  CORE_ENTITY_TYPES.byKey.FocusSession,
  CORE_ENTITY_TYPES.byKey.ThreadBinding,
  CORE_ENTITY_TYPES.byKey.CalendarEvent,
];

function optParents(...ids: readonly (string | null | undefined)[]): string[] {
  const out: string[] = [];
  for (const id of ids) if (id) out.push(id);
  return out;
}

function appendExtraRegistryNodes(
  bundle: PulledWorkspaceBundle,
  nodes: MigrationEntityRecord[],
): void {
  for (const entityType of EXTRA_REGISTRY_TYPES) {
    const meta = getEntitySyncMetadata(entityType);
    if (!meta || meta.idPrefix === null) continue;
    const ids = bundle.idsByType.get(entityType);
    if (!ids) continue;
    for (const id of ids) nodes.push({ entityType, id });
  }
}

function buildCustomObjectNodeData(
  obj: PulledWorkspaceBundle["customObjects"][number],
): Record<string, unknown> {
  return obj.summary ? { ...obj.data, summary: obj.summary } : { ...obj.data };
}

/** Projects a pulled workspace bundle into `@inkade/migration-core` topological entity nodes. */
export function bundleToTopologicalNodes(
  bundle: PulledWorkspaceBundle,
  options?: { readonly activeOnly?: boolean },
): MigrationEntityRecord[] {
  const activeOnly = options?.activeOnly ?? false;
  const nodes: MigrationEntityRecord[] = [];

  for (const ot of bundle.objectTypes) {
    if (activeOnly && (ot.builtIn || ot.deletedAt !== null)) continue;
    nodes.push({ entityType: CORE_ENTITY_TYPES.byKey.ObjectType, id: ot.typeId });
  }
  for (const space of bundle.spaces) {
    nodes.push({
      entityType: CORE_ENTITY_TYPES.byKey.Space,
      id: space.id,
      parentIds: optParents(space.parentId),
      slug: space.slug,
    });
  }
  for (const ws of bundle.workflowStates) {
    nodes.push({ entityType: CORE_ENTITY_TYPES.byKey.WorkflowState, id: ws.id });
  }
  for (const schema of bundle.entityPropertySchemas) {
    nodes.push({ entityType: CORE_ENTITY_TYPES.byKey.EntityPropertySchema, id: schema.id });
  }
  for (const project of bundle.projects) {
    if (activeOnly && project.archivedAt !== null) continue;
    nodes.push({
      entityType: CORE_ENTITY_TYPES.byKey.Project,
      id: project.id,
      slug: project.slug,
      keyPrefix: project.keyPrefix,
    });
  }
  for (const doc of bundle.documents) {
    if (activeOnly && doc.trashedAt !== null) continue;
    nodes.push({
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      id: doc.id,
      markdown: doc.contentMarkdown,
      data: {
        version: doc.version,
        contentMarkdown: doc.contentMarkdown,
        ...(doc.properties ? { properties: doc.properties } : {}),
        ...(doc.sourceMeta ? { sourceMeta: doc.sourceMeta } : {}),
      },
    });
  }
  for (const task of bundle.tasks) {
    if (activeOnly && task.trashedAt !== null) continue;
    nodes.push({
      entityType: CORE_ENTITY_TYPES.byKey.Task,
      id: task.id,
      parentIds: optParents(task.parentTaskId),
    });
  }
  for (const node of bundle.outlineNodes) {
    if (activeOnly && node.deletedAt !== null) continue;
    nodes.push({
      entityType: CORE_ENTITY_TYPES.byKey.OutlineNode,
      id: node.id,
      parentIds: optParents(node.parentNodeId, node.mirrorOfNodeId),
    });
  }
  for (const comment of bundle.entityComments) {
    if (activeOnly && comment.deletedAt !== null) continue;
    nodes.push({
      entityType: CORE_ENTITY_TYPES.byKey.EntityComment,
      id: comment.id,
      parentIds: optParents(comment.parentId),
    });
  }
  for (const obj of bundle.customObjects) {
    if (
      activeOnly &&
      (obj.deletedAt !== null || obj.visibility !== DOCUMENT_VISIBILITIES.byKey.User)
    ) {
      continue;
    }
    nodes.push({
      entityType: obj.typeId,
      id: obj.id,
      parentIds: optParents(obj.parentId),
      data: buildCustomObjectNodeData(obj),
    });
  }
  appendExtraRegistryNodes(bundle, nodes);
  return nodes;
}

function collectRemoteSpaceAndSchemaIndex(remoteBundle: PulledWorkspaceBundle): {
  readonly remoteSystemSpace: Space | undefined;
  readonly remoteDailyByDate: Map<string, string>;
  readonly remoteSchemasByKey: Map<string, EntityPropertySchema>;
} {
  const remoteDailyByDate = new Map<string, string>();
  for (const doc of remoteBundle.documents) {
    if (doc.trashedAt === null && doc.dailyDate) remoteDailyByDate.set(doc.dailyDate, doc.id);
  }
  const remoteSchemasByKey = new Map<string, EntityPropertySchema>();
  for (const schema of remoteBundle.entityPropertySchemas) {
    remoteSchemasByKey.set(`${schema.entityType}:${schema.scopeType}:${schema.scopeId ?? ""}`, schema);
  }
  return {
    remoteSystemSpace: remoteBundle.spaces.find((s) => isSystemSpaceId(s.id)),
    remoteDailyByDate,
    remoteSchemasByKey,
  };
}

function applyCorePlanToState(
  localBundle: PulledWorkspaceBundle,
  plan: ReturnType<typeof buildMergeCollisionPlan>,
  state: MutableMigrationState,
  remoteSystemSpace: Space | undefined,
  warnings?: string[],
): {
  readonly skipSpaceIds: Set<string>;
  readonly spaceSlugByLocalId: Map<string, string>;
  readonly projectSlugByLocalId: Map<string, string>;
  readonly projectKeyPrefixByLocalId: Map<string, string>;
} {
  for (const [oldId, newId] of plan.idMap.entries()) state.idMap.set(oldId, newId);
  const rawSkipSpaces = plan.skippedSourceIdsByType.get(CORE_ENTITY_TYPES.byKey.Space);
  const skipSpaceIds = rawSkipSpaces === undefined ? new Set<string>() : rawSkipSpaces;
  const rawMappedSpaces = plan.mappedExistingIdsByType.get(CORE_ENTITY_TYPES.byKey.Space);
  if (rawMappedSpaces !== undefined) {
    for (const mappedId of rawMappedSpaces) recordMappedExistingEntity(state, "space", mappedId);
  }
  const spaceSlugByLocalId = new Map<string, string>();
  for (const space of localBundle.spaces) {
    spaceSlugByLocalId.set(
      space.id,
      skipSpaceIds.has(space.id) && remoteSystemSpace
        ? remoteSystemSpace.slug
        : (plan.slugRemaps.get(space.id) ?? space.slug),
    );
  }
  const projectSlugByLocalId = new Map<string, string>();
  const projectKeyPrefixByLocalId = new Map<string, string>();
  for (const project of localBundle.projects) {
    projectSlugByLocalId.set(project.id, plan.slugRemaps.get(project.id) ?? project.slug);
    projectKeyPrefixByLocalId.set(
      project.id,
      plan.keyPrefixRemaps.get(project.id) ?? project.keyPrefix,
    );
  }
  if (warnings) warnings.push(...plan.warnings);
  return { skipSpaceIds, spaceSlugByLocalId, projectSlugByLocalId, projectKeyPrefixByLocalId };
}

export function buildBlankRemotePlan(
  localBundle: PulledWorkspaceBundle,
  remoteBundle: PulledWorkspaceBundle,
  state: MutableMigrationState,
): MigrationRemapPlan {
  const remoteSystemSpace = remoteBundle.spaces.find((s) => isSystemSpaceId(s.id));
  const plan = buildMergeCollisionPlan({
    sourceEntities: bundleToTopologicalNodes(localBundle, { activeOnly: true }),
    remoteEntities: [],
    existingIdMap: state.idMap,
    targetSystemSpaceId: remoteSystemSpace?.id,
  });
  const mapped = applyCorePlanToState(localBundle, plan, state, remoteSystemSpace);
  const wfPlan = planWorkflowStates(localBundle.workflowStates, remoteBundle.workflowStates, state);
  return {
    spaceSlugByLocalId: mapped.spaceSlugByLocalId,
    projectSlugByLocalId: mapped.projectSlugByLocalId,
    projectKeyPrefixByLocalId: mapped.projectKeyPrefixByLocalId,
    workflowStateNameByLocalId: wfPlan.nameByLocalId,
    workflowStatePositionByLocalId: wfPlan.positionByLocalId,
    workflowStateIsDefaultByLocalId: wfPlan.isDefaultByLocalId,
    mergedSchemaFieldsByLocalId: new Map(),
    skipSpaceIds: mapped.skipSpaceIds,
    skipCreateDocumentIds: new Set<string>(),
    skipWorkflowStateIds: wfPlan.skipIds,
  };
}

export function buildMergeCollisionIdMap(
  localBundle: PulledWorkspaceBundle,
  remoteBundle: PulledWorkspaceBundle,
  state: MutableMigrationState,
  warnings: string[],
): MigrationRemapPlan {
  const index = collectRemoteSpaceAndSchemaIndex(remoteBundle);
  const skipCreateDocumentIds = new Set<string>();

  for (const doc of localBundle.documents) {
    if (doc.trashedAt !== null) continue;
    const remoteDailyId = doc.dailyDate ? index.remoteDailyByDate.get(doc.dailyDate) : undefined;
    if (!remoteDailyId) continue;
    state.redirectedDocuments.set(doc.id, remoteDailyId);
    state.idMap.set(doc.id, remoteDailyId);
    skipCreateDocumentIds.add(doc.id);
    recordMappedExistingEntity(state, "document", remoteDailyId);
    warnings.push(
      `Colliding singleton document "${doc.title || doc.dailyDate || doc.id}" merged into existing remote document ${remoteDailyId}.`,
    );
  }

  const plan = buildMergeCollisionPlan({
    sourceEntities: bundleToTopologicalNodes(localBundle, { activeOnly: true }),
    remoteEntities: bundleToTopologicalNodes(remoteBundle),
    existingIdMap: state.idMap,
    targetSystemSpaceId: index.remoteSystemSpace?.id,
  });
  const mapped = applyCorePlanToState(localBundle, plan, state, index.remoteSystemSpace, warnings);
  const wfPlan = planWorkflowStates(localBundle.workflowStates, remoteBundle.workflowStates, state);

  const mapId = createIdMapper(state.idMap);
  const mergedSchemaFieldsByLocalId = new Map<string, readonly PropertyFieldDefinition[]>();
  for (const schema of localBundle.entityPropertySchemas) {
    const mappedScopeId = schema.scopeId ? mapId(schema.scopeId) : null;
    const scopeKey = `${schema.entityType}:${schema.scopeType}:${mappedScopeId ?? ""}`;
    const existingRemote = index.remoteSchemasByKey.get(scopeKey);
    if (existingRemote) {
      state.idMap.set(schema.id, existingRemote.id);
      mergedSchemaFieldsByLocalId.set(
        schema.id,
        mergeSchemaFieldLists(existingRemote.fields, schema.fields),
      );
    }
  }

  return {
    spaceSlugByLocalId: mapped.spaceSlugByLocalId,
    projectSlugByLocalId: mapped.projectSlugByLocalId,
    projectKeyPrefixByLocalId: mapped.projectKeyPrefixByLocalId,
    workflowStateNameByLocalId: wfPlan.nameByLocalId,
    workflowStatePositionByLocalId: wfPlan.positionByLocalId,
    workflowStateIsDefaultByLocalId: wfPlan.isDefaultByLocalId,
    mergedSchemaFieldsByLocalId,
    skipSpaceIds: mapped.skipSpaceIds,
    skipCreateDocumentIds,
    skipWorkflowStateIds: wfPlan.skipIds,
  };
}
