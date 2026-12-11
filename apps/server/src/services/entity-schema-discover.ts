import {
  asSpaceId,
  computeGuidanceContentHash,
  CORE_ENTITY_TYPES,
  countBpeTokens,
  ENTITY_REGISTRY,
  InkadeError,
  validateGuidanceAttestation,
  type EntityModuleDescriptor,
  type EntityPropertySchema,
  type EntityType,
  type ProjectId,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type WorkflowStateRecord,
} from "@inkade/core";
import { deriveDocumentTrustTier } from "../lib/trust.ts";
import type { Principal } from "../types.ts";
import type { EntityQueryDeps } from "./entity-query-helpers.ts";
import {
  assertScope,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  loadAuthorizedProject,
  matchesAnyEntityType,
} from "./scope-guard.ts";

export interface DiscoverSchemaInput {
  readonly spaceId?: SpaceId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly entityType?: EntityType | undefined;
  readonly includeGuidanceMeta?: boolean | undefined;
  readonly includeWorkflowStates?: boolean | undefined;
  readonly includePropertySchemas?: boolean | undefined;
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
  readonly entityTypes: readonly EntityModuleDescriptor[];
  readonly workflowStates?: readonly WorkflowStateRecord[] | undefined;
  readonly propertySchemas?: readonly EntityPropertySchema[] | undefined;
  readonly guidanceDocs?: readonly DiscoverGuidanceMetaItem[] | undefined;
}

async function collectGuidanceMeta(
  deps: EntityQueryDeps,
  principal: Principal,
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
    const doc = await deps.documentRepo.getDocumentById(principal.workspaceId, ptr.guidanceDocId);
    if (!doc || doc.trashedAt !== null) continue;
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

export async function discoverSchemaOp(
  deps: EntityQueryDeps,
  principal: Principal,
  input: DiscoverSchemaInput = {},
): Promise<DiscoverSchemaResponse> {
  const allSpaces = await getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId);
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
    assertScope(principal.scope, "read", { entityType: "space", spaceId: input.spaceId }, allSpaces);
    visibleSpaces = visibleSpaces.filter((s) => s.id === input.spaceId);
  }

  let scopedProject: ProjectRecord | null = null;
  if (input.projectId) {
    const loaded = await loadAuthorizedProject(
      { projectRepo: deps.projectRepo, spaceRepo: deps.spaceRepo, entityTagRepo: deps.entityTagRepo },
      principal,
      input.projectId,
      "read",
    );
    scopedProject = loaded.project;
    visibleSpaces = visibleSpaces.filter((s) => s.id === scopedProject?.spaceId);
  }

  const allowed = principal.scope.allowedEntityTypes;
  const descriptors: EntityModuleDescriptor[] = CORE_ENTITY_TYPES.map((t) => ENTITY_REGISTRY[t]).filter(
    (d) => {
      if (input.entityType && d.entityType !== input.entityType) return false;
      return matchesAnyEntityType(d.entityType, allowed);
    },
  );

  const visibleSpaceIds = new Set(visibleSpaces.map((s) => s.id));
  const workflowStates =
    input.includeWorkflowStates === false
      ? undefined
      : (await deps.workflowStateRepo.listWorkflowStates(principal.workspaceId)).filter((st) => {
          if (st.scopeType === "workspace") return visibleSpaces.length > 0;
          if (st.scopeType === "space" && st.scopeId) return visibleSpaceIds.has(asSpaceId(st.scopeId));
          return input.projectId ? st.scopeId === input.projectId : true;
        });

  const propertySchemas =
    input.includePropertySchemas === false
      ? undefined
      : (await deps.entityPropertyRepo.listPropertySchemas(principal.workspaceId, input.entityType)).filter(
          (sc) => {
            if (sc.scopeType === "space" && sc.scopeId) return visibleSpaceIds.has(asSpaceId(sc.scopeId));
            if (sc.scopeType === "project" && input.projectId) return sc.scopeId === input.projectId;
            return true;
          },
        );

  const guidanceDocs =
    input.includeGuidanceMeta === false
      ? undefined
      : await collectGuidanceMeta(deps, principal, visibleSpaces, scopedProject);

  return {
    spaces: visibleSpaces,
    entityTypes: descriptors,
    ...(workflowStates !== undefined ? { workflowStates } : {}),
    ...(propertySchemas !== undefined ? { propertySchemas } : {}),
    ...(guidanceDocs !== undefined ? { guidanceDocs } : {}),
  };
}
