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
} from "@inkade/core";
import type { DocumentRepo, ListSpacesOptions, SpaceRepo } from "@inkade/db";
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

export class SpaceService {
  constructor(
    private readonly spaceRepo: SpaceRepo,
    private readonly documentRepo: DocumentRepo,
    private readonly sseHub: SseHub,
  ) {}

  private async assertValidSpaceGuidanceDoc(
    principal: Principal,
    scopeId: string,
    guidanceDocId: DocumentId | null | undefined,
  ): Promise<void> {
    if (!guidanceDocId) return;
    const { doc } = await loadAuthorizedActiveDocument(
      { documentRepo: this.documentRepo, spaceRepo: this.spaceRepo },
      principal,
      guidanceDocId,
      "read",
    );
    const contentHash = computeGuidanceContentHash(doc.title, doc.contentMarkdown);
    const rejection = validateGuidanceAttestation({
      layerKind: "space",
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
      this.spaceRepo,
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
          { entityType: "space", spaceId: space.id },
          allSpaces,
        ).allowed,
    );
  }

  async getSpace(principal: Principal, spaceId: SpaceId): Promise<Space> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.spaceRepo,
      principal.workspaceId,
    );
    const space = allSpaces.find((item) => item.id === spaceId);
    if (!space) {
      throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
    }
    assertScope(principal.scope, "read", { entityType: "space", spaceId: space.id }, allSpaces);
    return space;
  }

  async getSpaceSummary(
    principal: Principal,
    spaceId: SpaceId,
  ): Promise<SpaceSummaryResponse> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.spaceRepo,
      principal.workspaceId,
    );
    const space = allSpaces.find((item) => item.id === spaceId);
    if (!space) {
      throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
    }
    assertScope(principal.scope, "read", { entityType: "space", spaceId: space.id }, allSpaces);

    const filter = buildScopeFilter(principal, allSpaces);
    if (filter.isEmpty) {
      return {
        spaceId,
        documentCount: 0,
        openTaskCount: 0,
        completedTaskCount: 0,
        activeThreadCount: 0,
        waitingThreadCount: 0,
        openCommentCount: 0,
        pinnedDocuments: [],
      };
    }
    return this.spaceRepo.getSpaceSummary(principal.workspaceId, spaceId, filter);
  }

  async createSpace(principal: Principal, input: CreateSpaceInput): Promise<Space> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.spaceRepo,
      principal.workspaceId,
    );

    if (input.parentId) {
      assertScope(
        principal.scope,
        "write",
        { entityType: "space", spaceId: input.parentId },
        allSpaces,
      );
    } else {
      assertScope(principal.scope, "write", { entityType: "space", spaceId: null }, allSpaces);
    }
    await this.assertValidSpaceGuidanceDoc(principal, "new", input.guidanceDocId);

    const created = await this.spaceRepo.createSpace(principal.workspaceId, input);
    publishSpaceEntityChanged(this.sseHub, principal, created.id, {
      entity: "space",
      action: "created",
      entityId: created.id,
    });
    return created;
  }

  async updateSpace(
    principal: Principal,
    spaceId: SpaceId,
    input: UpdateSpaceInput,
  ): Promise<Space> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.spaceRepo,
      principal.workspaceId,
    );
    const current = allSpaces.find((item) => item.id === spaceId);
    if (!current) {
      throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
    }

    assertScope(principal.scope, "write", { entityType: "space", spaceId }, allSpaces);

    if (input.parentId !== undefined && input.parentId !== current.parentId) {
      if (input.parentId !== null) {
        assertScope(
          principal.scope,
          "write",
          { entityType: "space", spaceId: input.parentId },
          allSpaces,
        );
      } else {
        assertScope(principal.scope, "write", { entityType: "space", spaceId: null }, allSpaces);
      }
    }
    if (input.guidanceDocId !== undefined) {
      await this.assertValidSpaceGuidanceDoc(principal, spaceId, input.guidanceDocId);
    }

    const updated = await this.spaceRepo.updateSpace(principal.workspaceId, spaceId, input);
    publishSpaceEntityChanged(this.sseHub, principal, updated.id, {
      entity: "space",
      action: "updated",
      entityId: updated.id,
    });
    return updated;
  }

  async archiveSpace(principal: Principal, spaceId: SpaceId): Promise<Space> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.spaceRepo,
      principal.workspaceId,
    );
    const current = allSpaces.find((item) => item.id === spaceId);
    if (!current) {
      throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
    }
    assertScope(principal.scope, "soft_delete", { entityType: "space", spaceId }, allSpaces);

    const archived = await this.spaceRepo.archiveSpace(principal.workspaceId, spaceId);
    publishSpaceEntityChanged(this.sseHub, principal, archived.id, {
      entity: "space",
      action: "archived",
      entityId: archived.id,
    });
    return archived;
  }
}
