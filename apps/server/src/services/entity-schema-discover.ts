import {
  asSpaceId,
  computeGuidanceContentHash,
  CORE_ENTITY_TYPES,
  countBpeTokens,
  DOCUMENT_VISIBILITIES,
  ENTITY_REGISTRY,
  InkadeError,
  isCustomEntityType,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  propertyFieldsToJsonSchema,
  resolveAllowedSpaceIds,
  resolveEffectivePropertySchema,
  validateGuidanceAttestation,
  WORKFLOW_SCOPE_TYPES,
  type EntityModuleDescriptor,
  type EntityPropertySchema,
  type OpenEntityType,
  type ProjectId,
  type ProjectRecord,
  type PropertyFieldDefinition,
  type Space,
  type SpaceId,
  type WorkflowStateRecord,
} from "@inkade/core";
import { deriveDocumentTrustTier } from "../lib/trust.ts";
import type { Principal } from "../types.ts";
import type { EntityQueryDeps } from "./entity-query-helpers.ts";
import {
  assertScope,
  buildEntityScopePushdown,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  loadAuthorizedProject,
  matchesAnyEntityType,
  rethrowAsResourceNotFound,
} from "./scope-guard.ts";

export interface DiscoverSchemaInput {
  readonly spaceId?: SpaceId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly entityType?: OpenEntityType | undefined;
  readonly includeGuidanceMeta?: boolean | undefined;
  readonly includeWorkflowStates?: boolean | undefined;
  readonly includePropertySchemas?: boolean | undefined;
}


export interface CustomObjectTypeDescriptor {
  readonly entityType: OpenEntityType;
  readonly name: string;
  readonly pluralName: string;
  readonly icon: string | null;
  readonly description: string;
  readonly capabilities: readonly string[];
  readonly defaultLayout: "table" | "cards" | "board";
  readonly builtIn: false;
  readonly allowAgentWrite: boolean;
  readonly fields: readonly PropertyFieldDefinition[];
  readonly jsonSchema: Record<string, unknown>;
}

export interface DiscoverGuidanceMetaItem {
  readonly scopeType: "space" | "project";
  readonly scopeId: string;
  readonly guidanceDocId: string;
  readonly title: string;
  readonly trustTier: string;
  readonly ownerAttested: boolean;
  readonly tokenEstimate: number;
}

export interface DiscoverSchemaResponse {
  readonly spaces: readonly Space[];
  readonly entityTypes: readonly (EntityModuleDescriptor | CustomObjectTypeDescriptor)[];
  readonly workflowStates?: readonly WorkflowStateRecord[] | undefined;
  readonly propertySchemas?: readonly EntityPropertySchema[] | undefined;
  readonly guidanceDocs?: readonly DiscoverGuidanceMetaItem[] | undefined;
}

async function collectGuidanceMeta(
  deps: EntityQueryDeps,
  principal: Principal,
  allSpaces: readonly Space[],
  visibleSpaces: readonly Space[],
  scopedProject: ProjectRecord | null,
): Promise<DiscoverGuidanceMetaItem[]> {
  const guidanceDocs: DiscoverGuidanceMetaItem[] = [];
  const pointers: Array<{
    readonly scopeType: "space" | "project";
    readonly scopeId: string;
    readonly guidanceDocId: ProjectRecord["guidanceDocId"];
  }> = [];
  for (const sp of visibleSpaces) {
    if (sp.guidanceDocId) {
      pointers.push({ scopeType: "space", scopeId: sp.id, guidanceDocId: sp.guidanceDocId });
    }
  }
  if (scopedProject?.guidanceDocId) {
    pointers.push({
      scopeType: "project",
      scopeId: scopedProject.id,
      guidanceDocId: scopedProject.guidanceDocId,
    });
  }
  for (const ptr of pointers) {
    if (!ptr.guidanceDocId) continue;
    const doc = await deps.kernel.proseTree.getDocumentById(principal.workspaceId, ptr.guidanceDocId);
    if (!doc || doc.trashedAt !== null || doc.visibility !== DOCUMENT_VISIBILITIES.byKey.User) continue;
    if (
      !hasScopeAccess(
        principal.scope,
        "read",
        { entityType: "document", spaceId: doc.spaceId, tags: doc.tags },
        allSpaces,
      )
    ) {
      continue;
    }
    const trustTier = doc.trustTier ?? deriveDocumentTrustTier(doc);
    const rejection = validateGuidanceAttestation({
      layerKind: ptr.scopeType,
      scopeId: ptr.scopeId,
      docId: doc.id,
      title: doc.title,
      contentMarkdown: doc.contentMarkdown,
      contentHash: computeGuidanceContentHash(doc.title, doc.contentMarkdown),
      trustTier,
      ownerAttestedAt: doc.ownerAttestedAt ?? null,
      ownerAttestedHash: doc.ownerAttestedHash ?? null,
      trashedAt: doc.trashedAt,
      documentKind: doc.kind,
    });
    guidanceDocs.push({
      scopeType: ptr.scopeType,
      scopeId: ptr.scopeId,
      guidanceDocId: doc.id,
      title: doc.title,
      trustTier,
      ownerAttested: rejection === null,
      tokenEstimate: countBpeTokens(doc.contentMarkdown),
    });
  }
  return guidanceDocs;
}

function resolveReadableSpacesForEntityType(
  principal: Principal,
  allSpaces: readonly Space[],
  entityType: OpenEntityType,
  filterSpaceId?: SpaceId,
  scopedProject?: ProjectRecord | null,
): ReadonlySet<SpaceId> {
  if (!matchesAnyEntityType(entityType, principal.scope.allowedEntityTypes)) {
    return new Set();
  }
  const allowedSpaces = resolveAllowedSpaceIds(principal.scope, allSpaces);
  const spaceSet = new Set<SpaceId>();
  for (const space of allSpaces) {
    if (filterSpaceId && space.id !== filterSpaceId) continue;
    if (scopedProject && space.id !== scopedProject.spaceId) continue;
    if (allowedSpaces !== "*" && !allowedSpaces.has(space.id)) continue;
    if (!hasScopeAccess(principal.scope, "read", { entityType, spaceId: space.id }, allSpaces)) {
      continue;
    }
    spaceSet.add(space.id);
  }
  return spaceSet;
}

async function resolveVisibleProjectIds(
  deps: EntityQueryDeps,
  principal: Principal,
  allSpaces: readonly Space[],
  allowedSpaceIds: ReadonlySet<SpaceId>,
  requestedProjectId?: ProjectId,
): Promise<ReadonlySet<string>> {
  if (allowedSpaceIds.size === 0) return new Set();
  const projectPushdown = buildEntityScopePushdown(principal, allSpaces, "project");
  if (projectPushdown.isEmpty) return new Set();
  const projects = await deps.kernel.work.listProjects(principal.workspaceId, {
    includeArchived: false,
    scope: projectPushdown.filter,
  });
  const ids = new Set<string>();
  for (const project of projects) {
    if (requestedProjectId && project.id !== requestedProjectId) continue;
    if (!allowedSpaceIds.has(project.spaceId)) continue;
    ids.add(project.id);
  }
  return ids;
}

async function discoverVisibleWorkflowStates(
  deps: EntityQueryDeps,
  principal: Principal,
  allSpaces: readonly Space[],
  input: DiscoverSchemaInput,
  scopedProject: ProjectRecord | null,
): Promise<WorkflowStateRecord[]> {
  if (!matchesAnyEntityType("workflow_state", principal.scope.allowedEntityTypes)) {
    return [];
  }
  const readableSpaceIds = resolveReadableSpacesForEntityType(
    principal,
    allSpaces,
    "workflow_state",
    input.spaceId,
    scopedProject,
  );
  if (readableSpaceIds.size === 0) return [];
  const visibleProjectIds = await resolveVisibleProjectIds(
    deps,
    principal,
    allSpaces,
    readableSpaceIds,
    input.projectId,
  );
  const states = await deps.kernel.work.listWorkflowStates(principal.workspaceId);
  return states.filter((st) => {
    if (st.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Workspace) return true;
    if (st.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space) {
      return Boolean(st.scopeId && readableSpaceIds.has(asSpaceId(st.scopeId)));
    }
    if (st.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Project) {
      return Boolean(st.scopeId && visibleProjectIds.has(st.scopeId));
    }
    return false;
  });
}

async function discoverVisiblePropertySchemas(
  deps: EntityQueryDeps,
  principal: Principal,
  allSpaces: readonly Space[],
  input: DiscoverSchemaInput,
  scopedProject: ProjectRecord | null,
): Promise<EntityPropertySchema[]> {
  if (!matchesAnyEntityType("entity_property_schema", principal.scope.allowedEntityTypes)) {
    return [];
  }
  const readableSpaceIds = resolveReadableSpacesForEntityType(
    principal,
    allSpaces,
    "entity_property_schema",
    input.spaceId,
    scopedProject,
  );
  if (readableSpaceIds.size === 0) return [];
  const visibleProjectIds = await resolveVisibleProjectIds(
    deps,
    principal,
    allSpaces,
    readableSpaceIds,
    input.projectId,
  );
  const schemas = await deps.kernel.object.listPropertySchemas(
    principal.workspaceId,
    input.entityType,
  );
  return schemas.filter((sc) => {
    if (sc.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace || sc.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Template) return true;
    if (sc.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space) {
      return Boolean(sc.scopeId && readableSpaceIds.has(asSpaceId(sc.scopeId)));
    }
    if (sc.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Project) {
      return Boolean(sc.scopeId && visibleProjectIds.has(sc.scopeId));
    }
    return false;
  });
}

export async function discoverSchemaOp(
  deps: EntityQueryDeps,
  principal: Principal,
  input: DiscoverSchemaInput = {},
): Promise<DiscoverSchemaResponse> {
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  let visibleSpaces = allSpaces.filter((s) =>
    hasScopeAccess(
      principal.scope,
      "read",
      { entityType: input.entityType ?? "document", spaceId: s.id },
      allSpaces,
    ),
  );

  if (input.spaceId) {
    if (!allSpaces.some((s) => s.id === input.spaceId)) {
      throw new InkadeError("NOT_FOUND", `Space "${input.spaceId}" not found`);
    }
    try {
      assertScope(
        principal.scope,
        "read",
        { entityType: "space", spaceId: input.spaceId },
        allSpaces,
        { hideUnseen: true },
      );
    } catch (err) {
      rethrowAsResourceNotFound(err, `Space "${input.spaceId}" not found`);
    }
    visibleSpaces = visibleSpaces.filter((s) => s.id === input.spaceId);
  }

  let scopedProject: ProjectRecord | null = null;
  if (input.projectId) {
    const loaded = await loadAuthorizedProject(
      deps.kernel,
      principal,
      input.projectId,
      "read",
    );
    scopedProject = loaded.project;
    visibleSpaces = visibleSpaces.filter((s) => s.id === scopedProject?.spaceId);
  }

  const allowed = principal.scope.allowedEntityTypes;
  const coreDescriptors: readonly EntityModuleDescriptor[] = CORE_ENTITY_TYPES.values.map(
    (t) => ENTITY_REGISTRY[t],
  ).filter((d) => {
    if (input.entityType && d.entityType !== input.entityType) return false;
    return matchesAnyEntityType(d.entityType, allowed);
  });
  const customDescriptors: CustomObjectTypeDescriptor[] = [];
  if (input.entityType === undefined || isCustomEntityType(input.entityType)) {
    const registered = await deps.kernel.object.listObjectTypes(principal.workspaceId);
    const allowedSpaces = resolveAllowedSpaceIds(principal.scope, allSpaces);
    for (const type of registered) {
      if (!isCustomEntityType(type.typeId) || type.deletedAt !== null) continue;
      if (input.entityType !== undefined && input.entityType !== type.typeId) continue;
      if (!matchesAnyEntityType(type.typeId, allowed)) continue;
      if (
        allowedSpaces !== "*" &&
        !hasScopeAccess(
          principal.scope,
          "read",
          { entityType: type.typeId, spaceId: null },
          allSpaces,
        )
      ) {
        continue;
      }
      const schemas = await deps.kernel.object.listPropertySchemas(
        principal.workspaceId,
        type.typeId,
      );
      const fields = resolveEffectivePropertySchema({
        workspace: schemas.find((sc) => sc.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace)?.fields,
      });
      customDescriptors.push({
        entityType: type.typeId,
        name: type.name,
        pluralName: type.pluralName,
        icon: type.icon,
        description: type.description,
        capabilities: type.capabilities,
        defaultLayout: type.defaultLayout,
        builtIn: false,
        allowAgentWrite: type.allowAgentWrite,
        fields,
        jsonSchema: propertyFieldsToJsonSchema(fields),
      });
    }
  }
  const descriptors: readonly (EntityModuleDescriptor | CustomObjectTypeDescriptor)[] = [
    ...coreDescriptors,
    ...customDescriptors,
  ];

  const workflowStates =
    input.includeWorkflowStates === false
      ? undefined
      : await discoverVisibleWorkflowStates(deps, principal, allSpaces, input, scopedProject);

  const propertySchemas =
    input.includePropertySchemas === false
      ? undefined
      : await discoverVisiblePropertySchemas(deps, principal, allSpaces, input, scopedProject);

  const guidanceDocs =
    input.includeGuidanceMeta === false
      ? undefined
      : await collectGuidanceMeta(deps, principal, allSpaces, visibleSpaces, scopedProject);

  return {
    spaces: visibleSpaces,
    entityTypes: descriptors,
    ...(workflowStates !== undefined ? { workflowStates } : {}),
    ...(propertySchemas !== undefined ? { propertySchemas } : {}),
    ...(guidanceDocs !== undefined ? { guidanceDocs } : {}),
  };
}
