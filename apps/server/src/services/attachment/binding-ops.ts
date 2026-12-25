import {
  bindEntityAttachmentInputSchema,
  CORE_ENTITY_TYPES,
  InkadeError,
  isCustomEntityType,
  isInkadeError,
  unbindEntityAttachmentInputSchema,
  type AttachmentId,
  type AttachmentRecord,
  type BindEntityAttachmentInput,
  type EntityAttachmentRecord,
  type EntityRef,
  type OpenEntityType,
  type UnbindEntityAttachmentInput,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import {
  assertCanBindExistingAttachment,
  canReadCoverBlobHost,
  canReadEntityAttachmentBinding,
  purgeDocumentAttachmentFts,
} from "../attachment-binding-auth.ts";
import { enqueueBindingChangedEvent } from "../attachment-service-helpers.ts";
import { BINDABLE_ATTACHMENT_ENTITY_TYPES } from "../attachment-upload-auth.ts";
import {
  decodeExtractedTextPayload,
  indexBoundObjects,
} from "../blob/derivative-commands.ts";
import { authorizeTargetEntity } from "../entity-target-auth.ts";
import {
  assertAdminPrincipal,
  assertNonEmptyWritePrincipal,
  assertScope,
  getAllWorkspaceSpaces,
  isUnrestrictedAdmin,
  type ScopeAction,
} from "../scope-guard.ts";
import {
  EXTRACTED_TEXT_MAX_CHARS,
  normalizeAttachmentRecord,
  type AttachmentOpsContext,
  type AuthorizedEntityTarget,
} from "./types.ts";

export async function authorizeAttachmentEntity(
  kernel: AttachmentOpsContext["kernel"],
  principal: Principal,
  entityType: OpenEntityType,
  entityId: string,
  action: ScopeAction,
): Promise<AuthorizedEntityTarget> {
  if (!BINDABLE_ATTACHMENT_ENTITY_TYPES.has(entityType) && !isCustomEntityType(entityType)) {
    throw new InkadeError("VALIDATION_ERROR", `Attachments cannot bind to entityType "${entityType}"`);
  }
  const { loaded, allSpaces } = await authorizeTargetEntity(
    kernel,
    principal,
    { entityType, entityId },
    action,
    { unsupportedContext: "attachments" },
  );
  return { spaceId: loaded.spaceId, tags: loaded.tags, allSpaces };
}

export async function setAttachmentExtractedTextOp(
  ops: AttachmentOpsContext,
  principal: Principal,
  attachmentId: AttachmentId,
  rawText: string,
): Promise<AttachmentRecord> {
  const cleanText = rawText.trim().slice(0, EXTRACTED_TEXT_MAX_CHARS);
  await ops.getAttachment(principal, attachmentId);
  const bindings = await ops.kernel.blob.listBindingsForAttachment(
    principal.workspaceId,
    attachmentId,
  );
  if (bindings.length > 0) {
    let authorizedAny = false;
    for (const binding of bindings) {
      try {
        await ops.authorizeEntity(principal, binding.entityType, binding.entityId, "append");
        authorizedAny = true;
        break;
      } catch (err) {
        if (!isInkadeError(err)) throw err;
      }
    }
    if (!authorizedAny) {
      throw new InkadeError(
        "FORBIDDEN",
        `Caller lacks write permission for attachment "${attachmentId}"`,
      );
    }
  } else {
    assertNonEmptyWritePrincipal(principal, "update attachments");
  }
  const updated = await ops.kernel.tx.runInTx(() =>
    ops.kernel.blob.updateAttachmentExtraction(
      principal.workspaceId,
      attachmentId,
      cleanText.length > 0 ? cleanText : null,
      cleanText.length > 0 ? "ready" : "none",
    ),
  );
  if (!updated) {
    throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`);
  }
  if (cleanText.length > 0) {
    await indexBoundObjects(ops.kernel, {
      workspaceId: principal.workspaceId,
      blobId: updated.id,
      indexText: cleanText,
    });
  } else {
    await ops.kernel.searchRag.deleteFtsByEntityKeyPrefix(`att:${updated.id}:`);
  }
  return normalizeAttachmentRecord(updated);
}

export async function getAttachmentOp(
  ops: AttachmentOpsContext,
  principal: Principal,
  attachmentId: AttachmentId,
): Promise<AttachmentRecord> {
  const attachment = await ops.kernel.blob.getAttachmentById(
    principal.workspaceId,
    attachmentId,
  );
  if (!attachment) {
    throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`);
  }
  if (isUnrestrictedAdmin(principal)) {
    return normalizeAttachmentRecord(attachment);
  }
  const [allSpaces, bindings] = await Promise.all([
    getAllWorkspaceSpaces(ops.kernel, principal.workspaceId),
    ops.kernel.blob.listBindingsForAttachment(principal.workspaceId, attachmentId),
  ]);
  for (const binding of bindings) {
    if (await canReadEntityAttachmentBinding(ops.kernel, principal, binding, allSpaces)) {
      return normalizeAttachmentRecord(attachment);
    }
  }
  if (await canReadCoverBlobHost(ops.kernel, principal, attachmentId, allSpaces)) {
    return normalizeAttachmentRecord(attachment);
  }
  throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`);
}

export async function bindAttachmentToEntityOp(
  ops: AttachmentOpsContext,
  principal: Principal,
  attachmentId: AttachmentId,
  rawInput: BindEntityAttachmentInput,
  ctx?: ExecutionContext,
): Promise<EntityAttachmentRecord> {
  assertNonEmptyWritePrincipal(principal, "bind attachment");
  const parsed = bindEntityAttachmentInputSchema.parse(rawInput);

  const { spaceId, tags, allSpaces } = await ops.authorizeEntity(
    principal,
    parsed.entityType,
    parsed.entityId,
    "write",
  );
  assertScope(
    principal.scope,
    "write",
    { entityType: CORE_ENTITY_TYPES.byKey.AttachmentMeta, spaceId, tags },
    allSpaces,
  );

  const existing = await ops.kernel.blob.getAttachmentById(
    principal.workspaceId,
    attachmentId,
    { includeDeleted: true },
  );
  if (!existing) {
    throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`, {
      attachmentStatus: "missing",
    });
  }
  if (existing.deletedAt !== null) {
    throw new InkadeError(
      "CONFLICT",
      `Attachment "${attachmentId}" was reclaimed as an orphan and can no longer be bound`,
      { attachmentStatus: "reclaimed", attachmentId },
    );
  }

  // Prevent non-admin callers from stealing orphan, previously hidden, or unseen attachments.
  await assertCanBindExistingAttachment(ops.kernel, principal, existing, allSpaces);

  const target: EntityRef = {
    entityType: parsed.entityType,
    entityId: parsed.entityId,
  };
  const binding = await ops.kernel.tx.runInTx(() =>
    ops.kernel.blob.bindEntityAttachment(principal.workspaceId, {
      spaceId,
      attachmentId,
      entityType: target.entityType,
      entityId: target.entityId,
      role: parsed.role,
    }),
  );

  const decodedExtracted = decodeExtractedTextPayload(existing.extractedText)?.trim();
  if (decodedExtracted) {
    await indexBoundObjects(ops.kernel, {
      workspaceId: principal.workspaceId,
      blobId: existing.id,
      indexText: decodedExtracted,
    });
  }

  enqueueBindingChangedEvent(ops.sseHub, principal, spaceId, target, ctx);
  return binding;
}

export async function unbindAttachmentFromEntityOp(
  ops: AttachmentOpsContext,
  principal: Principal,
  attachmentId: AttachmentId,
  rawInput: UnbindEntityAttachmentInput,
  ctx?: ExecutionContext,
): Promise<{ readonly unbound: true }> {
  assertNonEmptyWritePrincipal(principal, "unbind attachment");
  const parsed = unbindEntityAttachmentInputSchema.parse(rawInput);
  const { spaceId, tags, allSpaces } = await ops.authorizeEntity(
    principal,
    parsed.entityType,
    parsed.entityId,
    "write",
  );
  assertScope(
    principal.scope,
    "write",
    { entityType: CORE_ENTITY_TYPES.byKey.AttachmentMeta, spaceId, tags },
    allSpaces,
  );
  await ops.kernel.tx.runInTx(async () => {
    await ops.kernel.blob.unbindEntityAttachment(
      principal.workspaceId,
      attachmentId,
      { entityType: parsed.entityType, entityId: parsed.entityId },
      parsed.role,
    );
    await purgeDocumentAttachmentFts(
      ops.kernel,
      principal.workspaceId,
      attachmentId,
      parsed.entityType,
      parsed.entityId,
    );
  });
  enqueueBindingChangedEvent(
    ops.sseHub,
    principal,
    spaceId,
    { entityType: parsed.entityType, entityId: parsed.entityId },
    ctx,
  );
  return { unbound: true };
}

export async function listEntityAttachmentsOp(
  ops: AttachmentOpsContext,
  principal: Principal,
  filter?: {
    readonly entityType?: OpenEntityType | undefined;
    readonly entityId?: string | undefined;
    readonly attachmentId?: AttachmentId | undefined;
  },
): Promise<readonly EntityAttachmentRecord[]> {
  if (filter?.entityType && filter?.entityId) {
    const { allSpaces, spaceId, tags } = await ops.authorizeEntity(
      principal,
      filter.entityType,
      filter.entityId,
      "read",
    );
    assertScope(
      principal.scope,
      "read",
      { entityType: CORE_ENTITY_TYPES.byKey.AttachmentMeta, spaceId, tags },
      allSpaces,
    );
    return ops.kernel.blob.listBindingsForEntity(principal.workspaceId, {
      entityType: filter.entityType,
      entityId: filter.entityId,
    });
  }
  if (filter?.attachmentId) {
    await ops.getAttachment(principal, filter.attachmentId);
    const [allSpaces, bindings] = await Promise.all([
      getAllWorkspaceSpaces(ops.kernel, principal.workspaceId),
      ops.kernel.blob.listBindingsForAttachment(principal.workspaceId, filter.attachmentId),
    ]);
    const visible: EntityAttachmentRecord[] = [];
    for (const binding of bindings) {
      if (
        isUnrestrictedAdmin(principal) ||
        (await canReadEntityAttachmentBinding(ops.kernel, principal, binding, allSpaces))
      ) {
        visible.push(binding);
      }
    }
    return visible;
  }
  return [];
}

/**
 * Single authoritative orphan query for preview, byte estimation, and cleanup. It is admin-only:
 * unbound attachments have no space/tag metadata of their own, so a scope-restricted admin must
 * fail closed instead of guessing a visible range.
 */
export async function findAuthorizedOrphanCandidatesOp(
  ops: AttachmentOpsContext,
  principal: Principal,
  nowIso: string,
  attachmentIds?: readonly AttachmentId[],
): Promise<readonly AttachmentRecord[]> {
  const allSpaces = await getAllWorkspaceSpaces(ops.kernel, principal.workspaceId);
  assertAdminPrincipal(principal, allSpaces);
  return ops.kernel.blob.findOrphanCandidates(
    principal.workspaceId,
    nowIso,
    attachmentIds === undefined ? undefined : { attachmentIds },
  );
}

export async function listAttachmentsOp(
  ops: AttachmentOpsContext,
  principal: Principal,
  options?: {
    readonly entityType?: OpenEntityType | undefined;
    readonly entityId?: string | undefined;
    /** Orphan preview: the same classification query the cleanup sweep uses, evaluated at the service clock. */
    readonly orphanOnly?: boolean | undefined;
  },
): Promise<readonly AttachmentRecord[]> {
  const hasEntityFilter = options?.entityType !== undefined || options?.entityId !== undefined;
  if ((options?.entityType !== undefined) !== (options?.entityId !== undefined)) {
    throw new InkadeError("VALIDATION_ERROR", "entityType and entityId must be provided together");
  }
  if (options?.orphanOnly === true && hasEntityFilter) {
    throw new InkadeError("VALIDATION_ERROR", "orphanOnly cannot be combined with entity filters");
  }
  if (options?.entityType && options?.entityId) {
    const { allSpaces, spaceId, tags } = await ops.authorizeEntity(
      principal,
      options.entityType,
      options.entityId,
      "read",
    );
    assertScope(
      principal.scope,
      "read",
      { entityType: CORE_ENTITY_TYPES.byKey.AttachmentMeta, spaceId, tags },
      allSpaces,
    );
    const records = await ops.kernel.blob.listAttachmentsByEntity(principal.workspaceId, {
      entityType: options.entityType,
      entityId: options.entityId,
    });
    return records.map((record) => normalizeAttachmentRecord(record));
  }

  const items = options?.orphanOnly
    ? await findAuthorizedOrphanCandidatesOp(ops, principal, ops.nowIso())
    : await ops.kernel.blob.listAttachments(principal.workspaceId);
  if (isUnrestrictedAdmin(principal)) {
    return items.map((record) => normalizeAttachmentRecord(record));
  }
  const allSpaces = await getAllWorkspaceSpaces(ops.kernel, principal.workspaceId);
  const visible: AttachmentRecord[] = [];
  for (const att of items) {
    const bindings = await ops.kernel.blob.listBindingsForAttachment(principal.workspaceId, att.id);
    let readable = false;
    for (const binding of bindings) {
      if (await canReadEntityAttachmentBinding(ops.kernel, principal, binding, allSpaces)) {
        readable = true;
        break;
      }
    }
    if (!readable) {
      readable = await canReadCoverBlobHost(ops.kernel, principal, att.id, allSpaces);
    }
    if (readable) {
      visible.push(normalizeAttachmentRecord(att));
    }
  }
  return visible;
}
