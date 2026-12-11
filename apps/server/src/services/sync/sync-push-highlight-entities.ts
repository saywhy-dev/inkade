import {
  ID_PREFIXES,
  InkadeError,
  createNormalizedTextIndex,
  type DocumentRecord,
} from "@inkade/core";
import {
  type SyncOpHandledResult,
  assertDocumentScopeAccess,
  assertSyncDeterministicId,
  isHighlightMatchedInText,
  resolveSyncActorMeta,
} from "./sync-push-document.ts";
import type { SyncEntityHandlerDeps, SyncEntityOp } from "./sync-push-entity-types.ts";
import type { Principal } from "../../types.ts";

type WorkspaceId = Principal["workspaceId"];
type DocumentIdParam = Parameters<SyncEntityHandlerDeps["documentRepo"]["getDocumentById"]>[1];
type HighlightRecord = NonNullable<
  Awaited<ReturnType<SyncEntityHandlerDeps["revisionLinkRepo"]["getDocumentHighlightById"]>>
>;

/** Reads the parent document (404 when absent) and enforces write scope on it. */
async function requireScopedDocument(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  documentId: DocumentIdParam,
): Promise<DocumentRecord> {
  const doc = await deps.documentRepo.getDocumentById(principal.workspaceId, documentId);
  if (!doc) {
    throw new InkadeError("NOT_FOUND", `Document not found: ${documentId}`);
  }
  await assertDocumentScopeAccess(deps.spaceRepo, principal.workspaceId, principal, doc, "write");
  return doc;
}

/** Soft-delete paths tolerate a missing document only for write-capable principals. */
async function requireScopedDocumentForDelete(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  documentId: DocumentIdParam,
  forbiddenMessage: string,
): Promise<DocumentRecord | null> {
  const doc = await deps.documentRepo.getDocumentById(principal.workspaceId, documentId);
  if (doc) {
    await assertDocumentScopeAccess(
      deps.spaceRepo,
      principal.workspaceId,
      principal,
      doc,
      "write",
    );
    return doc;
  }
  if (principal.scope.permission === "read") {
    throw new InkadeError("FORBIDDEN", forbiddenMessage);
  }
  return null;
}

/** Re-anchors a highlight as `orphaned` when it no longer matches the newest document text. */
function resolveIsOrphaned(
  doc: DocumentRecord,
  op: Extract<SyncEntityOp, { kind: "highlight.create" }>,
): boolean {
  if (op.input.anchorKind === "document") return false;
  if (doc.version <= op.baseDocVersion) return false;
  const index = createNormalizedTextIndex(doc.contentText);
  return !isHighlightMatchedInText(index, {
    quote: op.input.quote ?? "",
    prefixContext: op.input.prefixContext ?? "",
    suffixContext: op.input.suffixContext ?? "",
  });
}

export async function handleHighlightCreate(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "highlight.create" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  assertSyncDeterministicId(ID_PREFIXES.highlight, op.entityId, "highlight.create");
  const doc = await requireScopedDocument(deps, principal, op.documentId);

  const existing = await deps.revisionLinkRepo.getDocumentHighlightById(workspaceId, op.entityId);
  if (existing) {
    if (existing.documentId !== doc.id) {
      throw new InkadeError(
        "CONFLICT",
        `Highlight "${op.entityId}" already belongs to another document`,
      );
    }
    return {
      status: "applied",
      canonicalEntityId: existing.id,
      canonicalDocumentId: doc.id,
      entity: existing,
      mutated: false,
    };
  }

  const isOrphaned = resolveIsOrphaned(doc, op);
  let created = await deps.revisionLinkRepo.createDocumentHighlight(
    workspaceId,
    doc.id,
    op.input,
    { id: op.entityId },
  );
  if (isOrphaned) {
    created = await deps.revisionLinkRepo.updateDocumentHighlight(workspaceId, created.id, {
      anchorStatus: "orphaned",
    });
  }
  return {
    status: "applied",
    canonicalEntityId: created.id,
    canonicalDocumentId: doc.id,
    entity: created,
    mutated: true,
  };
}

/** Applies the colour/note part of a highlight patch, when either field is present. */
async function applyHighlightFieldPatch(
  deps: SyncEntityHandlerDeps,
  workspaceId: WorkspaceId,
  highlightId: HighlightRecord["id"],
  patch: Extract<SyncEntityOp, { kind: "highlight.patch" }>["patch"],
  fallback: HighlightRecord,
): Promise<HighlightRecord> {
  if (patch.color === undefined && patch.noteMarkdown === undefined) return fallback;
  return deps.revisionLinkRepo.updateDocumentHighlight(workspaceId, highlightId, {
    ...(patch.color !== undefined ? { color: patch.color } : {}),
    ...(patch.noteMarkdown !== undefined ? { noteMarkdown: patch.noteMarkdown } : {}),
  });
}

export async function handleHighlightPatch(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "highlight.patch" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const doc = await requireScopedDocument(deps, principal, op.documentId);

  const existing = await deps.revisionLinkRepo.getDocumentHighlightById(workspaceId, op.entityId);
  if (!existing) {
    throw new InkadeError("NOT_FOUND", `Highlight not found: ${op.entityId}`);
  }
  if (existing.documentId !== doc.id) {
    throw new InkadeError(
      "FORBIDDEN",
      `Highlight ${op.entityId} does not belong to document ${doc.id}`,
    );
  }

  let updated = await applyHighlightFieldPatch(deps, workspaceId, existing.id, op.patch, existing);
  if (op.patch.status !== undefined) {
    const { actorType } = resolveSyncActorMeta(principal);
    updated = await deps.revisionLinkRepo.updateHighlightStatus(workspaceId, existing.id, {
      status: op.patch.status,
      resolvedAt: op.patch.status === "resolved" ? new Date().toISOString() : null,
      resolvedByType: op.patch.status === "resolved" ? actorType : null,
    });
  }
  return {
    status: "applied",
    canonicalEntityId: updated.id,
    canonicalDocumentId: doc.id,
    entity: updated,
    mutated: true,
  };
}

export async function handleHighlightDelete(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "highlight.delete" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const doc = await requireScopedDocumentForDelete(
    deps,
    principal,
    op.documentId,
    "Read-only principal cannot delete highlights",
  );
  const existing = await deps.revisionLinkRepo.getDocumentHighlightById(workspaceId, op.entityId);
  if (!existing) {
    return {
      status: "applied",
      canonicalEntityId: op.entityId,
      canonicalDocumentId: op.documentId,
      mutated: false,
    };
  }
  if (!doc || existing.documentId !== doc.id) {
    throw new InkadeError(
      "FORBIDDEN",
      `Highlight ${op.entityId} does not belong to target document`,
    );
  }
  await deps.revisionLinkRepo.deleteDocumentHighlight(workspaceId, existing.id);
  return {
    status: "applied",
    canonicalEntityId: existing.id,
    canonicalDocumentId: existing.documentId,
    mutated: true,
  };
}

export async function handleHighlightCommentCreate(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "highlight_comment.create" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  assertSyncDeterministicId(
    ID_PREFIXES.highlightComment,
    op.entityId,
    "highlight_comment.create",
  );
  const doc = await requireScopedDocument(deps, principal, op.documentId);

  const highlight = await deps.revisionLinkRepo.getDocumentHighlightById(
    workspaceId,
    op.highlightId,
  );
  if (!highlight) {
    throw new InkadeError("NOT_FOUND", `Highlight not found: ${op.highlightId}`);
  }
  if (highlight.documentId !== doc.id) {
    throw new InkadeError(
      "FORBIDDEN",
      `Highlight ${op.highlightId} does not belong to document ${doc.id}`,
    );
  }

  const existingComments = await deps.revisionLinkRepo.listHighlightComments(
    workspaceId,
    highlight.id,
  );
  const dup = existingComments.find((comment) => comment.id === op.entityId);
  if (dup) {
    return {
      status: "applied",
      canonicalEntityId: dup.id,
      canonicalDocumentId: doc.id,
      entity: dup,
      mutated: false,
    };
  }

  const { actorType, actorId } = resolveSyncActorMeta(principal);
  const created = await deps.revisionLinkRepo.createHighlightComment(workspaceId, {
    id: op.entityId,
    highlightId: highlight.id,
    documentId: doc.id,
    authorType: actorType,
    authorId: actorId,
    authorName: principal.kind === "token" ? principal.tokenName : actorId,
    bodyMarkdown: op.bodyMarkdown,
  });
  return {
    status: "applied",
    canonicalEntityId: created.id,
    canonicalDocumentId: doc.id,
    entity: created,
    mutated: true,
  };
}

export async function handleHighlightCommentDelete(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "highlight_comment.delete" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const doc = await requireScopedDocumentForDelete(
    deps,
    principal,
    op.documentId,
    "Read-only principal cannot delete highlight comments",
  );

  const highlight = await deps.revisionLinkRepo.getDocumentHighlightById(
    workspaceId,
    op.highlightId,
  );
  if (highlight && (!doc || highlight.documentId !== doc.id)) {
    throw new InkadeError(
      "FORBIDDEN",
      `Highlight ${op.highlightId} does not belong to target document`,
    );
  }

  const comments = await deps.revisionLinkRepo.listHighlightComments(workspaceId, op.highlightId);
  const target = comments.find((comment) => comment.id === op.entityId);
  if (!target) {
    return {
      status: "applied",
      canonicalEntityId: op.entityId,
      canonicalDocumentId: op.documentId,
      mutated: false,
    };
  }
  if (!doc || !highlight || target.highlightId !== highlight.id || target.documentId !== doc.id) {
    throw new InkadeError(
      "FORBIDDEN",
      `Highlight comment ${op.entityId} does not belong to target document`,
    );
  }
  await deps.revisionLinkRepo.deleteHighlightComment(workspaceId, target.id);
  return {
    status: "applied",
    canonicalEntityId: target.id,
    canonicalDocumentId: doc.id,
    mutated: true,
  };
}
