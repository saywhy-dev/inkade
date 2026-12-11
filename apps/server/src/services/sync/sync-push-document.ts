import {
  evaluateScopeAccess,
  ID_PREFIXES,
  InkadeError,
  type SyncMutationOp,
} from "@inkade/core";
import { deriveDocumentTrustTier } from "../../lib/trust.ts";
import type { Principal } from "../../types.ts";
import { syncRenamedDocumentBacklinks } from "../document/backlinks.ts";
import {
  assertScope,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  isWorkspaceOwnerPrincipal,
} from "../scope-guard.ts";
import type { SyncOpHandledResult, SyncPushServiceDeps } from "./sync-push-entity-types.ts";
import {
  assertDocumentScopeAccess,
  assertSyncDeterministicId,
  assertSyncDocumentNotTrashed,
  assertVisibleThenScope,
  bindReferencedAttachments,
  handleDocumentRestore,
  handleDocumentTrash,
  resolveBlobOrInlineMarkdown,
  resolveSyncActorMeta,
  validateDocumentProperties,
} from "./sync-push-document-helpers.ts";
import { handleDocumentUpdateContent } from "./sync-push-document-merge.ts";

export type SyncDocumentOp = Extract<
  SyncMutationOp,
  {
    readonly kind:
      | "document.create"
      | "document.update_content"
      | "document.patch_meta"
      | "document.trash"
      | "document.restore";
  }
>;

async function handleDocumentCreate(
  deps: SyncPushServiceDeps,
  principal: Principal,
  clientId: string,
  op: Extract<SyncDocumentOp, { kind: "document.create" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  assertSyncDeterministicId(ID_PREFIXES.document, op.entityId, "document.create");

  const spaces = await getAllWorkspaceSpaces(deps.spaceRepo, workspaceId);
  const targetSpace = spaces.find((s) => s.id === op.input.spaceId);
  if (
    !targetSpace ||
    !hasScopeAccess(principal.scope, "read", { entityType: "space", spaceId: op.input.spaceId }, spaces)
  ) {
    throw new InkadeError("NOT_FOUND", `Space not found: ${op.input.spaceId}`);
  }

  const dailyDate = op.dailyDate ?? op.input.dailyDate ?? null;
  assertScope(
    principal.scope,
    "write",
    {
      entityType: "document",
      spaceId: op.input.spaceId,
      tags: op.input.tags ?? [],
    },
    spaces,
  );

  if (dailyDate) {
    const existingDailyId = await deps.documentRepo.findActiveDailyDocumentId(
      workspaceId,
      dailyDate,
    );
    if (existingDailyId && existingDailyId !== op.entityId) {
      const canonicalDoc = await deps.documentRepo.getDocumentById(
        workspaceId,
        existingDailyId,
      );
      if (canonicalDoc) {
        assertVisibleThenScope(
          principal,
          "write",
          {
            entityType: "document",
            spaceId: canonicalDoc.spaceId,
            tags: canonicalDoc.tags,
          },
          spaces,
          `Document not found: ${op.entityId}`,
        );
        await deps.syncRepo.upsertClientAlias(workspaceId, {
          clientId,
          entityType: "document",
          clientEntityId: op.entityId,
          canonicalEntityId: canonicalDoc.id,
        });
        await bindReferencedAttachments(
          deps.attachmentRepo,
          deps.entityAttachmentRepo,
          workspaceId,
          canonicalDoc.spaceId,
          op.referencedAttachmentIds,
          canonicalDoc.id,
        );
        return {
          status: "redirected",
          canonicalEntityId: canonicalDoc.id,
          canonicalDocumentId: canonicalDoc.id,
          entity: canonicalDoc,
          mutated: false,
        };
      }
    }
  }

  const existingSameId = await deps.documentRepo.getDocumentById(workspaceId, op.entityId);
  if (existingSameId) {
    const access = evaluateScopeAccess(
      principal.scope,
      "write",
      {
        entityType: "document",
        spaceId: existingSameId.spaceId,
        tags: existingSameId.tags,
      },
      spaces,
    );
    if (!access.allowed) {
      throw new InkadeError(
        "CONFLICT",
        `Document ID "${op.entityId}" conflicts with an existing document`,
      );
    }
    await bindReferencedAttachments(
      deps.attachmentRepo,
      deps.entityAttachmentRepo,
      workspaceId,
      existingSameId.spaceId,
      op.referencedAttachmentIds,
      existingSameId.id,
    );
    return {
      status: "applied",
      canonicalEntityId: existingSameId.id,
      canonicalDocumentId: existingSameId.id,
      newVersion: existingSameId.version,
      entity: existingSameId,
      mutated: false,
    };
  }

  const contentMarkdown = await resolveBlobOrInlineMarkdown(
    deps.blobReader,
    workspaceId,
    op.contentBlobSha256,
    op.input.contentMarkdown,
  );
  const validatedProps = await validateDocumentProperties(
    deps.entityPropertyRepo,
    workspaceId,
    op.input.spaceId,
    op.input.properties ?? {},
  );
  const { actorType, actorId } = resolveSyncActorMeta(principal);
  const trustTier = deriveDocumentTrustTier(
    {
      entityType: "document",
      kind: op.input.kind,
      sourceUrl: op.input.sourceUrl ?? null,
      sourceMeta: op.input.sourceMeta ?? null,
      properties: validatedProps,
      lastEditedByType: actorType,
    },
    { isWorkspaceOwner: isWorkspaceOwnerPrincipal(principal) },
  );
  const created = await deps.documentRepo.createDocument(
    workspaceId,
    {
      ...op.input,
      dailyDate,
      contentMarkdown,
      properties: validatedProps,
    },
    {
      id: op.entityId,
      actorType,
      actorId,
      visibility: "user",
      trustTier,
      unreadAgentUpdate: principal.kind === "token",
      changeSummary: "offline_create",
    },
  );

  await bindReferencedAttachments(
    deps.attachmentRepo,
    deps.entityAttachmentRepo,
    workspaceId,
    created.spaceId,
    op.referencedAttachmentIds,
    created.id,
  );

  if (created.kind === "outline") {
    await deps.revisionRepo.ensureOutlineBaselineRevision(created);
  }

  return {
    status: "applied",
    canonicalEntityId: created.id,
    canonicalDocumentId: created.id,
    newVersion: created.version,
    entity: created,
    mutated: true,
  };
}

async function handleDocumentPatchMeta(
  deps: SyncPushServiceDeps,
  principal: Principal,
  op: Extract<SyncDocumentOp, { kind: "document.patch_meta" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const doc = await deps.documentRepo.getDocumentById(workspaceId, op.entityId);
  if (!doc) {
    throw new InkadeError("NOT_FOUND", `Document not found: ${op.entityId}`);
  }
  await assertDocumentScopeAccess(deps.spaceRepo, workspaceId, principal, doc, "write");
  const spaces = await getAllWorkspaceSpaces(deps.spaceRepo, workspaceId);
  assertSyncDocumentNotTrashed(doc);

  const patch = op.patch;
  const nextSpaceId = patch.spaceId ?? doc.spaceId;
  if (
    patch.spaceId !== undefined &&
    (!spaces.some((s) => s.id === patch.spaceId) ||
      !hasScopeAccess(principal.scope, "read", { entityType: "space", spaceId: patch.spaceId }, spaces))
  ) {
    throw new InkadeError("NOT_FOUND", `Space not found: ${patch.spaceId}`);
  }

  const tagSet = new Set(doc.tags);
  for (const removed of patch.removeTags ?? []) tagSet.delete(removed);
  for (const added of patch.addTags ?? []) tagSet.add(added);
  const nextTags = [...tagSet];

  assertScope(
    principal.scope,
    "write",
    { entityType: "document", spaceId: nextSpaceId, tags: nextTags },
    spaces,
  );

  let nextProperties: Record<string, unknown> | undefined;
  if (patch.propertiesPatch !== undefined || patch.spaceId !== undefined) {
    const mergedProps: Record<string, unknown> = { ...doc.properties };
    if (patch.propertiesPatch) {
      for (const [key, value] of Object.entries(patch.propertiesPatch)) {
        if (value === null) delete mergedProps[key];
        else mergedProps[key] = value;
      }
    }
    nextProperties = await validateDocumentProperties(
      deps.entityPropertyRepo,
      workspaceId,
      nextSpaceId,
      mergedProps,
    );
  }

  const nextTriage = patch.triagePatch
    ? { ...(doc.triage ?? {}), ...patch.triagePatch }
    : undefined;

  const { actorType, actorId } = resolveSyncActorMeta(principal);
  const updated = await deps.documentRepo.updateDocument(
    workspaceId,
    doc.id,
    {
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
      ...(patch.docStatus !== undefined ? { docStatus: patch.docStatus } : {}),
      ...(patch.spaceId !== undefined ? { spaceId: patch.spaceId } : {}),
      ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
      ...(patch.addTags !== undefined || patch.removeTags !== undefined
        ? { tags: nextTags }
        : {}),
      ...(nextProperties !== undefined ? { properties: nextProperties } : {}),
      ...(nextTriage !== undefined ? { triage: nextTriage } : {}),
      changeSummary: "offline_patch_meta",
    },
    { actorType, actorId },
  );

  if (patch.syncBacklinks && patch.title !== undefined && patch.title !== doc.title) {
    await syncRenamedDocumentBacklinks(
      {
        repos: {
          tx: deps.tx,
          spaceRepo: deps.spaceRepo,
          entityPropertyRepo: deps.entityPropertyRepo,
          documentRepo: deps.documentRepo,
          outlineRepo: deps.outlineRepo,
          revisionRepo: deps.revisionRepo,
          entityLinkRepo: deps.entityLinkRepo,
        },
      },
      principal,
      doc.id,
      doc,
      updated.title,
      spaces,
    );
  }

  return {
    status: "applied",
    canonicalEntityId: updated.id,
    canonicalDocumentId: updated.id,
    newVersion: updated.version,
    entity: updated,
    mutated: true,
  };
}

export async function handleDocumentSyncOp(
  deps: SyncPushServiceDeps,
  principal: Principal,
  clientId: string,
  op: SyncDocumentOp,
): Promise<SyncOpHandledResult> {
  switch (op.kind) {
    case "document.create":
      return handleDocumentCreate(deps, principal, clientId, op);
    case "document.update_content":
      return handleDocumentUpdateContent(deps, principal, op);
    case "document.patch_meta":
      return handleDocumentPatchMeta(deps, principal, op);
    case "document.trash":
      return handleDocumentTrash(deps, principal, op);
    case "document.restore":
      return handleDocumentRestore(deps, principal, op);
  }
}
