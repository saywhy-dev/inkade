import { extname } from "node:path";
import { randomUUID } from "node:crypto";
import { loadAiModule } from "../lib/ai-runtime.ts";
import {
  AI_PROVIDER_PRESETS,
  ASSET_KINDS,
  buildPdfCitationUri,
  containsCjk,
  createId,
  evaluateScopeAccess,
  ID_PREFIXES,
  InkadeError,
  SUPPORTED_LOCALES,
  type AttachmentId,
  type CreatePdfAnnotationInput,
  type DocumentAsset,
  type DocumentAssetId,
  type DocumentId,
  type DocumentRecord,
  type PdfAnnotation,
  type PdfAnnotationMutationResult,
  type PdfDistillPageInput,
  type PdfDistillPageResult,
  type SCOPE_ACTIONS,
  type SpaceId,
  type SupportedLocale,
  type UpdatePdfAnnotationInput,
  type UploadPdfWorkspaceResult,
  CORE_ENTITY_TYPES,
  OBJECT_BLOB_ROLES,
} from "@inkade/core";
import { assertDocumentFinalStateLimits } from "@inkade/core/validators";
import type { InkadeDbKernel } from "@inkade/db";
import {
  createCommandPipeline,
  type CommandPipeline,
} from "../application/command-pipeline.ts";
import {
  createExecutionContext,
  type ExecutionContext,
} from "../application/execution-context.ts";
import { resolveTargetSpaceOrThrow } from "../lib/default-space-resolver.ts";
import { redactErrorForLogging } from "../lib/redact-secrets.ts";
import { buildPdfAssetFileUrl, normalizeAttachmentFilename } from "../lib/internal-asset-urls.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import {
  createChatLanguageModel,
  isPrivateAiEndpointExplicitlyAllowed,
  validateAiEndpointUrl,
} from "./ai-provider-factory.ts";
import type { AttachmentService } from "./attachment-service.ts";
import { MAX_PDF_BYTES } from "./blob/blob-limits.ts";
import type { ResolvedBlobHandle } from "./blob/object-store.ts";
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
} from "./scope-guard.ts";
import type { DocumentService } from "./document-service.ts";
import type { OutlineService } from "./outline-service.ts";
import type { WorkerJobRow } from "@inkade/db";
import type { JobActivityNotifier } from "./worker/job-notifier.ts";
import { WORKER_TASK_SPECS } from "./worker/task-specs.ts";
import {
  attachPdfAssetCommand,
  createPdfAnnotationCommand,
  createPdfCompanionDocumentCommand,
  deletePdfAnnotationCommand,
  distillPdfPageCommand,
  updatePdfAnnotationCommand,
  type PdfCommandDeps,
} from "./pdf/commands.ts";

/** Hard budget for one AI page-distillation call (falls back to the local summary on timeout). */
const PDF_DISTILL_TIMEOUT_MS = 60_000;
/** Bounded synchronous upload budget for the PDF extraction job (degrades to `pageCount: 0`). */
const PDF_UPLOAD_SYNC_WAIT_MS = 15_000;
const EMPTY_PDF_BYTES = new Uint8Array(0);

export type PdfServiceTransport = SafeFetchTestTransport;

function buildFallbackPageDistillation(
  page: number,
  pageText: string,
  targetLanguage?: SupportedLocale,
): string {
  const clean = pageText.replace(/\s+/g, " ").trim();
  const sentences = clean
    .split(/(?<=[。！？.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .slice(0, 4);
  const isZh = targetLanguage === SUPPORTED_LOCALES.byKey.ZhCn || (targetLanguage !== SUPPORTED_LOCALES.byKey.EnUs && containsCjk(clean));
  if (sentences.length === 0) {
    return isZh ? `第 ${page} 页未提取到可提炼文本。` : `Page ${page} has no extractable text.`;
  }
  const heading = isZh ? `第 ${page} 页要点提炼` : `Page ${page} Key Takeaways`;
  return `${heading}: ${sentences.join(" · ")}`;
}

export interface PdfServiceDeps {
  readonly kernel: InkadeDbKernel;
  readonly attachmentService: AttachmentService;
  readonly documentService: DocumentService;
  readonly outlineService: OutlineService;
  readonly sseHub: SseHub;
  /** Durable-job wake-ups for the PDF extraction job (`blob_extract_pdf`). */
  readonly jobNotifier: JobActivityNotifier;
  /** Test seam: shrink the bounded synchronous upload wait (production is 15s). */
  readonly pdfSyncWaitMs?: number | undefined;
  /** App shutdown signal so a waiting upload aborts instead of pinning a connection. */
  readonly shutdownSignal?: AbortSignal | undefined;
  readonly onDocumentChanged?: (workspaceId: Principal["workspaceId"], docId: DocumentId) => void;
  /** Shared transactional command pipeline; a local one over `kernel` is built when omitted. */
  readonly commandPipeline?: CommandPipeline | undefined;
}

export class PdfService {
  private readonly transport: SafeFetchTransport;
  private readonly pipeline: CommandPipeline;
  private readonly commandDeps: PdfCommandDeps;

  constructor(private readonly deps: PdfServiceDeps, transport?: PdfServiceTransport) {
    this.transport = createSafeFetchTransport(transport);
    this.commandDeps = {
      kernel: deps.kernel,
      documentService: deps.documentService,
      outlineService: deps.outlineService,
    };
    this.pipeline =
      deps.commandPipeline ??
      createCommandPipeline({
        kernel: deps.kernel,
        sseHub: deps.sseHub,
        ...(deps.onDocumentChanged !== undefined
          ? { onDocumentChanged: deps.onDocumentChanged }
          : {}),
      });
  }

  /**
   * PDF writes are system ingresses unless the caller already carries a precise transport. Every
   * caller-owned field is preserved: dropping `postCommit` would flush PDF side effects inside the
   * write lock, and dropping `auditSink`/`suppressAudit`/`suppressSse` would break the enclosing
   * command's audit + visibility contract.
   */
  private resolveExecCtx(ctx?: ExecutionContext): ExecutionContext {
    return createExecutionContext({
      transport: ctx?.transport ?? "system",
      commandTransport: ctx?.commandTransport ?? "system",
      ...(ctx?.batchId !== undefined && ctx.batchId !== null ? { batchId: ctx.batchId } : {}),
      ...(ctx?.executionMode !== undefined ? { executionMode: ctx.executionMode } : {}),
      ...(ctx?.bridgeContext !== undefined ? { bridgeContext: ctx.bridgeContext } : {}),
      ...(ctx?.auditSink !== undefined ? { auditSink: ctx.auditSink } : {}),
      ...(ctx?.postCommit !== undefined ? { postCommit: ctx.postCommit } : {}),
      ...(ctx?.suppressAudit !== undefined ? { suppressAudit: ctx.suppressAudit } : {}),
      ...(ctx?.suppressSse !== undefined ? { suppressSse: ctx.suppressSse } : {}),
    });
  }

  setTestTransport(transport: PdfServiceTransport): void {
    applySafeFetchTransport(this.transport, transport);
  }

  /**
   * Uploads a PDF, durably enqueues its extraction job and mounts the companion document.
   *
   * The bytes land in `BlobObjectStore` first; the job row is then committed in its own short
   * transaction and only after that commit is a worker notified. The synchronous wait is bounded
   * (`MAX_SYNC_PDF_WAITERS` + `pdfSyncWaitMs`): saturation or timeout mounts the documented
   * `pageCount: 0` placeholder and the worker's late commit backfills it.
   */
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
    const requestedDocumentId = input.documentId;
    const requestedSpaceId = input.spaceId;
    const requestedTags = input.tags;
    assertDocumentFinalStateLimits({
      title: requestedDocumentId ? undefined : defaultTitle,
      tags: requestedDocumentId ? undefined : requestedTags,
    });

    const execCtx = this.resolveExecCtx(ctx);

    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.kernel,
      principal.workspaceId,
    );

    let companionDoc: DocumentRecord;
    if (requestedDocumentId) {
      companionDoc = (
        await loadAuthorizedActiveDocument(this.deps.kernel, principal, requestedDocumentId, "write", {
          allSpaces,
        })
      ).doc;
    } else {
      const targetSpace = resolveTargetSpaceOrThrow(allSpaces, {
        preferredSpaceId: requestedSpaceId,
        preferredPresets: ["research"],
        notFoundMessage: "No target space available for PDF workspace",
      });
      companionDoc = await this.pipeline.run(
        createPdfCompanionDocumentCommand(this.commandDeps),
        principal,
        { spaceId: targetSpace.id, title: defaultTitle, tags: requestedTags ?? [] },
        execCtx,
      );
    }

    // The attachment blob write owns its own transaction + filesystem I/O: it stays outside the
    // command transaction, exactly as before the pipeline cutover.
    const uploaded = await this.deps.attachmentService.uploadAttachment(
      principal,
      {
        bindTarget: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: companionDoc.id, role: OBJECT_BLOB_ROLES.byKey.SourcePdf },
        filename: cleanFilename,
        mimeType: "application/pdf",
        bytes: input.bytes,
      },
      undefined,
      { maxBytes: MAX_PDF_BYTES },
    );
    // Drop this frame's reference to the (up to 50 MiB) upload buffer *before* the synchronous
    // wait: nothing below closes over it, so a saturated/timeout wait can never pin it.
    input = { filename: cleanFilename, bytes: EMPTY_PDF_BYTES };

    const attachmentId = uploaded.attachment.id;
    const job = await this.enqueuePdfExtractionJob(
      principal.workspaceId,
      attachmentId,
      companionDoc.id,
    );
    // Register the bounded wait *before* waking the loop: a fast worker can commit between the two
    // calls, and a wake-up fired with no waiter parked would leave the HTTP request waiting out
    // its whole timeout even though the job is already finished.
    const completion = this.deps.jobNotifier.waitForCompletion(
      job.id,
      this.deps.pdfSyncWaitMs ?? PDF_UPLOAD_SYNC_WAIT_MS,
      this.deps.shutdownSignal,
    );
    this.deps.jobNotifier.notifyJobAvailable("blob_extract_pdf");
    await completion;

    // The command re-reads `pdf_pages` inside its own commit, so a worker that finished during or
    // just after the wait still contributes real page counts (zero TOCTOU).
    const attached = await this.pipeline.run(
      attachPdfAssetCommand(this.commandDeps),
      principal,
      {
        companionDocumentId: companionDoc.id,
        attachmentId,
        filename: cleanFilename,
      },
      execCtx,
    );

    return {
      asset: attached.asset,
      document: attached.document as DocumentRecord,
      nodes: attached.nodes,
      downloadUrl: buildPdfAssetFileUrl(attached.asset.id),
    };
  }

  /**
   * Durable enqueue for one PDF extraction. `dedupe_key = pdf:<attachmentId>` makes a retried
   * upload idempotent while the job is pending, and the monotonic fence revives a terminal row.
   */
  private enqueuePdfExtractionJob(
    workspaceId: Principal["workspaceId"],
    attachmentId: AttachmentId,
    companionDocumentId: DocumentId,
  ): Promise<WorkerJobRow> {
    const nowIso = new Date().toISOString();
    return this.deps.kernel.tx.runInTx(async () => {
      const result = await this.deps.kernel.workerJobs.enqueueWorkerJob({
        id: randomUUID(),
        workspaceId,
        jobType: "blob_extract_pdf",
        dedupeKey: `pdf:${attachmentId}`,
        blobId: attachmentId,
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        entityId: companionDocumentId,
        maxAttempts: WORKER_TASK_SPECS.blob_extract_pdf.maxAttempts,
        payloadJson: JSON.stringify({ blobId: attachmentId, mimeType: "application/pdf" }),
        nowIso,
      });
      return result.job;
    });
  }

  private async assertAssetAccess(
    principal: Principal,
    asset: DocumentAsset,
    action: typeof SCOPE_ACTIONS.byKey.Read | typeof SCOPE_ACTIONS.byKey.Write,
  ): Promise<void> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.kernel,
      principal.workspaceId,
    );
    const assetNotFound = new InkadeError(
      "NOT_FOUND",
      `Document asset "${asset.id}" not found`,
    );
    if (asset.companionDocumentId) {
      const doc = await this.deps.kernel.proseTree.getDocumentById(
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
            { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: doc.spaceId, tags: doc.tags, trustTier: doc.trustTier },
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
      this.deps.kernel.blob.listDocumentAssets(principal.workspaceId, { assetKind: ASSET_KINDS.byKey.Pdf }),
      getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId),
    ]);
    const isAdmin =
      isUnrestrictedAdmin(principal) &&
      evaluateScopeAccess(
        principal.scope,
        "admin",
        { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: null },
        allSpaces,
      ).allowed;
    const docMap = await loadDocumentMapByIds(
      this.deps.kernel.proseTree,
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
            { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: doc.spaceId, tags: doc.tags, trustTier: doc.trustTier },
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
    const asset = await this.deps.kernel.blob.getDocumentAssetById(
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
    await loadAuthorizedActiveDocument(this.deps.kernel, principal, documentId, "read");
    const asset = await this.deps.kernel.blob.getDocumentAssetByDocumentId(
      principal.workspaceId,
      documentId,
    );
    if (!asset || asset.assetKind !== ASSET_KINDS.byKey.Pdf) return null;
    return {
      ...asset,
      downloadUrl: buildPdfAssetFileUrl(asset.id),
    };
  }

  async resolvePdfAssetFile(
    principal: Principal,
    assetId: DocumentAssetId,
  ): Promise<{ readonly asset: DocumentAsset; readonly resolved: ResolvedBlobHandle }> {
    const asset = await this.getPdfAssetById(principal, assetId);
    const resolved = await this.deps.attachmentService.resolveDownloadBlob(
      principal,
      asset.attachmentId,
    );
    return { asset, resolved };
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
    const annotation: PdfAnnotation = {
      id: createId(ID_PREFIXES.pdfAnnotation),
      page: input.page,
      rects: input.rects,
      quote: input.quote.trim(),
      color: input.color ?? "amber",
      noteNodeId: null,
      noteDocumentId: asset.companionDocumentId,
      createdAt: ts,
      updatedAt: ts,
    };
    const citationUri = asset.companionDocumentId
      ? buildPdfCitationUri(asset.companionDocumentId, input.page, input.rects)
      : "";

    const output = await this.pipeline.run(
      createPdfAnnotationCommand(this.commandDeps),
      principal,
      {
        asset,
        annotation,
        citationUri,
        createCompanionNode: input.createCompanionNode !== false,
        parentNodeId: input.parentNodeId ?? null,
      },
      this.resolveExecCtx(ctx),
    );

    return {
      asset: { ...output.asset, downloadUrl: buildPdfAssetFileUrl(output.asset.id) },
      annotation: output.annotation,
      createdNode: output.createdNode,
    };
  }

  async updateAnnotation(
    principal: Principal,
    assetId: DocumentAssetId,
    annotationId: string,
    patch: UpdatePdfAnnotationInput,
    ctx?: ExecutionContext,
  ): Promise<DocumentAsset> {
    const asset = await this.getPdfAssetById(principal, assetId);
    await this.assertAssetAccess(principal, asset, "write");
    const existing = asset.annotations.find((annotation) => annotation.id === annotationId);
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `PDF annotation "${annotationId}" not found`);
    }
    const updated = await this.pipeline.run(
      updatePdfAnnotationCommand(),
      principal,
      { asset, annotationId, patch, now: new Date().toISOString() },
      this.resolveExecCtx(ctx),
    );
    return { ...updated, downloadUrl: buildPdfAssetFileUrl(updated.id) };
  }

  async deleteAnnotation(
    principal: Principal,
    assetId: DocumentAssetId,
    annotationId: string,
    ctx?: ExecutionContext,
  ): Promise<DocumentAsset> {
    const asset = await this.getPdfAssetById(principal, assetId);
    await this.assertAssetAccess(principal, asset, "write");
    if (!asset.annotations.some((annotation) => annotation.id === annotationId)) {
      throw new InkadeError("NOT_FOUND", `PDF annotation "${annotationId}" not found`);
    }
    const updated = await this.pipeline.run(
      deletePdfAnnotationCommand(),
      principal,
      { asset, annotationId },
      this.resolveExecCtx(ctx),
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
    const settings = await this.deps.kernel.workspaceAuth.getAiSettingsSecret(principal.workspaceId);
    const canUseLlm =
      pageText.length > 0 &&
      settings.enabled &&
      Boolean(settings.model.trim()) &&
      Boolean(settings.baseUrl.trim()) &&
      (settings.provider === AI_PROVIDER_PRESETS.byKey.Ollama || Boolean(settings.apiKey.trim()));

    let summaryMarkdown = "";
    let usedFallback = true;

    if (canUseLlm) {
      try {
        const allowPrivateLoopback = isPrivateAiEndpointExplicitlyAllowed(settings.baseUrl);
        await validateAiEndpointUrl(settings.baseUrl, {
          allowPrivateLoopback,
          resolveDns: this.transport.resolveDns,
          allowLocalForTest: this.transport.allowLocalForTest,
        });
        const languageHint =
          input.targetLanguage === SUPPORTED_LOCALES.byKey.ZhCn
            ? "Write concise bullet summary in Simplified Chinese."
            : input.targetLanguage === SUPPORTED_LOCALES.byKey.EnUs
              ? "Write concise bullet summary in English."
              : "Match the language of the PDF excerpt.";
        const model = createChatLanguageModel({
          provider: settings.provider,
          baseUrl: settings.baseUrl,
          model: settings.model,
          apiKey: settings.apiKey,
          fetchFn: createPinnedFetchForTransport(this.transport, {
            allowPrivateLoopback,
          }),
        });
        const { generateText } = await loadAiModule();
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

    // The LLM call above is lock-free; only the distilled node write enters the command commit.
    const output = await this.pipeline.run(
      distillPdfPageCommand(this.commandDeps),
      principal,
      {
        companionDocumentId: asset.companionDocumentId,
        page: input.page,
        summaryMarkdown,
        usedFallback,
      },
      this.resolveExecCtx(ctx),
    );

    return {
      assetId: asset.id,
      page: input.page,
      summaryMarkdown,
      createdNode: output.createdNode,
      usedFallback,
    };
  }
}
