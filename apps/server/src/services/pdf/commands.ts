import {
  buildPdfCitationUri,
  InkadeError,
  type DocumentAsset,
  type DocumentId,
  type DocumentRecord,
  type OutlineNode,
  type OutlineNodeId,
  type PdfAnnotation,
  type PdfExtractedPage,
  type SpaceId,
  type UpdatePdfAnnotationInput,
  ASSET_KINDS,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
} from "@inkade/core";
import { defineCommand } from "../../application/command-contract.ts";
import {
  createExecutionContext,
  type ExecutionContext,
} from "../../application/execution-context.ts";
import { documentEntityChanged, workspaceEntityChanged } from "../../realtime/entity-events.ts";
import type { Principal } from "../../types.ts";
import type { DocumentService } from "../document-service.ts";
import type { OutlineService } from "../outline-service.ts";
import { decodePdfPagesPayload, hasRealPdfPages } from "./page-payload.ts";
import type { InkadeDbKernel } from "@inkade/db";

export interface PdfCommandDeps {
  readonly kernel: InkadeDbKernel;
  readonly documentService: DocumentService;
  readonly outlineService: OutlineService;
}

/**
 * PDF writes record per-document audit rows through `DocumentService`/`OutlineService`, so nested
 * writes run with a sink-less context and the commands declare `mutating: false`: the pipeline
 * never appends a duplicate envelope audit on top of them.
 */
function nestedWriteCtx(execCtx: ExecutionContext): ExecutionContext {
  return createExecutionContext({
    transport: execCtx.transport,
    ...(execCtx.batchId !== undefined && execCtx.batchId !== null ? { batchId: execCtx.batchId } : {}),
    ...(execCtx.executionMode !== undefined ? { executionMode: execCtx.executionMode } : {}),
    ...(execCtx.commandTransport !== undefined
      ? { commandTransport: execCtx.commandTransport }
      : {}),
    ...(execCtx.bridgeContext !== undefined ? { bridgeContext: execCtx.bridgeContext } : {}),
    ...(execCtx.postCommit !== undefined ? { postCommit: execCtx.postCommit } : {}),
  });
}

export interface PdfCompanionDocumentInput {
  readonly spaceId: SpaceId;
  readonly title: string;
  readonly tags: readonly string[];
}

/** Creates the companion outline document that hosts a PDF workspace. */
export function createPdfCompanionDocumentCommand(deps: PdfCommandDeps) {
  return defineCommand<PdfCompanionDocumentInput, undefined, DocumentRecord>({
    kind: "pdf.document.create",
    mutating: false,
    mutatesSync: true,
    pokeReason: "system_write",
    commit: ({ principal, input, execCtx }) =>
      deps.documentService.createDocument(
        principal,
        {
          spaceId: input.spaceId,
          kind: DOCUMENT_KINDS.byKey.Outline,
          title: input.title,
          contentMarkdown: "",
          tags: [...new Set(["pdf", ...input.tags])],
          properties: { pdfPageCount: 1 },
        },
        nestedWriteCtx(execCtx),
      ),
  });
}

export interface PdfAssetAttachInput {
  /** Optional: standalone `BlobBacked` assets need no pseudo companion document (D6). */
  readonly companionDocumentId: DocumentId | null | undefined;
  readonly attachmentId: DocumentAsset["attachmentId"];
  readonly filename: string;
}

export interface PdfAssetAttachOutput {
  readonly asset: DocumentAsset;
  readonly document: DocumentRecord | null;
  readonly nodes: readonly OutlineNode[];
}

interface PreparedPdfAssetAttach {
  readonly document: DocumentRecord | null;
  readonly needsNode: boolean;
}

/** Per-page FTS rows stay inside the same short commit as the asset row they describe. */
async function indexPdfPagesToFts(
  kernel: Pick<InkadeDbKernel, "searchRag">,
  asset: DocumentAsset,
  doc: DocumentRecord,
  pages: readonly PdfExtractedPage[],
): Promise<void> {
  for (const page of pages) {
    if (!page.text.trim()) continue;
    await kernel.searchRag.upsertSearchIndexAndFts({
      entityKey: `pdf:${asset.id}:p${page.page}`,
      workspaceId: doc.workspaceId,
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entitySubtype: doc.kind,
      entityId: doc.id,
      scopeRootId: doc.id,
      spaceId: doc.spaceId,
      trustTier: doc.trustTier,
      trashedAt: doc.trashedAt,
      updatedAt: doc.updatedAt,
      title: `${doc.title} (Page ${page.page})`,
      body: page.text,
    });
  }
}

/**
 * Attaches the uploaded PDF: the asset row, the companion document's PDF properties, the first
 * outline node and the per-page FTS rows all commit together.
 *
 * The page payload is re-read from the committed `pdf_pages` derivative **inside this commit's own
 * transaction**, never from a pre-commit snapshot. That closes the timeout→complete TOCTOU: a
 * worker that finished in the millisecond gap between the upload wait and this write still lands
 * real page counts with zero loss, and a still-running worker leaves the documented
 * `pageCount: 0` placeholder that the worker committer backfills later.
 */
export function attachPdfAssetCommand(deps: PdfCommandDeps) {
  return defineCommand<PdfAssetAttachInput, PreparedPdfAssetAttach, PdfAssetAttachOutput>({
    kind: "pdf.asset.attach",
    mutating: false,
    mutatesSync: true,
    pokeReason: "system_write",
    prepare: async ({ kernel, principal, input }) => {
      if (!input.companionDocumentId) return { document: null, needsNode: false };
      const document = await kernel.proseTree.getDocumentById(
        principal.workspaceId,
        input.companionDocumentId,
      );
      if (!document) {
        throw new InkadeError(
          "NOT_FOUND",
          `Document "${input.companionDocumentId}" not found`,
        );
      }
      const nodes = await kernel.proseTree.listOutlineNodes(document.id);
      return { document, needsNode: nodes.length === 0 };
    },
    commit: async ({ kernel, principal, input, prepared, execCtx }) => {
      const writeCtx = nestedWriteCtx(execCtx);
      const { document } = prepared;
      const derivative = await kernel.blob.getBlobDerivative(
        principal.workspaceId,
        input.attachmentId,
        "pdf_pages",
      );
      const decoded = derivative?.errorCode === null || derivative?.errorCode === undefined
        ? decodePdfPagesPayload(derivative?.payloadJson)
        : null;
      const realPages = hasRealPdfPages(decoded) ? decoded : null;
      const pageCount = realPages?.totalPages ?? 0;
      const pages: readonly PdfExtractedPage[] = realPages?.pages ?? [];
      const asset: DocumentAsset = await kernel.blob.createDocumentAsset(
        principal.workspaceId,
        {
          attachmentId: input.attachmentId,
          companionDocumentId: document?.id ?? null,
          assetKind: ASSET_KINDS.byKey.Pdf,
          pageCount,
          annotations: [],
          extractedPages: [...pages],
        },
      );
      if (!document) {
        execCtx.postCommit?.enqueueEntityEvent(
          workspaceEntityChanged(principal, {
            entity: "document_asset",
            action: "created",
            entityId: asset.id,
          }),
        );
        return { asset, document: null, nodes: [] };
      }

      const updatedDoc = await deps.documentService.updateDocument(
        principal,
        document.id,
        {
          properties: {
            ...(document.properties ?? {}),
            pdfAssetId: asset.id,
            pdfAttachmentId: input.attachmentId,
            pdfPageCount: pageCount,
          },
          changeSummary:
            pageCount > 0
              ? `Attached PDF "${input.filename}" (${pageCount} pages)`
              : `Attached PDF "${input.filename}"`,
        },
        writeCtx,
      );

      let nodes: readonly OutlineNode[] = await kernel.proseTree.listOutlineNodes(updatedDoc.id);
      if (prepared.needsNode) {
        await deps.outlineService.createNode(
          principal,
          {
            documentId: updatedDoc.id,
            parentNodeId: null,
            // The pending placeholder deliberately omits the page count: `(0p)`/`(1p)` would both
            // be lies until the worker actually reports how many pages the PDF has.
            contentMarkdown:
              pageCount > 0 ? `${input.filename} (${pageCount}p)` : input.filename,
            checked: null,
            collapsed: false,
          },
          writeCtx,
        );
        nodes = await kernel.proseTree.listOutlineNodes(updatedDoc.id);
      }

      // Single FTS key regime: a worker commit that finished before this transaction may have
      // projected `att:<blobId>:<docId>`; owning the pages through `pdf:<assetId>:p<n>` supersedes
      // it, exactly like `document/lifecycle.ts` purges both prefixes on hard delete.
      await kernel.searchRag.deleteFtsByEntityKeyPrefix(`att:${input.attachmentId}:`);
      await indexPdfPagesToFts(kernel, asset, updatedDoc, pages);
      // The document SSE frame + reindex are already queued by `documentService.updateDocument`
      // (and by `outlineService.createNode`); only the PDF-specific asset frame is added here, so
      // one committed document yields exactly one `onDocumentChanged`.
      execCtx.postCommit?.enqueueEntityEvent(
        documentEntityChanged(principal, updatedDoc, {
          entity: "document_asset",
          action: "created",
          entityId: asset.id,
          relatedDocumentId: updatedDoc.id,
        }),
      );

      return { asset, document: updatedDoc, nodes };
    },
  });
}

export interface PdfAnnotationCreateInput {
  readonly asset: DocumentAsset;
  /** Fully resolved annotation row; `noteNodeId` is filled from the created node. */
  readonly annotation: PdfAnnotation;
  readonly citationUri: string;
  readonly createCompanionNode: boolean;
  readonly parentNodeId: OutlineNodeId | null;
}

export interface PdfAnnotationOutput {
  readonly asset: DocumentAsset;
  readonly annotation: PdfAnnotation;
  readonly createdNode: OutlineNode | null;
}

/** Adds an annotation row and (optionally) its quoted companion outline node in one commit. */
export function createPdfAnnotationCommand(deps: PdfCommandDeps) {
  return defineCommand<PdfAnnotationCreateInput, undefined, PdfAnnotationOutput>({
    kind: "pdf.annotation.create",
    mutating: false,
    mutatesSync: true,
    pokeReason: "system_write",
    commit: async ({ kernel, principal, input, execCtx }) => {
      const { asset, annotation } = input;
      let createdNode: OutlineNode | null = null;
      if (input.createCompanionNode && asset.companionDocumentId) {
        createdNode = await deps.outlineService.createNode(
          principal,
          {
            documentId: asset.companionDocumentId,
            parentNodeId: input.parentNodeId,
            contentMarkdown: `> ${annotation.quote.replace(/\s+/g, " ").trim()} ([Page ${annotation.page}](${input.citationUri}))`,
            noteMarkdown: input.citationUri,
            checked: null,
            collapsed: false,
          },
          nestedWriteCtx(execCtx),
        );
      }
      const persisted: PdfAnnotation = {
        ...annotation,
        noteNodeId: createdNode?.id ?? null,
        noteDocumentId: asset.companionDocumentId,
      };
      const updatedAsset = await kernel.blob.updateDocumentAsset(
        principal.workspaceId,
        asset.id,
        { annotations: [...asset.annotations, persisted] },
      );
      execCtx.postCommit?.enqueueEntityEvent(
        workspaceEntityChanged(principal, {
          documentId: updatedAsset.companionDocumentId ?? undefined,
          entity: "document_asset",
          action: "updated",
          entityId: updatedAsset.id,
          relatedDocumentId: updatedAsset.companionDocumentId,
        }),
      );
      return { asset: updatedAsset, annotation: persisted, createdNode };
    },
  });
}

/** Queues the PDF-specific asset frame; annotation rows live outside the companion document body. */
function enqueueAnnotationAssetEvent(
  execCtx: ExecutionContext,
  principal: Principal,
  asset: DocumentAsset,
): void {
  if (execCtx.suppressSse === true) return;
  execCtx.postCommit?.enqueueEntityEvent(
    workspaceEntityChanged(principal, {
      documentId: asset.companionDocumentId ?? undefined,
      entity: "document_asset",
      action: "updated",
      entityId: asset.id,
      relatedDocumentId: asset.companionDocumentId,
    }),
  );
}

export interface PdfAnnotationPatchInput {
  readonly asset: DocumentAsset;
  readonly annotationId: string;
  readonly patch: UpdatePdfAnnotationInput;
  readonly now: string;
}

/** Rewrites the annotation list for an update; the row keeps its identity and note binding. */
export function updatePdfAnnotationCommand() {
  return defineCommand<PdfAnnotationPatchInput, undefined, DocumentAsset>({
    kind: "pdf.annotation.update",
    mutating: false,
    mutatesSync: true,
    pokeReason: "system_write",
    commit: async ({ kernel, principal, input, execCtx }) => {
      const nextAnnotations = input.asset.annotations.map((annotation) =>
        annotation.id === input.annotationId
          ? {
              ...annotation,
              ...(input.patch.color !== undefined ? { color: input.patch.color } : {}),
              ...(input.patch.quote !== undefined ? { quote: input.patch.quote.trim() } : {}),
              ...(input.patch.noteNodeId !== undefined ? { noteNodeId: input.patch.noteNodeId } : {}),
              updatedAt: input.now,
            }
          : annotation,
      );
      const updated = await kernel.blob.updateDocumentAsset(
        principal.workspaceId,
        input.asset.id,
        { annotations: nextAnnotations },
      );
      enqueueAnnotationAssetEvent(execCtx, principal, updated);
      return updated;
    },
  });
}

export interface PdfAnnotationDeleteInput {
  readonly asset: DocumentAsset;
  readonly annotationId: string;
}

export function deletePdfAnnotationCommand() {
  return defineCommand<PdfAnnotationDeleteInput, undefined, DocumentAsset>({
    kind: "pdf.annotation.delete",
    mutating: false,
    mutatesSync: true,
    pokeReason: "system_write",
    commit: async ({ kernel, principal, input, execCtx }) => {
      const nextAnnotations = input.asset.annotations.filter(
        (annotation) => annotation.id !== input.annotationId,
      );
      const updated = await kernel.blob.updateDocumentAsset(
        principal.workspaceId,
        input.asset.id,
        { annotations: nextAnnotations },
      );
      enqueueAnnotationAssetEvent(execCtx, principal, updated);
      return updated;
    },
  });
}

export interface PdfDistillInput {
  readonly companionDocumentId: DocumentId;
  readonly page: number;
  readonly summaryMarkdown: string;
  readonly usedFallback: boolean;
}

export interface PdfDistillOutput {
  readonly createdNode: OutlineNode;
}

/**
 * The distilled page is appended as an outline node. Authorization of the companion document and
 * the LLM call both happen before this commit.
 */
export function distillPdfPageCommand(deps: PdfCommandDeps) {
  return defineCommand<PdfDistillInput, undefined, PdfDistillOutput>({
    kind: "pdf.distill.page",
    mutating: false,
    mutatesSync: true,
    pokeReason: "system_write",
    commit: async ({ principal, input, execCtx }) => {
      const citationUri = buildPdfCitationUri(input.companionDocumentId, input.page);
      const createdNode = await deps.outlineService.createNode(
        principal,
        {
          documentId: input.companionDocumentId,
          parentNodeId: null,
          contentMarkdown: `[Page ${input.page}](${citationUri}) · ${input.summaryMarkdown.replace(/\s+/g, " ").trim()}`,
          noteMarkdown: citationUri,
          checked: null,
          collapsed: false,
          authorType: input.usedFallback ? "human" : "agent",
        },
        nestedWriteCtx(execCtx),
      );
      return { createdNode };
    },
  });
}

