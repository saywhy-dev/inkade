import {
  asEntityCommentId,
  CORE_ENTITY_TYPES,
  InkadeError,
  isCustomEntityType,
  isInkadeError,
  OBJECT_BLOB_SOURCES,
  type AttachmentId,
  type AttachmentRecord,
  type ContentTrustTier,
  type EntityAttachmentRecord,
  type OpenEntityType,
  type Space,
  type SpaceId,
  type WorkspaceId,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { Principal } from "../types.ts";
import { authorizeTargetEntity } from "./entity-target-auth.ts";
import {
  hasScopeAccess,
  isUnrestrictedAdmin,
  resolvePrincipalActorKey,
} from "./scope-guard.ts";


/** Kernel slice + comment lookup needed to read the real target behind an attachment binding. */
export type AttachmentBindingAuthDeps = Pick<
  InkadeDbKernel,
  "object" | "proseTree" | "work" | "blob" | "getCachedWorkspaceSpaces"
>;

/** Checks whether a principal can read the target referenced by an attachment binding row. */
export async function canReadEntityAttachmentBinding(
  deps: AttachmentBindingAuthDeps,
  principal: Principal,
  binding: EntityAttachmentRecord,
  allSpaces: readonly Space[],
  options?: { readonly allowDeletedBinding?: boolean | undefined },
): Promise<boolean> {
  if (binding.deletedAt !== null && options?.allowDeletedBinding !== true) return false;
  try {
    let targetType = binding.entityType;
    let targetId = binding.entityId;
    let commentSpaceId: SpaceId | null = null;
    let commentTrustTier: ContentTrustTier | null = null;
    // D5: `source = "inline_ref"` comment refs bind to the PARENT object with
    // `source_ref_id = cmt_*`. Resolve the real comment before trusting the parent's scope.
    let inlineCommentId: string | null = null;
    if (binding.entityType === CORE_ENTITY_TYPES.byKey.EntityComment) {
      inlineCommentId = binding.entityId;
    } else {
      const objectBinding = (await deps.blob.listObjectBlobsByBlobIds(
        principal.workspaceId,
        [binding.attachmentId],
      )).find((row) => row.id === binding.id);
      if (
        objectBinding?.source === OBJECT_BLOB_SOURCES.byKey.InlineRef &&
        objectBinding.sourceRefId.startsWith("cmt_")
      ) {
        inlineCommentId = objectBinding.sourceRefId;
      }
    }
    if (inlineCommentId !== null) {
      const comment = await deps.object.getCommentById(
        principal.workspaceId,
        asEntityCommentId(inlineCommentId),
      );
      if (!comment || comment.deletedAt !== null) return false;
      targetType = comment.targetType;
      targetId = comment.targetId;
      commentSpaceId = comment.spaceId;
      commentTrustTier = comment.trustTier;
    }
    const { loaded } = await authorizeTargetEntity(
      deps,
      principal,
      { entityType: targetType, entityId: targetId },
      "read",
      { unsupportedContext: "attachments", allSpaces },
    );
    if (
      commentSpaceId !== null &&
      !hasScopeAccess(
        principal.scope,
        "read",
        {
          entityType: CORE_ENTITY_TYPES.byKey.EntityComment,
          spaceId: commentSpaceId,
          tags: loaded.tags,
          ...(commentTrustTier ? { trustTier: commentTrustTier } : {}),
        },
        allSpaces,
      )
    ) {
      return false;
    }
    return hasScopeAccess(
      principal.scope,
      "read",
      { entityType: CORE_ENTITY_TYPES.byKey.AttachmentMeta, spaceId: loaded.spaceId, tags: loaded.tags },
      allSpaces,
    );
  } catch {
    // intentional-fallback: treat inaccessible or deleted bound target as unreadable
    return false;
  }
}

export async function canReadCoverBlobHost(
  deps: AttachmentBindingAuthDeps,
  principal: Principal,
  attachmentId: AttachmentId,
  allSpaces: readonly Space[],
): Promise<boolean> {
  const hosts = await deps.blob.listCoverRefsForBlob(principal.workspaceId, attachmentId);
  for (const host of hosts) {
    if (isCustomEntityType(host.entityType)) {
      const object = await deps.object.getObjectById(principal.workspaceId, host.entityId, {
        scope: { includeTrashed: true },
      });
      if (!object || object.typeId !== host.entityType || object.trashedAt !== null) continue;
      const tags = await deps.object.listTagsForEntity(
        principal.workspaceId,
        object.typeId,
        object.id,
      );
      if (
        hasScopeAccess(
          principal.scope,
          "read",
          {
            entityType: object.typeId,
            spaceId: object.spaceId,
            tags,
            trustTier: object.trustTier,
          },
          allSpaces,
        ) &&
        hasScopeAccess(
          principal.scope,
          "read",
          { entityType: CORE_ENTITY_TYPES.byKey.AttachmentMeta, spaceId: object.spaceId, tags },
          allSpaces,
        )
      ) {
        return true;
      }
      continue;
    }
    try {
      const { loaded } = await authorizeTargetEntity(
        deps,
        principal,
        host,
        "read",
        { unsupportedContext: "attachments", allSpaces },
      );
      if (
        hasScopeAccess(
          principal.scope,
          "read",
          { entityType: CORE_ENTITY_TYPES.byKey.AttachmentMeta, spaceId: loaded.spaceId, tags: loaded.tags },
          allSpaces,
        )
      ) {
        return true;
      }
    } catch (err) {
      if (!isInkadeError(err)) throw err;
    }
  }
  return false;
}

/** Fail-closed guard preventing callers without read access from binding an existing/orphan attachment. */
export async function assertCanBindExistingAttachment(
  deps: AttachmentBindingAuthDeps,
  principal: Principal,
  attachment: Pick<AttachmentRecord, "id" | "uploadedByActorKey">,
  allSpaces: readonly Space[],
): Promise<void> {
  if (isUnrestrictedAdmin(principal)) return;
  const priorBindings = await deps.blob.listBindingsForAttachment(
    principal.workspaceId,
    attachment.id,
    { includeDeleted: true },
  );
  const activeBindings = priorBindings.filter((b) => b.deletedAt === null);
  if (activeBindings.length) {
    for (const binding of activeBindings) {
      if (!(await canReadEntityAttachmentBinding(deps, principal, binding, allSpaces))) {
        throw new InkadeError("NOT_FOUND", `Attachment "${attachment.id}" not found`);
      }
    }
    return;
  }
  if (await canReadCoverBlobHost(deps, principal, attachment.id, allSpaces)) {
    return;
  }
  if (priorBindings.length > 0) {
    for (const binding of priorBindings) {
      if (await canReadEntityAttachmentBinding(deps, principal, binding, allSpaces, { allowDeletedBinding: true })) {
        return;
      }
    }
    throw new InkadeError("NOT_FOUND", `Attachment "${attachment.id}" not found`);
  }
  if (attachment.uploadedByActorKey && attachment.uploadedByActorKey === resolvePrincipalActorKey(principal)) {
    return;
  }
  throw new InkadeError("NOT_FOUND", `Attachment "${attachment.id}" not found`);
}

/** Removes derived attachment FTS entries once no active binding connects attachment to document. */
export async function purgeDocumentAttachmentFts(
  deps: Pick<InkadeDbKernel, "blob" | "searchRag">,
  workspaceId: WorkspaceId,
  attachmentId: AttachmentId,
  entityType: OpenEntityType,
  entityId: string,
): Promise<void> {
  if (entityType !== CORE_ENTITY_TYPES.byKey.Document) return;
  const remaining = await deps.blob.listBindingsForAttachment(
    workspaceId,
    attachmentId,
  );
  const stillBoundToDoc = remaining.some(
    (b) => b.entityType === CORE_ENTITY_TYPES.byKey.Document && b.entityId === entityId && b.deletedAt === null,
  );
  if (!stillBoundToDoc) {
    await deps.searchRag.deleteFtsByEntityKeyPrefix(`att:${attachmentId}:${entityId}`);
  }
}
