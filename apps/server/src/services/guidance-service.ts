import {
  computeGuidanceContentHash,
  countBpeTokens,
  evaluateScopeAccess,
  GUIDANCE_ERROR_CODES,
  GUIDANCE_MAX_TOKENS_PER_LAYER,
  resolveHierarchicalGuidance,
  validateGuidanceAttestation,
  WORKFLOW_SCOPE_TYPES,
  type ContentTrustTier,
  type DocumentId,
  type GuidanceLayerCandidate,
  type GuidanceRejection,
  type GuidanceRejectionReason,
  type ProjectId,
  type ResolvedHierarchicalGuidance,
  type Space,
  type SpaceId,
  type WorkflowScopeType,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import { deriveDocumentTrustTier } from "../lib/trust.ts";
import type { Principal } from "../types.ts";
import {
  buildScopeFilter,
  getAllWorkspaceSpaces,
  loadAuthorizedProject,
} from "./scope-guard.ts";

export interface GuidanceServiceDeps {
  readonly kernel: InkadeDbKernel;
}

export interface ResolveGuidanceInput {
  readonly spaceId?: SpaceId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly maxTotalTokens?: number | undefined;
}

export interface GuidanceMetadataSummary {
  readonly scopeType:
    | typeof WORKFLOW_SCOPE_TYPES.byKey.Space
    | typeof WORKFLOW_SCOPE_TYPES.byKey.Project;
  readonly scopeId: string;
  readonly scopeName: string;
  readonly guidanceDocId: DocumentId;
  readonly title: string | null;
  readonly trustTier: ContentTrustTier | null;
  readonly ownerAttested: boolean;
  readonly rejectionReason: GuidanceRejectionReason | null;
  readonly tokenEstimate: number;
}

interface RawGuidanceRef {
  readonly layerKind: WorkflowScopeType;
  readonly scopeId: string;
  readonly scopeName: string;
  readonly docId: DocumentId;
  readonly depth: number;
}

/**
 * Resolves owner-attested hierarchical procedural guidance (`Space` ancestors + `Project`)
 * fail-closed so unattested, tampered, or out-of-scope articles are never injected into prompts.
 */
export class GuidanceService {
  constructor(private readonly deps: GuidanceServiceDeps) {}

  async resolveGuidance(
    principal: Principal,
    input: ResolveGuidanceInput = {},
  ): Promise<ResolvedHierarchicalGuidance> {
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    const spaceById = new Map<SpaceId, Space>(allSpaces.map((s) => [s.id, s]));

    let effectiveSpaceId = input.spaceId;
    let projectGuidanceRef: RawGuidanceRef | null = null;
    if (input.projectId) {
      const { project } = await loadAuthorizedProject(
        this.deps.kernel,
        principal,
        input.projectId,
        "read",
      );
      if (!effectiveSpaceId) {
        effectiveSpaceId = project.spaceId;
      }
      if (project.guidanceDocId) {
        projectGuidanceRef = {
          layerKind: WORKFLOW_SCOPE_TYPES.byKey.Project,
          scopeId: project.id,
          scopeName: project.name,
          docId: project.guidanceDocId,
          depth: 0,
        };
      }
    }

    const refs: RawGuidanceRef[] = [];
    if (effectiveSpaceId) {
      const spaceAccess = evaluateScopeAccess(
        principal.scope,
        "read",
        { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: effectiveSpaceId },
        allSpaces,
      );
      if (spaceAccess.allowed) {
        const visited = new Set<SpaceId>();
        let cursorId: SpaceId | null = effectiveSpaceId;
        let depth = 0;
        while (cursorId && !visited.has(cursorId)) {
          visited.add(cursorId);
          const space = spaceById.get(cursorId);
          if (!space) break;
          const spcAllowed = evaluateScopeAccess(
            principal.scope,
            "read",
            { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: space.id },
            allSpaces,
          ).allowed;
          if (spcAllowed && space.guidanceDocId) {
            refs.push({
              layerKind: WORKFLOW_SCOPE_TYPES.byKey.Space,
              scopeId: space.id,
              scopeName: space.name,
              docId: space.guidanceDocId,
              depth,
            });
          }
          depth += 1;
          cursorId = space.parentId;
        }
      }
    }

    if (projectGuidanceRef) {
      refs.push(projectGuidanceRef);
    }

    const candidates: GuidanceLayerCandidate[] = [];
    const preRejections: GuidanceRejection[] = [];

    const docs = await Promise.all(
      refs.map((ref) => this.deps.kernel.proseTree.getDocumentById(principal.workspaceId, ref.docId)),
    );

    for (let i = 0; i < refs.length; i += 1) {
      const ref = refs[i];
      if (!ref) continue;
      const doc = docs[i] ?? null;
      if (!doc) {
        preRejections.push({
          code: GUIDANCE_ERROR_CODES.UNATTESTED,
          layerKind: ref.layerKind,
          scopeId: ref.scopeId,
          docId: ref.docId,
          reason: "missing_attestation",
        });
        continue;
      }
      const docReadable = evaluateScopeAccess(
        principal.scope,
        "read",
        { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: doc.spaceId, tags: doc.tags, trustTier: doc.trustTier },
        allSpaces,
      ).allowed;
      if (!docReadable) {
        preRejections.push({
          code: GUIDANCE_ERROR_CODES.UNATTESTED,
          layerKind: ref.layerKind,
          scopeId: ref.scopeId,
          docId: ref.docId,
          reason: "untrusted_tier",
        });
        continue;
      }

      candidates.push({
        layerKind: ref.layerKind,
        scopeId: ref.scopeId,
        scopeName: ref.scopeName,
        docId: doc.id,
        title: doc.title,
        contentMarkdown: doc.contentMarkdown,
        contentHash: computeGuidanceContentHash(doc.title, doc.contentMarkdown),
        trustTier: doc.trustTier ?? deriveDocumentTrustTier(doc),
        ownerAttestedAt: doc.ownerAttestedAt ?? null,
        ownerAttestedHash: doc.ownerAttestedHash ?? null,
        trashedAt: doc.trashedAt,
        documentKind: doc.kind,
        depth: ref.depth,
      });
    }

    const resolved = resolveHierarchicalGuidance(candidates, {
      ...(input.maxTotalTokens !== undefined ? { maxTotalTokens: input.maxTotalTokens } : {}),
    });

    return {
      ...resolved,
      rejections: [...preRejections, ...resolved.rejections],
    };
  }

  /**
   * Lists guidance metadata summaries for `discover_schema` and governance UI without ever
   * exposing document body text.
   */
  async listGuidanceMetadata(
    principal: Principal,
    spaceIds?: readonly SpaceId[],
  ): Promise<readonly GuidanceMetadataSummary[]> {
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    const scopeFilter = buildScopeFilter(principal, allSpaces);
    if (scopeFilter.isEmpty) return [];

    const requestedSpaceSet = spaceIds && spaceIds.length > 0 ? new Set(spaceIds) : null;
    const accessibleSpaces = allSpaces.filter(
      (space) =>
        (!requestedSpaceSet || requestedSpaceSet.has(space.id)) &&
        evaluateScopeAccess(
          principal.scope,
          "read",
          { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: space.id },
          allSpaces,
        ).allowed,
    );

    const projectFilterIds =
      spaceIds && spaceIds.length > 0
        ? spaceIds
        : scopeFilter.spaceIds;
    const projects = await this.deps.kernel.work.listProjects(principal.workspaceId, {
      includeArchived: false,
      scope: {
        spaceIds: projectFilterIds,
        allowedEntityTypes: scopeFilter.allowedEntityTypes,
        tagAllowlist: scopeFilter.tagAllowlist,
      },
    });

    const targets: RawGuidanceRef[] = [];
    for (const space of accessibleSpaces) {
      if (!space.guidanceDocId) continue;
      targets.push({
        layerKind: WORKFLOW_SCOPE_TYPES.byKey.Space,
        scopeId: space.id,
        scopeName: space.name,
        docId: space.guidanceDocId,
        depth: 0,
      });
    }
    for (const project of projects) {
      if (!project.guidanceDocId) continue;
      if (requestedSpaceSet && !requestedSpaceSet.has(project.spaceId)) continue;
      const projectTags =
        scopeFilter.tagAllowlist !== undefined
          ? await this.deps.kernel.object.listTagsForEntity(
              principal.workspaceId,
              "project",
              project.id,
            )
          : undefined;
      const projectReadable = evaluateScopeAccess(
        principal.scope,
        "read",
        {
          entityType: CORE_ENTITY_TYPES.byKey.Project,
          spaceId: project.spaceId,
          ...(projectTags ? { tags: projectTags } : {}),
        },
        allSpaces,
      ).allowed;
      if (!projectReadable) continue;
      targets.push({
        layerKind: WORKFLOW_SCOPE_TYPES.byKey.Project,
        scopeId: project.id,
        scopeName: project.name,
        docId: project.guidanceDocId,
        depth: 0,
      });
    }

    if (targets.length === 0) return [];
    const docs = await Promise.all(
      targets.map((t) => this.deps.kernel.proseTree.getDocumentById(principal.workspaceId, t.docId)),
    );

    const summaries: GuidanceMetadataSummary[] = [];
    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i];
      if (!target) continue;
      const doc = docs[i] ?? null;
      const scopeType = target.layerKind === WORKFLOW_SCOPE_TYPES.byKey.Project ? "project" : "space";
      if (!doc) {
        summaries.push({
          scopeType,
          scopeId: target.scopeId,
          scopeName: target.scopeName,
          guidanceDocId: target.docId,
          title: null,
          trustTier: null,
          ownerAttested: false,
          rejectionReason: "missing_attestation",
          tokenEstimate: 0,
        });
        continue;
      }

      const docReadable = evaluateScopeAccess(
        principal.scope,
        "read",
        { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: doc.spaceId, tags: doc.tags, trustTier: doc.trustTier },
        allSpaces,
      ).allowed;
      if (!docReadable) {
        summaries.push({
          scopeType,
          scopeId: target.scopeId,
          scopeName: target.scopeName,
          guidanceDocId: target.docId,
          title: null,
          trustTier: null,
          ownerAttested: false,
          rejectionReason: "untrusted_tier",
          tokenEstimate: 0,
        });
        continue;
      }

      const trustTier = doc.trustTier ?? deriveDocumentTrustTier(doc);
      const rejection = validateGuidanceAttestation({
        layerKind: target.layerKind,
        scopeId: target.scopeId,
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
      summaries.push({
        scopeType,
        scopeId: target.scopeId,
        scopeName: target.scopeName,
        guidanceDocId: doc.id,
        title: doc.title,
        trustTier,
        ownerAttested: rejection === null,
        rejectionReason: rejection?.reason ?? null,
        tokenEstimate:
          rejection === null
            ? Math.min(countBpeTokens(doc.contentMarkdown), GUIDANCE_MAX_TOKENS_PER_LAYER)
            : 0,
      });
    }

    return summaries;
  }
}
