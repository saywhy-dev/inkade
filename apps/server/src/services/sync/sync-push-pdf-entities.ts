import {
  buildPdfCitationUri,
  DOCUMENT_KINDS,
  ID_PREFIXES,
  InkadeError,
  markdownToPlainText,
  type DocumentAsset,
  type DocumentId,
  type DocumentRecord,
  type OutlineNode,
  type OutlineNodeId,
  type PdfAnnotation,
  CORE_ENTITY_TYPES,
  SYNC_MUTATION_STATUSES,
} from "@inkade/core";
import {
  assertNonEmptyWritePrincipal,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  isUnrestrictedAdmin,
  type ScopeAction,
} from "../scope-guard.ts";
import {
  assertDocumentScopeAccess,
  assertSyncDeterministicId,
  assertVisibleThenScope,
  resolveSyncActorMeta,
} from "./sync-push-document-helpers.ts";
import type {
  SyncEntityHandlerDeps,
  SyncOpHandledResult,
  SyncPdfEntityOp,
} from "./sync-push-entity-types.ts";
import type { Principal } from "../../types.ts";

type PdfUpsertOp = Extract<SyncPdfEntityOp, { op: "object.upsert" }>;
type PdfDeleteOp = Extract<SyncPdfEntityOp, { op: "object.lifecycle" }>;

/** Renders the outline note markdown that mirrors one PDF annotation. */
function buildCompanionPdfNoteMarkdown(docId: DocumentId, annotation: PdfAnnotation): string {
  const citation = buildPdfCitationUri(docId, annotation.page, annotation.rects);
  return `> ${annotation.quote.trim() || "(PDF annotation)"} ([p.${annotation.page}](${citation}))`;
}

/** Creates, resurrects, then re-writes the companion outline note for an annotation. */
async function syncCompanionPdfOutlineNode(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  docId: DocumentId,
  noteNodeId: OutlineNodeId,
  contentMarkdown: string,
  now: string,
): Promise<void> {
  const { actorType, actorId } = resolveSyncActorMeta(principal);
  const existingNode = await deps.kernel.proseTree.getOutlineNodeById(docId, noteNodeId);

  if (!existingNode) {
    await deps.kernel.proseTree.createOutlineNode(
      principal.workspaceId,
      { documentId: docId, parentNodeId: null, contentMarkdown },
      { id: noteNodeId, actorType, actorId, recordRevision: true, timestamp: now },
    );
    return;
  }

  if (existingNode.deletedAt !== null) {
    const resurrected: OutlineNode = { ...existingNode, parentNodeId: null, deletedAt: null };
    const safeNoteMarkdown = existingNode.noteMarkdown ?? "";
    await deps.kernel.proseTree.upsertOutlineNodeFromSnapshot(docId, resurrected, {
      contentText: markdownToPlainText(existingNode.contentMarkdown),
      noteMarkdown: safeNoteMarkdown,
      noteText: safeNoteMarkdown ? markdownToPlainText(safeNoteMarkdown) : "",
      updatedAt: now,
    });
  }

  await deps.kernel.proseTree.updateOutlineNode(
    principal.workspaceId,
    docId,
    noteNodeId,
    { contentMarkdown },
    { actorType, actorId, recordRevision: true, timestamp: now },
  );
}

/** Merges the incoming partial annotation over the existing one, rejecting missing fields. */
function resolveNextAnnotation(
  op: PdfUpsertOp,
  existing: PdfAnnotation | undefined,
  doc: { readonly id: DocumentId },
  now: string,
): PdfAnnotation {
  const inputRecord = op.payload as Partial<PdfAnnotation>;
  const annotationId = op.payload.annotationId;
  const page = inputRecord.page ?? existing?.page;
  const rects = inputRecord.rects ?? existing?.rects;
  const quote = inputRecord.quote ?? existing?.quote;
  if (page === undefined || !rects || rects.length === 0 || !quote) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Missing required fields (page, rects, quote) for new PDF annotation ${annotationId}`,
    );
  }
  const resolvedNoteNodeId = op.payload.noteNodeId ?? existing?.noteNodeId ?? null;
  return {
    id: annotationId,
    page,
    rects: [...rects],
    quote,
    color: inputRecord.color ?? existing?.color ?? "amber",
    ...(resolvedNoteNodeId !== null ? { noteNodeId: resolvedNoteNodeId } : {}),
    ...(existing?.noteDocumentId !== undefined
      ? { noteDocumentId: existing.noteDocumentId }
      : { noteDocumentId: doc.id }),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
}

async function resolveAuthorizedPdfAssetForDoc(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  documentId: DocumentId,
  assetId: string,
  assetAction: ScopeAction,
): Promise<{ readonly doc: DocumentRecord; readonly asset: DocumentAsset }> {
  const workspaceId = principal.workspaceId;
  const doc = await deps.kernel.proseTree.getDocumentById(workspaceId, documentId);
  if (!doc) {
    throw new InkadeError("NOT_FOUND", `Document not found: ${documentId}`);
  }
  await assertDocumentScopeAccess(deps.kernel, workspaceId, principal, doc, "write");
  const spaces = await getAllWorkspaceSpaces(deps.kernel, workspaceId);
  assertVisibleThenScope(
    principal,
    assetAction,
    { entityType: CORE_ENTITY_TYPES.byKey.DocumentAsset, spaceId: doc.spaceId, tags: doc.tags },
    spaces,
    `Document asset not found: ${assetId}`,
  );
  const asset = await deps.kernel.blob.getDocumentAssetById(workspaceId, assetId);
  if (!asset) {
    throw new InkadeError("NOT_FOUND", `Document asset not found: ${assetId}`);
  }
  if (asset.companionDocumentId === doc.id) {
    return { doc, asset };
  }
  if (!isUnrestrictedAdmin(principal)) {
    if (!asset.companionDocumentId) {
      throw new InkadeError("NOT_FOUND", `Document asset not found: ${assetId}`);
    }
    const ownerDoc = await deps.kernel.proseTree.getDocumentById(workspaceId, asset.companionDocumentId);
    if (
      !ownerDoc ||
      ownerDoc.trashedAt !== null ||
      !hasScopeAccess(principal.scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: ownerDoc.spaceId, tags: ownerDoc.tags }, spaces) ||
      !hasScopeAccess(principal.scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.DocumentAsset, spaceId: ownerDoc.spaceId, tags: ownerDoc.tags }, spaces)
    ) {
      throw new InkadeError("NOT_FOUND", `Document asset not found: ${assetId}`);
    }
  }
  throw new InkadeError("FORBIDDEN", `Document asset ${assetId} does not belong to document ${doc.id}`);
}

export async function handlePdfAnnotationUpsert(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: PdfUpsertOp,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, "upsert PDF annotation");
  assertSyncDeterministicId(ID_PREFIXES.documentAsset, op.entityId, "document_asset.upsert");
  const annotationId = op.payload.annotationId;
  assertSyncDeterministicId(
    ID_PREFIXES.pdfAnnotation,
    annotationId,
    "document_asset.upsert.annotationId",
  );
  if (op.payload.noteNodeId !== undefined && op.payload.noteNodeId !== null) {
    assertSyncDeterministicId(
      ID_PREFIXES.outlineNode,
      op.payload.noteNodeId,
      "document_asset.upsert.noteNodeId",
    );
  }

  const { doc, asset } = await resolveAuthorizedPdfAssetForDoc(
    deps,
    principal,
    op.payload.documentId,
    op.entityId,
    "write",
  );

  const now = new Date().toISOString();
  const existing = asset.annotations.find((ann) => ann.id === annotationId);
  const nextAnnotation = resolveNextAnnotation(op, existing, doc, now);
  const nextAnnotations = existing
    ? asset.annotations.map((ann) => (ann.id === annotationId ? nextAnnotation : ann))
    : [...asset.annotations, nextAnnotation];
  await deps.kernel.blob.updateDocumentAsset(workspaceId, asset.id, {
    annotations: nextAnnotations,
  });

  if (nextAnnotation.noteNodeId && doc.kind === DOCUMENT_KINDS.byKey.Outline) {
    await deps.kernel.proseTree.ensureOutlineBaselineRevision(doc);
    await syncCompanionPdfOutlineNode(
      deps,
      principal,
      doc.id,
      nextAnnotation.noteNodeId,
      buildCompanionPdfNoteMarkdown(doc.id, nextAnnotation),
      now,
    );
  }

  return {
    status: SYNC_MUTATION_STATUSES.byKey.Applied,
    canonicalEntityId: asset.id,
    canonicalDocumentId: doc.id,
    entity: nextAnnotation,
    mutated: true,
  };
}

/** Soft-deletes the companion outline note that mirrored a removed annotation. */
async function deleteCompanionPdfOutlineNode(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  docId: DocumentId,
  noteNodeId: OutlineNodeId,
): Promise<void> {
  const companionNode = await deps.kernel.proseTree.getOutlineNodeById(docId, noteNodeId);
  if (!companionNode || companionNode.deletedAt !== null) return;
  const { actorType, actorId } = resolveSyncActorMeta(principal);
  await deps.kernel.proseTree.softDeleteOutlineNode(principal.workspaceId, docId, companionNode.id, {
    actorType,
    actorId,
    recordRevision: true,
  });
}

export async function handlePdfAnnotationDelete(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: PdfDeleteOp,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, "delete PDF annotation");
  const documentId = op.transitionParams?.documentId;
  const annotationId = op.transitionParams?.annotationId;
  if (!documentId || !annotationId) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "document_asset delete requires transitionParams.documentId and annotationId",
    );
  }
  const { doc, asset } = await resolveAuthorizedPdfAssetForDoc(
    deps,
    principal,
    documentId,
    op.entityId,
    "soft_delete",
  );
  const target = asset.annotations.find((ann) => ann.id === annotationId);
  if (!target) {
    throw new InkadeError("NOT_FOUND", `PDF annotation not found: ${annotationId}`);
  }

  await deps.kernel.blob.updateDocumentAsset(workspaceId, asset.id, {
    annotations: asset.annotations.filter((ann) => ann.id !== annotationId),
  });
  if (target.noteNodeId && doc.kind === DOCUMENT_KINDS.byKey.Outline) {
    await deleteCompanionPdfOutlineNode(deps, principal, doc.id, target.noteNodeId);
  }
  return {
    status: SYNC_MUTATION_STATUSES.byKey.Applied,
    canonicalEntityId: asset.id,
    canonicalDocumentId: doc.id,
    mutated: true,
  };
}
