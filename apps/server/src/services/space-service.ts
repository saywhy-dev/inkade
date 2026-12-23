import {
  computeGuidanceContentHash,
  evaluateScopeAccess,
  GUIDANCE_ERROR_CODES,
  InkadeError,
  validateGuidanceAttestation,
  type CreateSpaceInput,
  type DocumentId,
  type Space,
  type SpaceId,
  type SpaceSummaryResponse,
  type UpdateSpaceInput,
  CORE_ENTITY_TYPES,
  WORKFLOW_SCOPE_TYPES,
} from "@inkade/core";
import type { InkadeDbKernel, WorkspaceAuthStore } from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import { deriveDocumentTrustTier } from "../lib/trust.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import {
  assertScope,
  buildScopeFilter,
  getAllWorkspaceSpaces,
  loadAuthorizedActiveDocument,
} from "./scope-guard.ts";
import { publishSpaceEntityChanged } from "../realtime/entity-events.ts";

/** Space listing options derived from the concrete store signature (no port mirror). */
type ListSpacesOptions = Parameters<WorkspaceAuthStore["listSpaces"]>[1];

export class SpaceService {
  constructor(
    private readonly kernel: Pick<
      InkadeDbKernel,
      "workspaceAuth" | "proseTree" | "getCachedWorkspaceSpaces"
    >,
    private readonly sseHub: SseHub,
  ) {}

  /**
   * Publishes one space entity-change frame.
   *
   * Inside a `CommandPipeline` (`ctx.postCommit` present) the frame is queued and only fires after
   * the outermost transaction commits, so a rolled-back space write emits zero SSE frames.
   */
  private publishSpaceChange(
    principal: Principal,
    spaceId: SpaceId,
    action: "created" | "updated" | "archived" | "deleted",
    ctx?: ExecutionContext,
  ): void {
    if (ctx?.suppressSse) return;
    const change = { entity: "space", action, entityId: spaceId } as const;
    const publish = (): void => {
      publishSpaceEntityChanged(this.sseHub, principal, spaceId, change);
    };
    const postCommit = ctx?.postCommit;
    if (postCommit !== undefined) {
      postCommit.enqueueSse(publish);
      return;
    }
    publish();
  }

  private async assertValidSpaceGuidanceDoc(
    principal: Principal,
    scopeId: string,
    guidanceDocId: DocumentId | null | undefined,
  ): Promise<void> {
    if (!guidanceDocId) return;
    const { doc } = await loadAuthorizedActiveDocument(
      this.kernel,
      principal,
      guidanceDocId,
      "read",
    );
    const contentHash = computeGuidanceContentHash(doc.title, doc.contentMarkdown);
    const rejection = validateGuidanceAttestation({
      layerKind: WORKFLOW_SCOPE_TYPES.byKey.Space,
      scopeId,
      docId: doc.id,
      title: doc.title,
      contentMarkdown: doc.contentMarkdown,
      contentHash,
      trustTier: doc.trustTier ?? deriveDocumentTrustTier(doc),
      ownerAttestedAt: doc.ownerAttestedAt ?? null,
      ownerAttestedHash: doc.ownerAttestedHash ?? null,
      trashedAt: doc.trashedAt,
      documentKind: doc.kind,
    });
    if (rejection) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Guidance document "${guidanceDocId}" must be an active, owner-authored, owner-attested article`,
        {
          code: GUIDANCE_ERROR_CODES.UNATTESTED,
          reason: rejection.reason,
          docId: guidanceDocId,
        },
      );
    }
  }

  async listSpaces(
    principal: Principal,
    options?: ListSpacesOptions,
  ): Promise<readonly Space[]> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.kernel,
      principal.workspaceId,
    );
    const spaces = options?.includeArchived
      ? allSpaces
      : allSpaces.filter((space) => space.archivedAt === null);

    return spaces.filter(
      (space) =>
        evaluateScopeAccess(
          principal.scope,
          "read",
          { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: space.id },
          allSpaces,
        ).allowed,
    );
  }

  async getSpace(principal: Principal, spaceId: SpaceId): Promise<Space> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.kernel,
      principal.workspaceId,
    );
    const space = allSpaces.find((item) => item.id === spaceId);
    if (!space) {
      throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
    }
    assertScope(principal.scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: space.id }, allSpaces);
    return space;
  }

  async getSpaceSummary(
    principal: Principal,
    spaceId: SpaceId,
  ): Promise<SpaceSummaryResponse> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.kernel,
      principal.workspaceId,
    );
    const space = allSpaces.find((item) => item.id === spaceId);
    if (!space) {
      throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
    }
    assertScope(principal.scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: space.id }, allSpaces);

    const filter = buildScopeFilter(principal, allSpaces);
    if (filter.isEmpty) {
      return {
        spaceId,
        documentCount: 0,
        directDocumentCount: 0,
        openTaskCount: 0,
        completedTaskCount: 0,
        activeThreadCount: 0,
        waitingThreadCount: 0,
        openCommentCount: 0,
        pinnedDocuments: [],
      };
    }
    return this.kernel.workspaceAuth.getSpaceSummary(principal.workspaceId, spaceId, filter);
  }

  async createSpace(
    principal: Principal,
    input: CreateSpaceInput,
    ctx?: ExecutionContext,
  ): Promise<Space> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.kernel,
      principal.workspaceId,
    );

    if (input.parentId) {
      assertScope(
        principal.scope,
        "write",
        { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: input.parentId },
        allSpaces,
      );
    } else {
      assertScope(principal.scope, "write", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: null }, allSpaces);
    }
    await this.assertValidSpaceGuidanceDoc(principal, "new", input.guidanceDocId);

    const created = await this.kernel.workspaceAuth.createSpace(principal.workspaceId, input);
    this.publishSpaceChange(principal, created.id, "created", ctx);
    return created;
  }

  async updateSpace(
    principal: Principal,
    spaceId: SpaceId,
    input: UpdateSpaceInput,
    ctx?: ExecutionContext,
  ): Promise<Space> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.kernel,
      principal.workspaceId,
    );
    const current = allSpaces.find((item) => item.id === spaceId);
    if (!current) {
      throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
    }

    assertScope(principal.scope, "write", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId }, allSpaces);

    if (input.parentId !== undefined && input.parentId !== current.parentId) {
      if (input.parentId !== null) {
        assertScope(
          principal.scope,
          "write",
          { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: input.parentId },
          allSpaces,
        );
      } else {
        assertScope(principal.scope, "write", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: null }, allSpaces);
      }
    }
    if (input.guidanceDocId !== undefined) {
      await this.assertValidSpaceGuidanceDoc(principal, spaceId, input.guidanceDocId);
    }

    const updated = await this.kernel.workspaceAuth.updateSpace(principal.workspaceId, spaceId, input);
    this.publishSpaceChange(principal, updated.id, "updated", ctx);
    return updated;
  }

  async archiveSpace(
    principal: Principal,
    spaceId: SpaceId,
    ctx?: ExecutionContext,
  ): Promise<Space> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.kernel,
      principal.workspaceId,
    );
    const current = allSpaces.find((item) => item.id === spaceId);
    if (!current) {
      throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
    }
    assertScope(principal.scope, "soft_delete", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId }, allSpaces);

    const archived = await this.kernel.workspaceAuth.archiveSpace(principal.workspaceId, spaceId);
    this.publishSpaceChange(principal, archived.id, "archived", ctx);
    return archived;
  }
}
