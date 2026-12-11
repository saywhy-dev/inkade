import { tagMatchesHierarchyFilter } from "@inkade/core";
import type { Principal } from "../../types.ts";
import { buildScopeFilter, getAllWorkspaceSpaces } from "../scope-guard.ts";
import {
  SyncRejectedError,
  assertDocumentScopeAccess,
  type SyncOpHandledResult,
} from "./sync-push-document.ts";
import type { SyncEntityHandlerDeps, SyncEntityOp } from "./sync-push-entity-types.ts";

function assertSyncWritePermission(principal: Principal): void {
  const perm = principal.scope.permission;
  if (perm !== "write" && perm !== "admin") {
    throw new SyncRejectedError("FORBIDDEN", `Permission "${perm}" does not allow this sync operation`);
  }
}

function assertSyncTagInAllowlist(principal: Principal, tagKey: string): void {
  const allowlist = principal.scope.tagAllowlist;
  if (allowlist === undefined) return;
  if (!allowlist.some((pattern) => tagMatchesHierarchyFilter(tagKey, pattern))) {
    throw new SyncRejectedError("FORBIDDEN", `Token tagAllowlist does not allow tag "${tagKey}"`);
  }
}

export async function handleTagUpsertMeta(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "tag.upsert_meta" }>,
): Promise<SyncOpHandledResult> {
  assertSyncWritePermission(principal);
  assertSyncTagInAllowlist(principal, op.entityId);

  const targetTag = op.input.renameTo ?? op.input.mergeInto ?? op.entityId;
  if (targetTag !== op.entityId) {
    assertSyncTagInAllowlist(principal, targetTag);
    const spaces = await getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId);
    const filter = buildScopeFilter(principal, spaces);
    if (filter.isEmpty) {
      throw new SyncRejectedError("FORBIDDEN", "Token scope cannot mutate workspace documents");
    }
    const restricted =
      filter.spaceIds !== undefined ||
      filter.allowedKinds !== undefined ||
      filter.tagAllowlist !== undefined;
    if (restricted) {
      const outOfScope = await deps.tagRepo.countOutOfScopeTaggedDocuments(
        principal.workspaceId,
        op.entityId,
        filter,
      );
      if (outOfScope > 0) {
        throw new SyncRejectedError(
          "FORBIDDEN",
          "Token scope cannot rename a tag used outside accessible documents",
        );
      }
    }
    const {
      displayName: _ignoredRenameDisplay,
      renameTo: _ignoredRename,
      mergeInto: _ignoredMerge,
      ...rest
    } = op.input;
    const res = await deps.tagRepo.renameOrMergeTag(principal.workspaceId, op.entityId, targetTag, {
      ...(op.input.displayName !== undefined ? { displayName: op.input.displayName } : {}),
      ...rest,
    });
    return {
      status: "applied",
      canonicalEntityId: res.tag.tagKey,
      entity: res.tag,
      mutated: true,
    };
  }

  const meta = await deps.tagRepo.upsertTagMeta(principal.workspaceId, op.entityId, {
    ...(op.input.displayName !== undefined ? { displayName: op.input.displayName } : {}),
    ...(op.input.color !== undefined ? { color: op.input.color } : {}),
    ...(op.input.icon !== undefined ? { icon: op.input.icon } : {}),
    ...(op.input.description !== undefined ? { description: op.input.description } : {}),
  });
  return {
    status: "applied",
    canonicalEntityId: meta.tagKey,
    entity: meta,
    mutated: true,
  };
}

export async function handleAttachmentBindDocument(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "attachment.bind_document" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const targetDoc = await deps.documentRepo.getDocumentById(workspaceId, op.documentId);
  if (!targetDoc || targetDoc.trashedAt !== null) {
    throw new SyncRejectedError("NOT_FOUND", `Document not found: ${op.documentId}`);
  }
  await assertDocumentScopeAccess(deps.spaceRepo, workspaceId, principal, targetDoc, "write");

  const existing = await deps.attachmentRepo.getAttachmentById(workspaceId, op.entityId);
  if (!existing) {
    throw new SyncRejectedError("NOT_FOUND", `Attachment not found: ${op.entityId}`);
  }
  if (existing.documentId === op.documentId) {
    return {
      status: "applied",
      canonicalEntityId: existing.id,
      canonicalDocumentId: op.documentId,
      entity: existing,
      mutated: false,
    };
  }
  if (existing.documentId !== null) {
    const prevDoc = await deps.documentRepo.getDocumentById(workspaceId, existing.documentId);
    if (!prevDoc || prevDoc.trashedAt !== null) {
      throw new SyncRejectedError("NOT_FOUND", `Attachment not found: ${op.entityId}`);
    }
    await assertDocumentScopeAccess(deps.spaceRepo, workspaceId, principal, prevDoc, "read");
    throw new SyncRejectedError(
      "CONFLICT",
      `Attachment "${op.entityId}" is already bound to another document`,
    );
  }

  const bound = await deps.attachmentRepo.bindDocumentId(workspaceId, op.entityId, op.documentId);
  if (!bound) {
    throw new SyncRejectedError("NOT_FOUND", `Attachment not found: ${op.entityId}`);
  }
  return {
    status: "applied",
    canonicalEntityId: bound.id,
    canonicalDocumentId: op.documentId,
    entity: bound,
    mutated: true,
  };
}
