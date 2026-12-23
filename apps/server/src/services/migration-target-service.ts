import {
  DOCUMENT_VISIBILITIES,
  InkadeError,
  isSystemSpaceId,
  MIGRATION_TARGET_STATES,
  type DocumentId,
  type MigrationTargetPreflight,
  type PurgePristineSeedsRequest,
  type PurgePristineSeedsResult,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { Principal } from "../types.ts";
import {
  assertNonEmptyWritePrincipal,
  assertScope,
  getAllWorkspaceSpaces,
} from "./scope-guard.ts";

/**
 * Server-authoritative preflight for `blank_remote`. Seed identity rows are written only by
 * `seedDefaultWorkspace`; classification and deletion never inspect document titles, and every
 * purge re-verifies the full fingerprint set inside one transaction before any write.
 */
export class MigrationTargetService {
  constructor(private readonly kernel: InkadeDbKernel) {}

  async preflight(principal: Principal): Promise<MigrationTargetPreflight> {
    assertNonEmptyWritePrincipal(principal, "preflight a migration target");
    const workspaceId = principal.workspaceId;
    const document = this.kernel.proseTree;
    const identities = await document.listDocumentSeedIdentities(workspaceId);
    const pristineSeedDocuments: MigrationTargetPreflight["pristineSeedDocuments"][number][] = [];
    const pristineIds = new Set<DocumentId>();

    for (const identity of identities) {
      const stillPristine = await document.matchesDocumentSeedFingerprint(
        workspaceId,
        identity.documentId,
      );
      if (!stillPristine) continue;
      const doc = await document.getDocumentById(workspaceId, identity.documentId);
      if (
        !doc ||
        doc.trashedAt !== null ||
        doc.visibility !== DOCUMENT_VISIBILITIES.byKey.User ||
        isSystemSpaceId(doc.spaceId)
      ) {
        continue;
      }
      pristineIds.add(identity.documentId);
      pristineSeedDocuments.push({
        documentId: identity.documentId,
        seedKey: identity.seedKey,
        seedVersion: identity.seedVersion,
        title: doc.title,
      });
    }

    const userVisibleDocumentCount = await document.countDocumentSummaries(workspaceId, {
      includeTrashed: true,
    });
    const userDocumentCount = Math.max(0, userVisibleDocumentCount - pristineIds.size);
    const tasks = await this.kernel.work.listTasks(workspaceId, {
      limit: 1,
      includeCompleted: true,
      includeTrashed: true,
    });
    const userTaskCount = tasks.total;
    const projects = await this.kernel.work.listProjects(workspaceId, { includeArchived: true });
    const userProjectCount = projects.length;
    let userCustomObjectCount = 0;
    let cursor: string | undefined;
    for (;;) {
      const page = await this.kernel.object.listObjects(workspaceId, {
        includeTrashed: true,
        includeSystem: false,
        limit: 500,
        ...(cursor !== undefined ? { cursor } : {}),
      });
      userCustomObjectCount += page.objects.length;
      if (page.nextCursor === null) break;
      cursor = page.nextCursor;
    }

    const state =
      userDocumentCount > 0 ||
      userTaskCount > 0 ||
      userProjectCount > 0 ||
      userCustomObjectCount > 0
        ? "has_user_content"
        : pristineSeedDocuments.length > 0
          ? "pristine_seeded_only"
          : "truly_empty";

    return {
      workspaceId,
      state,
      pristineSeedDocuments,
      userDocumentCount,
      userTaskCount,
      userProjectCount,
    };
  }

  async purgePristineSeeds(
    principal: Principal,
    input: PurgePristineSeedsRequest,
  ): Promise<PurgePristineSeedsResult> {
    assertNonEmptyWritePrincipal(principal, "purge pristine seed documents");
    const workspaceId = principal.workspaceId;
    const allSpaces = await getAllWorkspaceSpaces(this.kernel, workspaceId);
    const requested = [...new Set(input.documentIds)].sort();

    return this.kernel.withTx(async () => {
      const preflight = await this.preflight(principal);
      const authorized = preflight.pristineSeedDocuments
        .map((seed) => seed.documentId)
        .sort();
      if (
        preflight.state !== MIGRATION_TARGET_STATES.byKey.PristineSeededOnly ||
        preflight.userDocumentCount > 0 ||
        authorized.length !== requested.length ||
        authorized.some((id, index) => id !== requested[index])
      ) {
        throw new InkadeError(
          "CONFLICT",
          "Target workspace changed since preflight; refusing to purge seed documents",
        );
      }

      const documents = this.kernel.proseTree;
      for (const documentId of requested) {
        const doc = await documents.getDocumentById(workspaceId, documentId);
        if (!doc) {
          throw new InkadeError("CONFLICT", `Seed document "${documentId}" no longer exists`);
        }
        assertScope(
          principal.scope,
          "write",
          {
            entityType: CORE_ENTITY_TYPES.byKey.Document,
            entitySubtype: doc.kind,
            spaceId: doc.spaceId,
            tags: doc.tags,
            trustTier: doc.trustTier,
          },
          allSpaces,
        );
        if (!(await documents.matchesDocumentSeedFingerprint(workspaceId, documentId))) {
          throw new InkadeError(
            "CONFLICT",
            `Seed document "${documentId}" was edited; refusing to delete user content`,
          );
        }
      }

      for (const documentId of requested) {
        await documents.hardDeleteDocument(workspaceId, documentId);
      }
      return { purgedDocumentIds: requested };
    });
  }
}
