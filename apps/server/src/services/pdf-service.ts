import { extname } from "node:path";
import { extractText } from "unpdf";
import { generateText } from "ai";
import {
  buildPdfCitationUri, containsCjk, createId, evaluateScopeAccess, ID_PREFIXES, InkadeError,
  type CreatePdfAnnotationInput, type DocumentAsset, type DocumentAssetId, type DocumentId,
  type DocumentRecord, type OutlineNode, type PdfAnnotation, type PdfAnnotationMutationResult,
  type PdfDistillPageInput, type PdfDistillPageResult, type PdfExtractedPage, type SpaceId,
  type UpdatePdfAnnotationInput, type UploadPdfWorkspaceResult,
} from "@inkade/core";
import type { AiConfigRepo, AttachmentRepo, DocumentRepo, OutlineRepo, SearchFtsRepo, SpaceRepo } from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import { resolveTargetSpaceOrThrow } from "../lib/default-space-resolver.ts";
import { redactErrorForLogging } from "../lib/redact-secrets.ts";
import { buildPdfAssetFileUrl, normalizeAttachmentFilename } from "../lib/internal-asset-urls.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import { createChatLanguageModel, validateAiEndpointUrl } from "./ai-provider-factory.ts";
import type { AttachmentService } from "./attachment-service.ts";
import {
  applySafeFetchTransport,
  createPinnedFetchForTransport,
  createSafeFetchTransport,
  type SafeFetchTestTransport,
  type SafeFetchTransport,
} from "../lib/ssrf-fetch.ts";
import {
  assertAdminPrincipal,
  assertScope,
  getAllWorkspaceSpaces,
  isUnrestrictedAdmin,
  loadAuthorizedActiveDocument,
  loadDocumentMapByIds,
  rethrowAsResourceNotFound,
  type LoadAuthorizedDocumentDeps,
} from "./scope-guard.ts";
import type { DocumentService } from "./document-service.ts";
import type { OutlineService } from "./outline-service.ts";
import {
  publishDocumentEntityChanged,
  publishWorkspaceEntityChanged,
} from "../realtime/entity-events.ts";

const MAX_PDF_BYTES = 50 * 1024 * 1024;
/** Hard budget for one AI page-distillation call (falls back to the local summary on timeout). */
const PDF_DISTILL_TIMEOUT_MS = 60_000;

export type PdfServiceTransport = SafeFetchTestTransport;

function buildFallbackPageDistillation(
  page: number,
  pageText: string,
  targetLanguage?: "zh-CN" | "en-US",
): string {
  const clean = pageText.replace(/\s+/g, " ").trim();
  const sentences = clean
    .split(/(?<=[。！？.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .slice(0, 4);
  const isZh = targetLanguage === "zh-CN" || (targetLanguage !== "en-US" && containsCjk(clean));
  if (sentences.length === 0) {
    return isZh ? `第 ${page} 页未提取到可提炼文本。` : `Page ${page} has no extractable text.`;
  }
  const heading = isZh ? `第 ${page} 页要点提炼` : `Page ${page} Key Takeaways`;
  return `${heading}: ${sentences.join(" · ")}`;
}

export class PdfService {
  private readonly transport: SafeFetchTransport;

  constructor(
    private readonly deps: {
      readonly attachmentRepo: AttachmentRepo;
      readonly documentRepo: DocumentRepo;
      readonly outlineRepo: OutlineRepo;
      readonly spaceRepo: SpaceRepo;
      readonly searchFtsRepo: SearchFtsRepo;
      readonly aiConfigRepo: AiConfigRepo;
      readonly attachmentService: AttachmentService;
      readonly documentService: DocumentService;
      readonly outlineService: OutlineService;
      readonly sseHub: SseHub;
      readonly onDocumentChanged?: (workspaceId: Principal["workspaceId"], docId: DocumentId) => void;
    },
    transport?: PdfServiceTransport,
  ) {
    this.transport = createSafeFetchTransport(transport);
  }

  private get authDeps(): LoadAuthorizedDocumentDeps {
    return { documentRepo: this.deps.documentRepo, spaceRepo: this.deps.spaceRepo };
  }

  setTestTransport(transport: PdfServiceTransport): void {
    applySafeFetchTransport(this.transport, transport);
  }

  private async extractPdfPages(bytes: Uint8Array): Promise<{
    readonly totalPages: number;
    readonly pages: PdfExtractedPage[];
  }> {
    try {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const res = await extractText(copy, { mergePages: false });
      const rawPages = Array.isArray(res.text) ? res.text : [String(res.text ?? "")];
      const pages: PdfExtractedPage[] = rawPages.map((text, idx) => ({
        page: idx + 1,
        text: String(text ?? "").trim(),
      }));
      return {
        totalPages: Math.max(res.totalPages || pages.length, pages.length),
        pages,
      };
    } catch (err) {
      console.warn("PDF text extraction failed, falling back to single empty page:", err);
      return { totalPages: 1, pages: [] };
    }
  }

  private async indexPdfPagesToFts(
    workspaceId: Principal["workspaceId"],
    asset: DocumentAsset,
    doc: DocumentRecord,
    pages: readonly PdfExtractedPage[],
  ): Promise<void> {
    for (const p of pages) {
      if (!p.text.trim()) continue;
      await this.deps.searchFtsRepo.upsertSearchIndexAndFts({
        entityKey: `pdf:${asset.id}:p${p.page}`,
        workspaceId,
        entityType: "document",
        entitySubtype: doc.kind,
        entityId: doc.id,
        scopeRootId: doc.id,
        spaceId: doc.spaceId,
        trustTier: doc.trustTier,
        trashedAt: doc.trashedAt,
        updatedAt: doc.updatedAt,
        title: `${doc.title} (Page ${p.page})`,
        body: p.text,
      });
    }
  }

  async uploadPdfWorkspace(
    principal: Principal,
    input: {
      readonly filename: string;
      readonly bytes: Uint8Array;
      readonly mimeType?: string | undefined;
      readonly spaceId?: SpaceId | undefined;
      readonly title?: string | undefined;
      readonly documentId?: DocumentId | undefined;
      readonly tags?: readonly string[] | undefined;
    },
    ctx?: ExecutionContext,
  ): Promise<UploadPdfWorkspaceResult> {
    if (input.bytes.byteLength === 0) {
      throw new InkadeError("VALIDATION_ERROR", "PDF payload is empty");
    }
    if (input.bytes.byteLength > MAX_PDF_BYTES) {
      throw new InkadeError("VALIDATION_ERROR", `PDF exceeds maximum ${MAX_PDF_BYTES} bytes`);
    }

    const cleanFilename = normalizeAttachmentFilename(input.filename, "document.pdf");
    const defaultTitle =
      input.title?.trim() ||
      cleanFilename.replace(new RegExp(`${extname(cleanFilename).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`), "").trim() ||
      "PDF Study";

    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );

    let companionDoc: DocumentRecord;
    if (input.documentId) {
      companionDoc = (
        await loadAuthorizedActiveDocument(this.authDeps, principal, input.documentId, "write", {
          allSpaces,
        })
      ).doc;
    } else {
      const targetSpace = resolveTargetSpaceOrThrow(allSpaces, {
        preferredSpaceId: input.spaceId,
        preferredPresets: ["research"],
        notFoundMessage: "No target space available for PDF workspace",
      });
      companionDoc = await this.deps.documentService.createDocument(
        principal,
        {
          spaceId: targetSpace.id,
          kind: "outline",
          title: defaultTitle,
          contentMarkdown: "",
          tags: [...new Set(["pdf", ...(input.tags ?? [])])],
          properties: { pdfPageCount: 1 },
        },
        ctx,
      );
    }

    const uploaded = await this.deps.attachmentService.uploadAttachment(principal, {
      bindTarget: { entityType: "document", entityId: companionDoc.id, role: "source_pdf" },
      filename: cleanFilename,
      mimeType: "application/pdf",
      bytes: input.bytes,
    });

    const extracted = await this.extractPdfPages(input.bytes);
    const mergedPdfText = extracted.pages
      .map((p) => p.text.trim())
      .filter(Boolean)
      .join("\n\n")
      .slice(0, 200_000);
    if (mergedPdfText) {
      await this.deps.attachmentRepo.updateAttachmentExtraction(
        principal.workspaceId,
        uploaded.attachment.id,
        mergedPdfText,
        "ready",
      );
    }
    const asset = await this.deps.attachmentRepo.createDocumentAsset(principal.workspaceId, {
      attachmentId: uploaded.attachment.id,
      companionDocumentId: companionDoc.id,
      assetKind: "pdf",
      pageCount: extracted.totalPages,
      annotations: [],
      extractedPages: extracted.pages,
    });

    const updatedDoc = await this.deps.documentService.updateDocument(
      principal,
      companionDoc.id,
      {
        properties: {
          ...(companionDoc.properties ?? {}),
          pdfAssetId: asset.id,
          pdfAttachmentId: uploaded.attachment.id,
          pdfPageCount: extracted.totalPages,
        },
        changeSummary: `Attached PDF "${cleanFilename}" (${extracted.totalPages} pages)`,
      },
      ctx,
    );

    let nodes = await this.deps.outlineRepo.listOutlineNodes(updatedDoc.id);
    if (nodes.length === 0) {
      await this.deps.outlineService.createNode(
        principal,
        {
          documentId: updatedDoc.id,
          parentNodeId: null,
          contentMarkdown: `${cleanFilename} (${extracted.totalPages}p)`,
          checked: null,
          collapsed: false,
        },
        ctx,
      );
      nodes = await this.deps.outlineRepo.listOutlineNodes(updatedDoc.id);
    }

    await this.indexPdfPagesToFts(principal.workspaceId, asset, updatedDoc, extracted.pages);
    this.deps.onDocumentChanged?.(principal.workspaceId, updatedDoc.id);

    publishDocumentEntityChanged(this.deps.sseHub, principal, updatedDoc, {
      entity: "document_asset",
      action: "created",
      entityId: asset.id,
      relatedDocumentId: updatedDoc.id,
    });

    return {
      asset,
      document: updatedDoc,
      nodes,
      downloadUrl: buildPdfAssetFileUrl(asset.id),
    };
  }

  private async assertAssetAccess(
    principal: Principal,
    asset: DocumentAsset,
    action: "read" | "write",
  ): Promise<void> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    const assetNotFound = new InkadeError(
      "NOT_FOUND",
      `Document asset "${asset.id}" not found`,
    );
    if (asset.companionDocumentId) {
      const doc = await this.deps.documentRepo.getDocumentById(
        principal.workspaceId,
        asset.companionDocumentId,
      );
      if (doc) {
        // A companion document outside the caller's read scope must not be distinguishable from an
        // absent asset (previously a 403 hiddenResource denial).
        try {
          assertScope(
            principal.scope,
            action,
            { entityType: "document", spaceId: doc.spaceId, tags: doc.tags, trustTier: doc.trustTier },
            allSpaces,
          );
        } catch (err) {
          rethrowAsResourceNotFound(err, `Document asset "${asset.id}" not found`);
        }
        if (doc.trashedAt !== null) {
          throw assetNotFound;
        }
        return;
      }
    }
    assertAdminPrincipal(principal, allSpaces);
  }

  async listPdfAssets(principal: Principal): Promise<readonly DocumentAsset[]> {
    const [assets, allSpaces] = await Promise.all([
      this.deps.attachmentRepo.listDocumentAssets(principal.workspaceId, { assetKind: "pdf" }),
      getAllWorkspaceSpaces(this.deps.spaceRepo, principal.workspaceId),
    ]);
    const isAdmin =
      isUnrestrictedAdmin(principal) &&
      evaluateScopeAccess(
        principal.scope,
        "admin",
        { entityType: "space", spaceId: null },
        allSpaces,
      ).allowed;
    const docMap = await loadDocumentMapByIds(
      this.deps.documentRepo,
      principal.workspaceId,
      assets.map((a) => a.companionDocumentId),
    );
    const results: DocumentAsset[] = [];
    for (const asset of assets) {
      if (asset.companionDocumentId) {
        const doc = docMap.get(asset.companionDocumentId) ?? null;
        if (!doc) {
          if (!isAdmin) continue;
        } else if (doc.trashedAt !== null) {
          continue;
        } else if (
          !evaluateScopeAccess(
            principal.scope,
            "read",
            { entityType: "document", spaceId: doc.spaceId, tags: doc.tags, trustTier: doc.trustTier },
            allSpaces,
          ).allowed
        ) {
          continue;
        }
      } else if (!isAdmin) {
        continue;
      }
      results.push({
        ...asset,
        downloadUrl: buildPdfAssetFileUrl(asset.id),
      });
    }
    return results;
  }

  async getPdfAssetById(principal: Principal, assetId: DocumentAssetId): Promise<DocumentAsset> {
    const asset = await this.deps.attachmentRepo.getDocumentAssetById(
      principal.workspaceId,
      assetId,
    );
    if (!asset) {
      throw new InkadeError("NOT_FOUND", `Document asset "${assetId}" not found`);
    }
    await this.assertAssetAccess(principal, asset, "read");
    return {
      ...asset,
      downloadUrl: buildPdfAssetFileUrl(asset.id),
    };
  }

  async getPdfAssetByDocumentId(
    principal: Principal,
    documentId: DocumentId,
  ): Promise<DocumentAsset | null> {
    await loadAuthorizedActiveDocument(this.authDeps, principal, documentId, "read");
    const asset = await this.deps.attachmentRepo.getDocumentAssetByDocumentId(
      principal.workspaceId,
      documentId,
    );
    if (!asset || asset.assetKind !== "pdf") return null;
    return {
      ...asset,
      downloadUrl: buildPdfAssetFileUrl(asset.id),
    };
  }

  async downloadPdfBytes(
    principal: Principal,
    assetId: DocumentAssetId,
  ): Promise<{ readonly asset: DocumentAsset; readonly bytes: Uint8Array }> {
    const asset = await this.getPdfAssetById(principal, assetId);
    const { bytes } = await this.deps.attachmentService.downloadAttachment(
      principal,
      asset.attachmentId,
    );
    return { asset, bytes };
  }

  async createAnnotation(
    principal: Principal,
    assetId: DocumentAssetId,
    input: CreatePdfAnnotationInput,
    ctx?: ExecutionContext,
  ): Promise<PdfAnnotationMutationResult> {
    const asset = await this.getPdfAssetById(principal, assetId);
    await this.assertAssetAccess(principal, asset, "write");

    const ts = new Date().toISOString();
    const annotationId = createId(ID_PREFIXES.pdfAnnotation);
    let createdNode: OutlineNode | null = null;

    if (input.createCompanionNode !== false && asset.companionDocumentId) {
      const citationUri = buildPdfCitationUri(asset.companionDocumentId, input.page, input.rects);
      const cleanQuote = input.quote.replace(/\s+/g, " ").trim();
      createdNode = await this.deps.outlineService.createNode(
        principal,
        {
          documentId: asset.companionDocumentId,
          parentNodeId: input.parentNodeId ?? null,
          contentMarkdown: `> ${cleanQuote} ([Page ${input.page}](${citationUri}))`,
          noteMarkdown: citationUri,
          checked: null,
          collapsed: false,
        },
        ctx,
      );
    }

    const annotation: PdfAnnotation = {
      id: annotationId,
      page: input.page,
      rects: input.rects,
      quote: input.quote.trim(),
      color: input.color ?? "amber",
      noteNodeId: createdNode?.id ?? null,
      noteDocumentId: asset.companionDocumentId,
      createdAt: ts,
      updatedAt: ts,
    };

    const updatedAsset = await this.deps.attachmentRepo.updateDocumentAsset(
      principal.workspaceId,
      asset.id,
      {
        annotations: [...asset.annotations, annotation],
      },
    );

    publishWorkspaceEntityChanged(this.deps.sseHub, principal, {
      documentId: updatedAsset.companionDocumentId ?? undefined,
      entity: "document_asset",
      action: "updated",
      entityId: updatedAsset.id,
      relatedDocumentId: updatedAsset.companionDocumentId,
    });

    return {
      asset: { ...updatedAsset, downloadUrl: buildPdfAssetFileUrl(updatedAsset.id) },
      annotation,
      createdNode,
    };
  }

  async updateAnnotation(
    principal: Principal,
    assetId: DocumentAssetId,
    annotationId: string,
    patch: UpdatePdfAnnotationInput,
  ): Promise<DocumentAsset> {
    const asset = await this.getPdfAssetById(principal, assetId);
    await this.assertAssetAccess(principal, asset, "write");
    const existing = asset.annotations.find((a) => a.id === annotationId);
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `PDF annotation "${annotationId}" not found`);
    }
    const ts = new Date().toISOString();
    const nextAnnotations = asset.annotations.map((a) =>
      a.id === annotationId
        ? {
            ...a,
            ...(patch.color !== undefined ? { color: patch.color } : {}),
            ...(patch.quote !== undefined ? { quote: patch.quote.trim() } : {}),
            ...(patch.noteNodeId !== undefined ? { noteNodeId: patch.noteNodeId } : {}),
            updatedAt: ts,
          }
        : a,
    );
    const updated = await this.deps.attachmentRepo.updateDocumentAsset(
      principal.workspaceId,
      asset.id,
      { annotations: nextAnnotations },
    );
    return { ...updated, downloadUrl: buildPdfAssetFileUrl(updated.id) };
  }

  async deleteAnnotation(
    principal: Principal,
    assetId: DocumentAssetId,
    annotationId: string,
  ): Promise<DocumentAsset> {
    const asset = await this.getPdfAssetById(principal, assetId);
    await this.assertAssetAccess(principal, asset, "write");
    const nextAnnotations = asset.annotations.filter((a) => a.id !== annotationId);
    if (nextAnnotations.length === asset.annotations.length) {
      throw new InkadeError("NOT_FOUND", `PDF annotation "${annotationId}" not found`);
    }
    const updated = await this.deps.attachmentRepo.updateDocumentAsset(
      principal.workspaceId,
      asset.id,
      { annotations: nextAnnotations },
    );
    return { ...updated, downloadUrl: buildPdfAssetFileUrl(updated.id) };
  }

  async distillPage(
    principal: Principal,
    assetId: DocumentAssetId,
    input: PdfDistillPageInput,
    ctx?: ExecutionContext,
  ): Promise<PdfDistillPageResult> {
    const asset = await this.getPdfAssetById(principal, assetId);
    await this.assertAssetAccess(principal, asset, "write");
    if (!asset.companionDocumentId) {
      throw new InkadeError("VALIDATION_ERROR", "PDF asset has no companion outline document");
    }

    const pageEntry = (asset.extractedPages ?? []).find((p) => p.page === input.page);
    const pageText = pageEntry?.text?.trim() ?? "";
    const settings = await this.deps.aiConfigRepo.getAiSettingsSecret(principal.workspaceId);
    const canUseLlm =
      pageText.length > 0 &&
      settings.enabled &&
      Boolean(settings.model.trim()) &&
      Boolean(settings.baseUrl.trim()) &&
      (settings.provider === "ollama" || Boolean(settings.apiKey.trim()));

    let summaryMarkdown = "";
    let usedFallback = true;

    if (canUseLlm) {
      try {
        await validateAiEndpointUrl(settings.baseUrl, {
          allowPrivateLoopback: settings.provider === "ollama",
          resolveDns: this.transport.resolveDns,
          allowLocalForTest: this.transport.allowLocalForTest,
        });
        const languageHint =
          input.targetLanguage === "zh-CN"
            ? "Write concise bullet summary in Simplified Chinese."
            : input.targetLanguage === "en-US"
              ? "Write concise bullet summary in English."
              : "Match the language of the PDF excerpt.";
        const model = createChatLanguageModel({
          provider: settings.provider,
          baseUrl: settings.baseUrl,
          model: settings.model,
          apiKey: settings.apiKey,
          fetchFn: createPinnedFetchForTransport(this.transport, {
            allowPrivateLoopback: settings.provider === "ollama",
          }),
        });
        const result = await generateText({
          model,
          system: `Distill key insights from PDF page ${input.page} into one concise paragraph or bullet summary. ${languageHint}`,
          prompt: [
            input.prompt ? `Focus: ${input.prompt}` : null,
            `PDF Page ${input.page} Text:\n${pageText.slice(0, 12000)}`,
          ]
            .filter(Boolean)
            .join("\n\n"),
          temperature: settings.temperature,
          // Bound the provider call so a stalled model still falls back to the local summary.
          abortSignal: AbortSignal.timeout(PDF_DISTILL_TIMEOUT_MS),
        });
        if (result.text.trim()) {
          summaryMarkdown = result.text.trim();
          usedFallback = false;
        }
      } catch (err) {
        console.warn(
          "PDF page AI distillation failed, falling back to local summary:",
          redactErrorForLogging(err, [settings.apiKey]),
        );
        usedFallback = true;
      }
    }

    if (!summaryMarkdown) {
      summaryMarkdown = buildFallbackPageDistillation(
        input.page,
        pageText,
        input.targetLanguage,
      );
    }

    const citationUri = buildPdfCitationUri(asset.companionDocumentId, input.page);
    const createdNode = await this.deps.outlineService.createNode(
      principal,
      {
        documentId: asset.companionDocumentId,
        parentNodeId: null,
        contentMarkdown: `[Page ${input.page}](${citationUri}) · ${summaryMarkdown.replace(/\s+/g, " ").trim()}`,
        noteMarkdown: citationUri,
        checked: null,
        collapsed: false,
        authorType: usedFallback ? "human" : "agent",
      },
      ctx,
    );

    return {
      assetId: asset.id,
      page: input.page,
      summaryMarkdown,
      createdNode,
      usedFallback,
    };
  }
}
