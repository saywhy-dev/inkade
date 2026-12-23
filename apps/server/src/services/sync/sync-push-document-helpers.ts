import {
  assertDocumentContentMarkdownBudget,
  AUDIT_PRINCIPAL_KINDS,
  CORE_ENTITY_TYPES,
  extractReferencedBlobIds,
  InkadeError,
  isClientDeterministicId,
  TOKEN_PERMISSIONS,
  trashGenerationSchema,
  type AttachmentId,
  type DocumentRecord,
  type HumanAgentActorType,
  type IdPrefix,
  type InkadeErrorCode,
  type ScopeTarget,
  type Space,
  type SyncMutationOp,
  type WorkspaceId,
  SYNC_MUTATION_STATUSES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import {
  reconcileInlineBlobRefsInTx,
  type PreparedInlineBlobRefs,
} from "../inline-blob-refs.ts";
import { syncInlineRefsKey } from "./sync-push-inline-refs.ts";
import {
  assertScope,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  hasUnrestrictedEntityReadScope,
  type ScopeAction,
} from "../scope-guard.ts";
import {
  SyncRejectedError,
  type SyncOpHandledResult,
  type SyncPushServiceDeps,
} from "./sync-push-entity-types.ts";
import type { SyncBlobGenerationReceipt } from "./types.ts";

export function assertSyncDeterministicId(prefix: IdPrefix, id: string, label: string): void {
  if (!isClientDeterministicId(prefix, id)) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Invalid deterministic client ID for ${label}: ${id}`,
    );
  }
}

export function resolveSyncActorMeta(principal: Principal): {
  actorType: HumanAgentActorType;
  actorId: string;
} {
  if (principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token) {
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
  kernel: Pick<InkadeDbKernel, "getCachedWorkspaceSpaces">,
  workspaceId: WorkspaceId,
  principal: Principal,
  doc: Pick<DocumentRecord, "spaceId" | "tags" | "trustTier">,
  action: ScopeAction,
): Promise<readonly Space[]> {
  const spaces = await getAllWorkspaceSpaces(kernel, workspaceId);
  assertVisibleThenScope(
    principal,
    action,
    {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      spaceId: doc.spaceId,
      tags: doc.tags,
      trustTier: doc.trustTier,
    },
    spaces,
    "Document not found",
  );
  return spaces;
}

export function assertSyncDocumentNotTrashed(doc: Pick<DocumentRecord, "id" | "trashedAt">): void {
  if (doc.trashedAt === null) return;
  throw new InkadeError(
    "CONFLICT",
    `Document "${doc.id}" is in trash and must be restored before updating`,
  );
}

/**
 * Lock-free result of resolving a staged Sync Push body. Preparation never throws for a missing,
 * corrupt or over-budget body: the structured failure is consumed inside `commit`, after alias
 * resolution and authorization have run in member order under the write lock.
 */
export type PreparedStagedBody =
  | { readonly kind: "none" }
  | { readonly kind: "preflight_replayed" }
  | { readonly kind: "ignored" }
  | {
      readonly kind: "denied";
      readonly errorCode: InkadeErrorCode;
      readonly message: string;
    }
  | {
      readonly kind: "resolved";
      readonly sha256: string;
      readonly markdown: string;
      readonly byteLength: number;
      readonly receipt: SyncBlobGenerationReceipt;
      /** Per-command receipt. Preparing inline references alone does not consume the upload. */
      consumed: boolean;
    }
  | { readonly kind: "missing"; readonly sha256: string }
  | { readonly kind: "hash_mismatch"; readonly sha256: string }
  | { readonly kind: "budget_exceeded"; readonly sha256: string; readonly maxBytes: number }
  | { readonly kind: "body_too_large"; readonly sha256?: string | undefined; readonly message: string };

export const NO_PREPARED_STAGED_BODY: PreparedStagedBody = { kind: "none" };

function unwrapPreparedOrInlineMarkdown(
  preparedBody: PreparedStagedBody,
  blobSha256: string | undefined,
  inlineMarkdown: string | undefined,
  markConsumed: boolean,
): string {
  if (preparedBody.kind === "body_too_large") {
    throw new InkadeError("VALIDATION_ERROR", preparedBody.message);
  }
  if (!blobSha256) {
    const markdown = inlineMarkdown ?? "";
    assertDocumentContentMarkdownBudget(markdown, "Document contentMarkdown");
    return markdown;
  }
  switch (preparedBody.kind) {
    case "resolved":
      assertDocumentContentMarkdownBudget(preparedBody.markdown, "Document contentMarkdown");
      if (markConsumed) {
        preparedBody.consumed = true;
      }
      return preparedBody.markdown;
    case "denied":
      throw new InkadeError(preparedBody.errorCode, preparedBody.message);
    case "preflight_replayed":
    case "ignored":
    case "none":
      throw new SyncRejectedError(
        "BLOB_NOT_FOUND",
        `Sync blob ${blobSha256} has not been prepared`,
      );
    case "missing":
      throw new SyncRejectedError(
        "BLOB_NOT_FOUND",
        `Sync blob ${blobSha256} has not been uploaded`,
      );
    case "hash_mismatch":
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Assembled sync blob hash mismatch for ${blobSha256}`,
      );
    case "budget_exceeded":
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Prepared sync blob ${blobSha256} exceeds the group byte budget of ${preparedBody.maxBytes}`,
      );
  }
}

/**
 * Synchronously consume what the lock-free `prepare` resolved. Never falls back to blob I/O:
 * a preflight replay whose ledger row vanished must fail closed instead of holding the write
 * lock while assembling bytes.
 */
export function consumePreparedOrInlineMarkdown(
  preparedBody: PreparedStagedBody,
  blobSha256: string | undefined,
  inlineMarkdown: string | undefined,
): string {
  return unwrapPreparedOrInlineMarkdown(preparedBody, blobSha256, inlineMarkdown, true);
}

/** Validates a superseded staged body without issuing a post-commit release receipt. */
export function validatePreparedOrInlineMarkdown(
  preparedBody: PreparedStagedBody,
  blobSha256: string | undefined,
  inlineMarkdown: string | undefined,
): string {
  return unwrapPreparedOrInlineMarkdown(preparedBody, blobSha256, inlineMarkdown, false);
}

export async function bindReferencedAttachments(
  deps: SyncPushServiceDeps,
  principal: Principal,
  doc: Pick<DocumentRecord, "id" | "spaceId" | "tags">,
  attachmentIds: readonly AttachmentId[] | undefined,
  contentMarkdown?: string,
  previousContentMarkdown?: string,
  preparedKeyEntityId?: string,
): Promise<void> {
  const wantedIds = new Set<AttachmentId>(attachmentIds ?? []);
  let hasBlobMarker =
    wantedIds.size > 0 ||
    (typeof previousContentMarkdown === "string" && previousContentMarkdown.includes("att_"));
  if (typeof contentMarkdown === "string" && contentMarkdown.includes("att_")) {
    hasBlobMarker = true;
    for (const id of extractReferencedBlobIds(contentMarkdown)) {
      wantedIds.add(id);
    }
  }
  // Fast path: no `att_` anywhere means zero attachment writes and zero extra scope assertions.
  if (!hasBlobMarker) return;

  const prePrepared =
    deps.preparedInlineRefs?.get(syncInlineRefsKey("document", doc.id)) ??
    (preparedKeyEntityId
      ? deps.preparedInlineRefs?.get(syncInlineRefsKey("document", preparedKeyEntityId))
      : undefined);
  if (!prePrepared) {
    throw new InkadeError(
      "INTERNAL_ERROR",
      "Document inline blob references must be prepared outside the write transaction",
    );
  }

  const allowedSet = new Set(prePrepared.authorizedBlobIds);
  const authorizedBlobIds = [...wantedIds].filter((id) => allowedSet.has(id));
  const prepared: PreparedInlineBlobRefs = {
    authorizedBlobIds,
    hasBlobMarker: true,
  };

  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  const requiresBindAuth =
    prepared.authorizedBlobIds.length > 0 ||
    (attachmentIds !== undefined && attachmentIds.length > 0);
  if (requiresBindAuth) {
    assertScope(
      principal.scope,
      "write",
      { entityType: CORE_ENTITY_TYPES.byKey.AttachmentMeta, spaceId: doc.spaceId, tags: doc.tags },
      allSpaces,
    );
    assertScope(
      principal.scope,
      "write",
      { entityType: CORE_ENTITY_TYPES.byKey.ObjectBlob, spaceId: doc.spaceId, tags: doc.tags },
      allSpaces,
    );

    for (const attachmentId of prepared.authorizedBlobIds) {
      const bindings = await deps.kernel.blob.listObjectBlobsByBlob(
        principal.workspaceId,
        attachmentId,
      );
      const conflict = bindings.find(
        (b) =>
          b.deletedAt === null &&
          !(b.objectType === CORE_ENTITY_TYPES.byKey.Document && `${b.objectId}` === `${doc.id}`),
      );
      if (conflict) {
        throw new InkadeError(
          "CONFLICT",
          `Attachment "${attachmentId}" is already bound to another entity`,
        );
      }
    }
  }
  // Commit phase runs inside the Sync Push write transaction.
  await reconcileInlineBlobRefsInTx(deps.kernel, {
    workspaceId: principal.workspaceId,
    objectType: CORE_ENTITY_TYPES.byKey.Document,
    objectId: doc.id,
    prepared,
    spaceId: doc.spaceId,
  });
}

export async function handleDocumentTrash(
  deps: SyncPushServiceDeps,
  principal: Principal,
  op: Extract<SyncMutationOp, { op: "object.lifecycle"; entityType: "document" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const doc = await deps.kernel.proseTree.getDocumentById(workspaceId, op.entityId);
  if (!doc) {
    throw new InkadeError("NOT_FOUND", `Document not found: ${op.entityId}`);
  }
  await assertDocumentScopeAccess(deps.kernel, workspaceId, principal, doc, "soft_delete");
  if (op.expectedVersion !== undefined && doc.version !== op.expectedVersion) {
    throw new InkadeError(
      "VERSION_CONFLICT",
      `Document ${doc.id} version mismatch: expected ${op.expectedVersion}, got ${doc.version}`,
    );
  }

  if (doc.trashedAt !== null) {
    return {
      status: SYNC_MUTATION_STATUSES.byKey.Applied,
      canonicalEntityId: doc.id,
      canonicalDocumentId: doc.id,
      newVersion: doc.version,
      entity: doc,
      mutated: false,
    };
  }
  const trashed = await deps.kernel.proseTree.trashDocument(workspaceId, doc.id);
  return {
    status: SYNC_MUTATION_STATUSES.byKey.Applied,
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
  op: Extract<SyncMutationOp, { op: "object.lifecycle"; entityType: "document" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const doc = await deps.kernel.proseTree.getDocumentById(workspaceId, op.entityId);
  if (!doc) {
    throw new InkadeError("NOT_FOUND", `Document not found: ${op.entityId}`);
  }
  await assertDocumentScopeAccess(deps.kernel, workspaceId, principal, doc, "write");
  if (op.expectedVersion !== undefined && doc.version !== op.expectedVersion) {
    throw new InkadeError(
      "VERSION_CONFLICT",
      `Document ${doc.id} version mismatch: expected ${op.expectedVersion}, got ${doc.version}`,
    );
  }

  if (doc.trashedAt === null) {
    return {
      status: SYNC_MUTATION_STATUSES.byKey.Applied,
      canonicalEntityId: doc.id,
      canonicalDocumentId: doc.id,
      newVersion: doc.version,
      entity: doc,
      mutated: false,
    };
  }
  const restored = await deps.kernel.proseTree.restoreDocument(workspaceId, doc.id);
  return {
    status: SYNC_MUTATION_STATUSES.byKey.Applied,
    canonicalEntityId: restored.id,
    canonicalDocumentId: restored.id,
    newVersion: restored.version,
    entity: restored,
    mutated: true,
  };
}

export async function handleDocumentHardDelete(
  deps: SyncPushServiceDeps,
  principal: Principal,
  op: Extract<SyncMutationOp, { op: "object.lifecycle"; entityType: "document" }>,
  execCtx?: ExecutionContext,
): Promise<SyncOpHandledResult> {
  const parsedGeneration = trashGenerationSchema.safeParse(
    op.transitionParams?.expectedTrashGeneration,
  );
  if (!parsedGeneration.success) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "document hard_delete requires a valid UUID transitionParams.expectedTrashGeneration",
    );
  }
  const workspaceId = principal.workspaceId;
  const doc = await deps.kernel.proseTree.getDocumentById(workspaceId, op.entityId);
  if (!doc) {
    if (!hasUnrestrictedEntityReadScope(principal)) {
      throw new InkadeError("NOT_FOUND", "Document not found");
    }
    if (principal.scope.denyHardDelete !== false) {
      throw new InkadeError(
        "HARD_DELETE_BLOCKED",
        "hard_delete is blocked by token policy (denyHardDelete)",
      );
    }
    if (principal.scope.permission !== TOKEN_PERMISSIONS.byKey.Admin) {
      throw new InkadeError("FORBIDDEN", "Hard delete requires admin permission");
    }
    return {
      status: SYNC_MUTATION_STATUSES.byKey.Applied,
      canonicalEntityId: op.entityId,
      canonicalDocumentId: op.entityId,
      mutated: false,
    };
  }
  await assertDocumentScopeAccess(deps.kernel, workspaceId, principal, doc, "hard_delete");
  if (op.expectedVersion !== undefined && doc.version !== op.expectedVersion) {
    throw new InkadeError(
      "VERSION_CONFLICT",
      `Document ${doc.id} version mismatch: expected ${op.expectedVersion}, got ${doc.version}`,
    );
  }
  await deps.documentService.hardDeleteDocument(
    principal,
    doc.id,
    parsedGeneration.data,
    execCtx,
  );
  return {
    status: SYNC_MUTATION_STATUSES.byKey.Applied,
    canonicalEntityId: doc.id,
    canonicalDocumentId: doc.id,
    mutated: true,
  };
}
