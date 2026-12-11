import {
  ID_PREFIXES,
  InkadeError,
  buildPdfCitationUri,
  markdownToPlainText,
  type DocumentAsset,
  type DocumentId,
  type DocumentRecord,
  type OutlineNode,
  type OutlineNodeId,
  type PdfAnnotation,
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
  SyncEntityOp,
  SyncOpHandledResult,
} from "./sync-push-entity-types.ts";
import type { Principal } from "../../types.ts";

type PdfUpsertOp = Extract<SyncEntityOp, { kind: "pdf_annotation.upsert" }>;
type PdfDeleteOp = Extract<SyncEntityOp, { kind: "pdf_annotation.delete" }>;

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
  const existingNode = await deps.outlineRepo.getOutlineNodeById(docId, noteNodeId);

  if (!existingNode) {
    await deps.outlineRepo.createOutlineNode(
      principal.workspaceId,
      { documentId: docId, parentNodeId: null, contentMarkdown },
      { id: noteNodeId, actorType, actorId, recordRevision: true, timestamp: now },
    );
    return;
  }

  if (existingNode.deletedAt !== null) {
    const resurrected: OutlineNode = { ...existingNode, parentNodeId: null, deletedAt: null };
    const safeNoteMarkdown = existingNode.noteMarkdown ?? "";
    await deps.outlineRepo.upsertOutlineNodeFromSnapshot(docId, resurrected, {
      contentText: markdownToPlainText(existingNode.contentMarkdown),
      noteMarkdown: safeNoteMarkdown,
      noteText: safeNoteMarkdown ? markdownToPlainText(safeNoteMarkdown) : "",
      updatedAt: now,
    });
  }

  await deps.outlineRepo.updateOutlineNode(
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
  const inputRecord = op.input as Partial<PdfAnnotation>;
  const page = inputRecord.page ?? existing?.page;
  const rects = inputRecord.rects ?? existing?.rects;
  const quote = inputRecord.quote ?? existing?.quote;
  if (page === undefined || !rects || rects.length === 0 || !quote) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Missing required fields (page, rects, quote) for new PDF annotation ${op.entityId}`,
    );
  }
  const resolvedNoteNodeId = op.noteNodeId ?? existing?.noteNodeId ?? null;
  return {
    id: op.entityId,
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
  const doc = await deps.documentRepo.getDocumentById(workspaceId, documentId);
  if (!doc) {
    throw new InkadeError("NOT_FOUND", `Document not found: ${documentId}`);
  }
  await assertDocumentScopeAccess(deps.spaceRepo, workspaceId, principal, doc, "write");
  const spaces = await getAllWorkspaceSpaces(deps.spaceRepo, workspaceId);
  assertVisibleThenScope(
    principal,
    assetAction,
    { entityType: "document_asset", spaceId: doc.spaceId, tags: doc.tags },
    spaces,
    `Document asset not found: ${assetId}`,
  );
  const asset = await deps.attachmentRepo.getDocumentAssetById(workspaceId, assetId);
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
    const ownerDoc = await deps.documentRepo.getDocumentById(workspaceId, asset.companionDocumentId);
    if (
      !ownerDoc ||
      ownerDoc.trashedAt !== null ||
      !hasScopeAccess(principal.scope, "read", { entityType: "document", spaceId: ownerDoc.spaceId, tags: ownerDoc.tags }, spaces) ||
      !hasScopeAccess(principal.scope, "read", { entityType: "document_asset", spaceId: ownerDoc.spaceId, tags: ownerDoc.tags }, spaces)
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
  assertSyncDeterministicId(ID_PREFIXES.pdfAnnotation, op.entityId, "pdf_annotation.upsert");
  if (op.noteNodeId !== undefined) {
    assertSyncDeterministicId(
      ID_PREFIXES.outlineNode,
      op.noteNodeId,
      "pdf_annotation.upsert.noteNodeId",
    );
  }

  const { doc, asset } = await resolveAuthorizedPdfAssetForDoc(
    deps,
    principal,
    op.documentId,
    op.assetId,
    "write",
  );

  const now = new Date().toISOString();
  const existing = asset.annotations.find((ann) => ann.id === op.entityId);
  const nextAnnotation = resolveNextAnnotation(op, existing, doc, now);
  const nextAnnotations = existing
    ? asset.annotations.map((ann) => (ann.id === op.entityId ? nextAnnotation : ann))
    : [...asset.annotations, nextAnnotation];
  await deps.attachmentRepo.updateDocumentAsset(workspaceId, asset.id, {
    annotations: nextAnnotations,
  });

  if (nextAnnotation.noteNodeId && doc.kind === "outline") {
    await deps.revisionRepo.ensureOutlineBaselineRevision(doc);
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
    status: "applied",
    canonicalEntityId: nextAnnotation.id,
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
  const companionNode = await deps.outlineRepo.getOutlineNodeById(docId, noteNodeId);
  if (!companionNode || companionNode.deletedAt !== null) return;
  const { actorType, actorId } = resolveSyncActorMeta(principal);
  await deps.outlineRepo.softDeleteOutlineNode(principal.workspaceId, docId, companionNode.id, {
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
  const { doc, asset } = await resolveAuthorizedPdfAssetForDoc(
    deps,
    principal,
    op.documentId,
    op.assetId,
    "soft_delete",
  );
  const target = asset.annotations.find((ann) => ann.id === op.entityId);
  if (!target) {
    throw new InkadeError("NOT_FOUND", `PDF annotation not found: ${op.entityId}`);
  }

  await deps.attachmentRepo.updateDocumentAsset(workspaceId, asset.id, {
    annotations: asset.annotations.filter((ann) => ann.id !== op.entityId),
  });
  if (target.noteNodeId && doc.kind === "outline") {
    await deleteCompanionPdfOutlineNode(deps, principal, doc.id, target.noteNodeId);
  }
  return {
    status: "applied",
    canonicalEntityId: op.entityId,
    canonicalDocumentId: doc.id,
    mutated: true,
  };
}
