import {
  CORE_ENTITY_TYPES,
  createClientDeterministicId,
  DOCUMENT_VISIBILITIES,
  getEntitySyncMetadata,
  isSystemSpaceId,
  type DocumentRecord,
  type EntityPropertySchema,
  type IdPrefix,
  type OpenEntityType,
  type PropertyFieldDefinition,
  type Space,
} from "@inkade/core";
import {
  createIdMapper,
  mergeSchemaFieldLists,
  planWorkflowStates,
  resolveUniqueProjectKeyPrefix,
  resolveUniqueSlug,
} from "./remap-helpers.ts";
import { recordMappedExistingEntity } from "./state.ts";
import type {
  MigrationRemapPlan,
  MutableMigrationState,
  PulledWorkspaceBundle,
} from "./types.ts";

function allocateNonCollidingId(prefix: IdPrefix, usedIds: Set<string>): string {
  for (;;) {
    const candidate = createClientDeterministicId(prefix);
    if (!usedIds.has(candidate)) {
      usedIds.add(candidate);
      return candidate;
    }
  }
}

class CollisionIdAllocator {
  constructor(
    private readonly usedIds: Set<string>,
    private readonly state: MutableMigrationState,
  ) {}

  allocate(oldId: string, entityType: OpenEntityType): string {
    const existing = this.state.idMap.get(oldId);
    if (existing) {
      this.usedIds.add(existing);
      return existing;
    }
    const prefix = getEntitySyncMetadata(entityType)?.idPrefix ?? null;
    if (prefix === null) {
      this.state.idMap.set(oldId, oldId);
      return oldId;
    }
    if (this.usedIds.has(oldId)) {
      const freshId = allocateNonCollidingId(prefix, this.usedIds);
      this.state.idMap.set(oldId, freshId);
      return freshId;
    }
    // Persist identity mappings too: without them a resumed run would see its own already
    // written ids as fresh collisions and reallocate them, duplicating every applied entity.
    this.usedIds.add(oldId);
    this.state.idMap.set(oldId, oldId);
    return oldId;
  }
}

interface RemoteCollisionIndex {
  readonly usedRemoteIds: Set<string>;
  readonly usedSpaceSlugs: Set<string>;
  readonly usedProjectSlugs: Set<string>;
  readonly usedProjectPrefixes: Set<string>;
  readonly remoteSystemSpace: Space | undefined;
  readonly remoteDailyByDate: Map<string, DocumentRecord>;
  readonly remoteSchemasByKey: Map<string, EntityPropertySchema>;
}

function collectRemoteCollisionIndex(remoteBundle: PulledWorkspaceBundle): RemoteCollisionIndex {
  const usedRemoteIds = new Set<string>();
  for (const idSet of remoteBundle.idsByType.values()) {
    for (const id of idSet) {
      usedRemoteIds.add(id);
    }
  }
  const remoteDailyByDate = new Map<string, DocumentRecord>();
  for (const doc of remoteBundle.documents) {
    if (doc.trashedAt === null && doc.dailyDate) {
      remoteDailyByDate.set(doc.dailyDate, doc);
    }
  }
  const remoteSchemasByKey = new Map<string, EntityPropertySchema>();
  for (const schema of remoteBundle.entityPropertySchemas) {
    remoteSchemasByKey.set(`${schema.entityType}:${schema.scopeType}:${schema.scopeId ?? ""}`, schema);
  }
  return {
    usedRemoteIds,
    usedSpaceSlugs: new Set<string>(remoteBundle.spaces.map((s) => s.slug)),
    usedProjectSlugs: new Set<string>(remoteBundle.projects.map((p) => p.slug)),
    usedProjectPrefixes: new Set<string>(remoteBundle.projects.map((p) => p.keyPrefix.toUpperCase())),
    remoteSystemSpace: remoteBundle.spaces.find((s) => isSystemSpaceId(s.id)),
    remoteDailyByDate,
    remoteSchemasByKey,
  };
}

function allocateRemainingRegistryEntities(
  localBundle: PulledWorkspaceBundle,
  allocator: CollisionIdAllocator,
): void {
  const remainingTypes: readonly OpenEntityType[] = [
    CORE_ENTITY_TYPES.byKey.ProjectMilestone,
    CORE_ENTITY_TYPES.byKey.OutlineNode,
    CORE_ENTITY_TYPES.byKey.Task,
    CORE_ENTITY_TYPES.byKey.EntityTag,
    CORE_ENTITY_TYPES.byKey.EntityComment,
    CORE_ENTITY_TYPES.byKey.EntityLink,
    CORE_ENTITY_TYPES.byKey.ObjectBlob,
    CORE_ENTITY_TYPES.byKey.DocumentTemplate,
    CORE_ENTITY_TYPES.byKey.SavedView,
    CORE_ENTITY_TYPES.byKey.AttachmentMeta,
    CORE_ENTITY_TYPES.byKey.DocumentAsset,
    CORE_ENTITY_TYPES.byKey.DocumentArtifact,
    CORE_ENTITY_TYPES.byKey.TaskReminder,
    CORE_ENTITY_TYPES.byKey.ContextPack,
    CORE_ENTITY_TYPES.byKey.FocusSession,
    CORE_ENTITY_TYPES.byKey.ThreadBinding,
    CORE_ENTITY_TYPES.byKey.CalendarEvent,
  ];
  for (const entityType of remainingTypes) {
    const meta = getEntitySyncMetadata(entityType);
    if (!meta || meta.idPrefix === null) continue;
    const ids = localBundle.idsByType.get(entityType);
    if (!ids) continue;
    for (const id of ids) {
      allocator.allocate(id, entityType);
    }
  }
  for (const obj of localBundle.customObjects) {
    if (obj.deletedAt !== null || obj.visibility !== DOCUMENT_VISIBILITIES.byKey.User) continue;
    allocator.allocate(obj.id, obj.typeId);
  }
}

export function buildBlankRemotePlan(
  localBundle: PulledWorkspaceBundle,
  remoteBundle: PulledWorkspaceBundle,
  state: MutableMigrationState,
): MigrationRemapPlan {
  const remoteSystemSpace = remoteBundle.spaces.find((s) => isSystemSpaceId(s.id));
  const spaceSlugByLocalId = new Map<string, string>();
  const skipSpaceIds = new Set<string>();
  for (const space of localBundle.spaces) {
    spaceSlugByLocalId.set(space.id, space.slug);
    if (isSystemSpaceId(space.id) && remoteSystemSpace) {
      if (space.id !== remoteSystemSpace.id) {
        state.idMap.set(space.id, remoteSystemSpace.id);
      }
      skipSpaceIds.add(space.id);
      recordMappedExistingEntity(state, "space", remoteSystemSpace.id);
    }
  }
  const wfPlan = planWorkflowStates(
    localBundle.workflowStates,
    remoteBundle.workflowStates,
    state,
    null,
  );
  const projectSlugByLocalId = new Map<string, string>();
  const projectKeyPrefixByLocalId = new Map<string, string>();
  for (const project of localBundle.projects) {
    projectSlugByLocalId.set(project.id, project.slug);
    projectKeyPrefixByLocalId.set(project.id, project.keyPrefix);
  }
  return {
    spaceSlugByLocalId,
    projectSlugByLocalId,
    projectKeyPrefixByLocalId,
    workflowStateNameByLocalId: wfPlan.nameByLocalId,
    workflowStatePositionByLocalId: wfPlan.positionByLocalId,
    workflowStateIsDefaultByLocalId: wfPlan.isDefaultByLocalId,
    mergedSchemaFieldsByLocalId: new Map(),
    skipSpaceIds,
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
  const index = collectRemoteCollisionIndex(remoteBundle);
  const allocator = new CollisionIdAllocator(index.usedRemoteIds, state);
  const spaceSlugByLocalId = new Map<string, string>();
  const skipSpaceIds = new Set<string>();
  const skipCreateDocumentIds = new Set<string>();

  for (const space of localBundle.spaces) {
    if (isSystemSpaceId(space.id) && index.remoteSystemSpace) {
      if (space.id !== index.remoteSystemSpace.id) {
        state.idMap.set(space.id, index.remoteSystemSpace.id);
      }
      skipSpaceIds.add(space.id);
      spaceSlugByLocalId.set(space.id, index.remoteSystemSpace.slug);
      recordMappedExistingEntity(state, "space", index.remoteSystemSpace.id);
      continue;
    }
    allocator.allocate(space.id, "space");
    spaceSlugByLocalId.set(space.id, resolveUniqueSlug(space.slug, index.usedSpaceSlugs, "space"));
  }

  const projectSlugByLocalId = new Map<string, string>();
  const projectKeyPrefixByLocalId = new Map<string, string>();
  for (const project of localBundle.projects) {
    allocator.allocate(project.id, "project");
    projectSlugByLocalId.set(
      project.id,
      resolveUniqueSlug(project.slug, index.usedProjectSlugs, "project"),
    );
    projectKeyPrefixByLocalId.set(
      project.id,
      resolveUniqueProjectKeyPrefix(project.keyPrefix, index.usedProjectPrefixes),
    );
  }

  const wfPlan = planWorkflowStates(
    localBundle.workflowStates,
    remoteBundle.workflowStates,
    state,
    (oldId) => allocator.allocate(oldId, "workflow_state"),
  );

  for (const doc of localBundle.documents) {
    if (doc.trashedAt !== null) continue;
    const remoteDaily = doc.dailyDate ? index.remoteDailyByDate.get(doc.dailyDate) : undefined;
    if (remoteDaily) {
      state.redirectedDocuments.set(doc.id, remoteDaily.id);
      if (doc.id !== remoteDaily.id) {
        state.idMap.set(doc.id, remoteDaily.id);
      }
      skipCreateDocumentIds.add(doc.id);
      recordMappedExistingEntity(state, "document", remoteDaily.id);
      warnings.push(
        `Colliding singleton document "${doc.title || doc.dailyDate || doc.id}" merged into existing remote document ${remoteDaily.id}.`,
      );
      continue;
    }
    allocator.allocate(doc.id, "document");
  }

  const mapId = createIdMapper(state.idMap);
  const mergedSchemaFieldsByLocalId = new Map<string, readonly PropertyFieldDefinition[]>();
  for (const schema of localBundle.entityPropertySchemas) {
    const mappedScopeId = schema.scopeId ? mapId(schema.scopeId) : null;
    const scopeKey = `${schema.entityType}:${schema.scopeType}:${mappedScopeId ?? ""}`;
    const existingRemote = index.remoteSchemasByKey.get(scopeKey);
    if (existingRemote) {
      if (schema.id !== existingRemote.id) {
        state.idMap.set(schema.id, existingRemote.id);
      }
      mergedSchemaFieldsByLocalId.set(
        schema.id,
        mergeSchemaFieldLists(existingRemote.fields, schema.fields),
      );
    } else {
      allocator.allocate(schema.id, "entity_property_schema");
    }
  }

  allocateRemainingRegistryEntities(localBundle, allocator);

  return {
    spaceSlugByLocalId,
    projectSlugByLocalId,
    projectKeyPrefixByLocalId,
    workflowStateNameByLocalId: wfPlan.nameByLocalId,
    workflowStatePositionByLocalId: wfPlan.positionByLocalId,
    workflowStateIsDefaultByLocalId: wfPlan.isDefaultByLocalId,
    mergedSchemaFieldsByLocalId,
    skipSpaceIds,
    skipCreateDocumentIds,
    skipWorkflowStateIds: wfPlan.skipIds,
  };
}
