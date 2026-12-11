import {
  InkadeError,
  isClientDeterministicId,
  isInkadeError,
  sha256Hex,
  stripControlPlaneProperties,
  validatePropertiesAgainstSchema,
  type AttachmentId,
  type DocumentRecord,
  type IdPrefix,
  type ScopeTarget,
  type Space,
  type SpaceId,
  type SyncMutationOp,
  type WorkspaceId,
} from "@inkade/core";
import type { EntityPropertyRepo, SpaceRepo } from "@inkade/db";
import type { Principal } from "../../types.ts";
import { assertCanBindExistingAttachment } from "../attachment-service.ts";
import {
  assertScope,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  type ScopeAction,
} from "../scope-guard.ts";
import {
  SyncRejectedError,
  type SyncOpHandledResult,
  type SyncPushServiceDeps,
} from "./sync-push-entity-types.ts";
import type { SyncBlobReader } from "./types.ts";

export function assertSyncDeterministicId(prefix: IdPrefix, id: string, label: string): void {
  if (!isClientDeterministicId(prefix, id)) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Invalid deterministic client ID for ${label}: ${id}`,
    );
  }
}

export function resolveSyncActorMeta(principal: Principal): {
  actorType: "human" | "agent";
  actorId: string;
} {
  if (principal.kind === "token") {
    return { actorType: "agent", actorId: principal.tokenId };
  }
  return { actorType: "human", actorId: principal.userId };
}

/** Collapses unseen spaces, tags, or entity types to `NOT_FOUND` while keeping `FORBIDDEN` for visible read-only targets. */
export function assertVisibleThenScope(
  principal: Principal,
  action: ScopeAction,
  target: ScopeTarget,
  allSpaces: readonly Pick<Space, "id" | "parentId">[],
  notFoundMessage = "Resource not found",
): void {
  if (!hasScopeAccess(principal.scope, "read", target, allSpaces)) {
    throw new InkadeError("NOT_FOUND", notFoundMessage);
  }
  assertScope(principal.scope, action, target, allSpaces);
}

export async function assertDocumentScopeAccess(
  spaceRepo: SpaceRepo,
  workspaceId: WorkspaceId,
  principal: Principal,
  doc: Pick<DocumentRecord, "spaceId" | "tags">,
  action: ScopeAction,
): Promise<void> {
  const spaces = await getAllWorkspaceSpaces(spaceRepo, workspaceId);
  assertVisibleThenScope(
    principal,
    action,
    {
      entityType: "document",
      spaceId: doc.spaceId,
      tags: doc.tags,
    },
    spaces,
    "Document not found",
  );
}

export function assertSyncDocumentNotTrashed(doc: Pick<DocumentRecord, "id" | "trashedAt">): void {
  if (doc.trashedAt === null) return;
  throw new InkadeError(
    "CONFLICT",
    `Document "${doc.id}" is in trash and must be restored before updating`,
  );
}

export async function resolveBlobOrInlineMarkdown(
  blobReader: SyncBlobReader | undefined,
  workspaceId: WorkspaceId,
  blobSha256: string | undefined,
  inlineMarkdown: string | undefined,
): Promise<string> {
  if (!blobSha256) {
    return inlineMarkdown ?? "";
  }
  const assembled = blobReader
    ? await blobReader.readAssembledUtf8(workspaceId, blobSha256)
    : null;
  if (assembled === null) {
    throw new SyncRejectedError(
      "BLOB_NOT_FOUND",
      `Sync blob ${blobSha256} has not been uploaded`,
    );
  }
  if (sha256Hex(assembled).toLowerCase() !== blobSha256.toLowerCase()) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Assembled sync blob hash mismatch for ${blobSha256}`,
    );
  }
  return assembled;
}

export async function bindReferencedAttachments(
  deps: SyncPushServiceDeps,
  principal: Principal,
  doc: Pick<DocumentRecord, "id" | "spaceId" | "tags">,
  attachmentIds: readonly AttachmentId[] | undefined,
): Promise<void> {
  if (!attachmentIds || attachmentIds.length === 0) {
    return;
  }
  const allSpaces = await getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId);
  assertScope(
    principal.scope,
    "write",
    { entityType: "attachment_meta", spaceId: doc.spaceId, tags: doc.tags },
    allSpaces,
  );
  assertScope(
    principal.scope,
    "write",
    { entityType: "entity_attachment", spaceId: doc.spaceId, tags: doc.tags },
    allSpaces,
  );

  const uniqueIds = new Set(attachmentIds);
  for (const attachmentId of uniqueIds) {
    const existing = await deps.attachmentRepo.getAttachmentById(principal.workspaceId, attachmentId);
    if (!existing) continue;
    try {
      await assertCanBindExistingAttachment(deps, principal, existing, allSpaces);
    } catch (err) {
      if (isInkadeError(err) && err.code === "NOT_FOUND") {
        // Keep unreadable / cross-space / foreign orphan attachments indistinguishable from missing IDs.
        continue;
      }
      throw err;
    }
    const bindings = await deps.entityAttachmentRepo.listBindingsForAttachment(
      principal.workspaceId,
      attachmentId,
    );
    const conflict = bindings.find(
      (b) =>
        b.deletedAt === null &&
        !(b.entityType === "document" && b.entityId === doc.id),
    );
    if (conflict) {
      throw new InkadeError(
        "CONFLICT",
        `Attachment "${attachmentId}" is already bound to another entity`,
      );
    }
    const alreadyBound = bindings.some(
      (b) => b.entityType === "document" && b.entityId === doc.id && b.deletedAt === null,
    );
    if (!alreadyBound) {
      await deps.entityAttachmentRepo.bindEntityAttachment(principal.workspaceId, {
        spaceId: doc.spaceId,
        entityType: "document",
        entityId: doc.id,
        attachmentId,
        role: "inline",
      });
    }
  }
}

export async function validateDocumentProperties(
  entityPropertyRepo: EntityPropertyRepo,
  workspaceId: WorkspaceId,
  spaceId: SpaceId,
  rawProperties: Readonly<Record<string, unknown>> | null | undefined,
): Promise<Record<string, unknown>> {
  const sanitized = stripControlPlaneProperties(rawProperties) ?? {};
  const schema = await entityPropertyRepo.getPropertySchema(workspaceId, {
    entityType: "document",
    scopeType: "space",
    scopeId: spaceId,
  });
  if (!schema || schema.fields.length === 0) {
    return sanitized;
  }
  const validation = validatePropertiesAgainstSchema(sanitized, schema.fields);
  if (!validation.valid) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      validation.errors.map((e) => e.message).join("; ") || "Invalid document properties",
    );
  }
  return validation.normalizedProperties;
}

export async function handleDocumentTrash(
  deps: SyncPushServiceDeps,
  principal: Principal,
  op: Extract<SyncMutationOp, { kind: "document.trash" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const doc = await deps.documentRepo.getDocumentById(workspaceId, op.entityId);
  if (!doc) {
    throw new InkadeError("NOT_FOUND", `Document not found: ${op.entityId}`);
  }
  await assertDocumentScopeAccess(deps.spaceRepo, workspaceId, principal, doc, "soft_delete");

  if (doc.trashedAt !== null) {
    return {
      status: "applied",
      canonicalEntityId: doc.id,
      canonicalDocumentId: doc.id,
      newVersion: doc.version,
      entity: doc,
      mutated: false,
    };
  }
  const trashed = await deps.documentRepo.trashDocument(workspaceId, doc.id);
  return {
    status: "applied",
    canonicalEntityId: trashed.id,
    canonicalDocumentId: trashed.id,
    newVersion: trashed.version,
    entity: trashed,
    mutated: true,
  };
}

export async function handleDocumentRestore(
  deps: SyncPushServiceDeps,
  principal: Principal,
  op: Extract<SyncMutationOp, { kind: "document.restore" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const doc = await deps.documentRepo.getDocumentById(workspaceId, op.entityId);
  if (!doc) {
    throw new InkadeError("NOT_FOUND", `Document not found: ${op.entityId}`);
  }
  await assertDocumentScopeAccess(deps.spaceRepo, workspaceId, principal, doc, "write");

  if (doc.trashedAt === null) {
    return {
      status: "applied",
      canonicalEntityId: doc.id,
      canonicalDocumentId: doc.id,
      newVersion: doc.version,
      entity: doc,
      mutated: false,
    };
  }
  const restored = await deps.documentRepo.restoreDocument(workspaceId, doc.id);
  return {
    status: "applied",
    canonicalEntityId: restored.id,
    canonicalDocumentId: restored.id,
    newVersion: restored.version,
    entity: restored,
    mutated: true,
  };
}
