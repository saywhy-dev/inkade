import {
  ATTACHMENT_EXTRACTION_STATUSES,
  InkadeError,
  type AttachmentExtractionStatus,
  type AttachmentId,
  type BlobExtractionErrorCode,
  type DocumentId,
  type WorkspaceId,
  AUDIT_TRANSPORTS,
  BLOB_DERIVATIVE_KINDS,
  BLOB_EXTRACTION_ERROR_CODES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { CommandPipeline } from "../../application/command-pipeline.ts";
import { createExecutionContext } from "../../application/execution-context.ts";
import {
  applySafeFetchTransport,
  createSafeFetchTransport,
  type SafeFetchTestTransport,
  type SafeFetchTransport,
} from "../../lib/ssrf-fetch.ts";
import { createConcurrencyGate, type ConcurrencyGate } from "../../lib/concurrency-gate.ts";
import { redactErrorForLogging } from "../../lib/redact-secrets.ts";
import type { ServerLogger } from "../../logger.ts";
import type { Principal } from "../../types.ts";
import {
  decodeExtractedTextPayload,
  persistBlobDerivativesCommand,
  syncDocumentAttachmentFtsFromDerivatives,
} from "./derivative-commands.ts";
import {
  createWorkspaceImageOcrExtractor,
  isWorkspaceImageOcrConfigured,
  type ImageOcrHook,
} from "./image-ocr.ts";
import { BlobProcessorError, isClosedExtractionCode } from "./processor-errors.ts";
import {
  createAudioProcessor,
  createImageProcessor,
  createPdfProcessor,
  createTextProcessor,
  type BlobDerivativePayload,
  type BlobProcessor,
  type BlobProcessorContext,
  type PdfViaRunnerExtractor,
  type WorkspaceImageOcrSettings,
} from "./processor-types.ts";

export type {
  BlobProcessor,
  BlobProcessorContext,
  BlobProcessorResult,
  BlobDerivativePayload,
  WorkspaceImageOcrSettings,
} from "./processor-types.ts";
export type { ImageOcrHook } from "./image-ocr.ts";

export interface ProcessBlobInput {
  readonly workspaceId: WorkspaceId;
  readonly blobId: AttachmentId;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly principal: Principal;
  /** Optional pre-fetched AI settings reused by scheduled OCR to avoid a second secret read. */
  readonly imageOcrSettings?: WorkspaceImageOcrSettings | undefined;
  /** Optional audio transcript supplied by an already-completed offline transcription. */
  readonly audioTranscript?: string | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface ScheduleImageOcrInput {
  readonly workspaceId: WorkspaceId;
  readonly blobId: AttachmentId;
  readonly mimeType: string;
  readonly principal: Principal;
  readonly bytes?: Uint8Array | undefined;
  readonly loadBytes?: (() => Promise<Uint8Array | null>) | undefined;
  /** Optional pre-fetched AI settings from the upload precheck (queries workspace AI at most once). */
  readonly imageOcrSettings?: WorkspaceImageOcrSettings | undefined;
}

export interface BlobProcessingResult {
  readonly status:
    | Extract<AttachmentExtractionStatus, "ready">
    | Extract<AttachmentExtractionStatus, "failed">;
  readonly errorCode: BlobExtractionErrorCode | null;
  readonly derivatives: readonly BlobDerivativePayload[];
}

export interface BlobProcessorRegistryDeps {
  readonly kernel: InkadeDbKernel;
  readonly commandPipeline: CommandPipeline;
  readonly logger?: ServerLogger | undefined;
  /** Injectable PDF seam for bounded-page tests (never imports `unpdf`). */
  readonly pdfExtract?: ((bytes: Uint8Array) => Promise<{
    readonly text: string[];
    readonly totalPages: number;
  }>) | undefined;
  /** Isolated subprocess PDF extraction seam (`ComputeJobRunner.extractPdf`). */
  readonly extractPdfViaRunner?: PdfViaRunnerExtractor | undefined;
  /** Network-free by default; hosts may inject a metadata/transcript seam. */
  readonly audioHook?: AudioProcessorHook | undefined;
  /** Optional custom vision/OCR seam; when absent, uses workspace AI settings. */
  readonly imageOcrHook?: ImageOcrHook | undefined;
  /** Optional SSRF/fetch test transport for workspace AI OCR requests. */
  readonly imageOcrTransport?: SafeFetchTestTransport | undefined;
  /** Bounded concurrent background OCR jobs (default 2). */
  readonly imageOcrConcurrency?: number | undefined;
}

export type AudioProcessorHook = (
  ctx: BlobProcessorContext,
) => Promise<{
  readonly transcript?: string | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
}> | {
  readonly transcript?: string | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
};

export interface BlobProcessorRegistry {
  register(processor: BlobProcessor): void;
  setTestTransport(transport: SafeFetchTestTransport): void;
  hasCustomImageOcrHook(): boolean;
  processBlob(input: ProcessBlobInput): Promise<BlobProcessingResult>;
  scheduleImageOcr(input: ScheduleImageOcrInput): void;
  scheduleSyncDocumentAttachmentFts(workspaceId: WorkspaceId, documentId: DocumentId): void;
  drainPendingJobs(): Promise<void>;
  beginShutdown(): void;
  dispose(): void;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_IMAGE_OCR_CONCURRENCY = 2;

function closedCode(error: unknown): BlobExtractionErrorCode {
  if (error instanceof BlobProcessorError) return error.code;
  if (isClosedExtractionCode(error)) return error;
  return BLOB_EXTRACTION_ERROR_CODES.byKey.ExtractionFailed;
}

function errorPayload(code: BlobExtractionErrorCode): BlobDerivativePayload {
  const payloadJson = JSON.stringify({ code });
  return {
    kind: BLOB_DERIVATIVE_KINDS.byKey.Metadata,
    payloadJson,
    byteSize: Buffer.byteLength(payloadJson, "utf8"),
    errorCode: code,
  };
}

function isDatabaseClosedError(err: unknown): boolean {
  const message = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return message.includes("closed database") || message.includes("database has closed");
}

async function withDeadline<T>(
  work: Promise<T>,
  timeoutMs: number,
  controller: AbortController,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new BlobProcessorError("EXTRACTION_TIMEOUT"));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * D6: all parsing, decoding, and OCR vision extraction happens here, strictly outside
 * `kernel.withTx`. Only the tiny derivative/FTS write crosses the transaction boundary,
 * through the shared CommandPipeline.
 */
export class DefaultBlobProcessorRegistry implements BlobProcessorRegistry {
  private readonly processors: BlobProcessor[];
  private readonly imageOcrTransport: SafeFetchTransport;
  private readonly pendingJobs = new Map<string, Promise<void>>();
  private readonly dirtyDocumentSyncs = new Set<string>();
  private readonly activeControllers = new Set<AbortController>();
  private readonly imageOcrGate: ConcurrencyGate;
  private disposing = false;

  constructor(private readonly deps: BlobProcessorRegistryDeps) {
    this.imageOcrTransport = createSafeFetchTransport(deps.imageOcrTransport);
    const configuredConcurrency = deps.imageOcrConcurrency;
    this.imageOcrGate = createConcurrencyGate(
      typeof configuredConcurrency === "number"
        ? configuredConcurrency
        : DEFAULT_IMAGE_OCR_CONCURRENCY,
    );
    const ocrExtract = createWorkspaceImageOcrExtractor({
      kernel: deps.kernel,
      transport: this.imageOcrTransport,
      logger: deps.logger,
      hook: deps.imageOcrHook,
    });
    this.processors = [
      createPdfProcessor({
        ...(deps.pdfExtract ? { extract: deps.pdfExtract } : {}),
        ...(deps.extractPdfViaRunner ? { extractViaRunner: deps.extractPdfViaRunner } : {}),
      }),
      createTextProcessor(),
      createImageProcessor({ ocrExtract }),
      createAudioProcessor(deps.audioHook),
    ];
  }

  register(processor: BlobProcessor): void {
    // Last registered wins: a host-supplied processor can intentionally replace a built-in.
    this.processors.unshift(processor);
  }

  setTestTransport(transport: SafeFetchTestTransport): void {
    applySafeFetchTransport(this.imageOcrTransport, transport);
  }

  hasCustomImageOcrHook(): boolean {
    return this.deps.imageOcrHook !== undefined;
  }

  async processBlob(input: ProcessBlobInput): Promise<BlobProcessingResult> {
    if (this.deps.kernel.tx.isInTransaction()) {
      throw new InkadeError(
        "INTERNAL_ERROR",
        "Blob processing must run outside kernel.withTx",
      );
    }
    const processor = this.processors.find((candidate) => candidate.match(input.mimeType));
    if (!processor) {
      return this.persistFailure(input, "EXTRACTION_UNSUPPORTED");
    }
    const timeoutMs = input.timeoutMs ?? processor.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const controller = new AbortController();
    this.activeControllers.add(controller);
    const ctx: BlobProcessorContext = {
      workspaceId: input.workspaceId,
      blobId: input.blobId,
      mimeType: input.mimeType,
      bytes: input.bytes,
      ...(input.imageOcrSettings !== undefined ? { imageOcrSettings: input.imageOcrSettings } : {}),
      ...(input.audioTranscript !== undefined ? { audioTranscript: input.audioTranscript } : {}),
      ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
      signal: controller.signal,
    };
    try {
      const processed = await withDeadline(
        Promise.resolve().then(() => processor.process(ctx)),
        timeoutMs,
        controller,
      );
      if (this.disposing) {
        return { status: ATTACHMENT_EXTRACTION_STATUSES.byKey.Failed, errorCode: BLOB_EXTRACTION_ERROR_CODES.byKey.ExtractionTimeout, derivatives: [] };
      }
      return await this.persistSuccess(input, processed.derivatives, processed.indexText);
    } catch (error) {
      const code = closedCode(error);
      if (this.disposing || isDatabaseClosedError(error)) {
        return { status: ATTACHMENT_EXTRACTION_STATUSES.byKey.Failed, errorCode: code, derivatives: [errorPayload(code)] };
      }
      return await this.persistFailure(input, code);
    } finally {
      this.activeControllers.delete(controller);
    }
  }

  scheduleImageOcr(input: ScheduleImageOcrInput): void {
    if (this.disposing) return;
    if (this.deps.kernel.tx.isInTransaction()) {
      this.deps.kernel.tx.onAfterCommit(() => {
        this.scheduleImageOcr(input);
      });
      return;
    }
    const jobKey = `ocr:${input.workspaceId}\u0000${input.blobId}`;
    if (this.pendingJobs.has(jobKey)) return;

    const job = (async () => {
      await Promise.resolve();
      try {
        await this.runWithImageOcrSlot(async () => {
          if (this.disposing) return;
          try {
            await this.runScheduledImageOcr(input);
          } catch (err) {
            if (!this.disposing && !isDatabaseClosedError(err)) {
              this.deps.logger?.warn(
                { err: redactErrorForLogging(err), workspaceId: input.workspaceId, blobId: input.blobId },
                "Background image OCR processing failed",
              );
            }
          }
        });
      } finally {
        this.pendingJobs.delete(jobKey);
      }
    })();

    this.pendingJobs.set(jobKey, job);
  }

  private async runWithImageOcrSlot(work: () => Promise<void>): Promise<void> {
    if (this.disposing) return;
    await this.imageOcrGate.run(async () => {
      if (this.disposing) return;
      await work();
    });
  }

  private async runScheduledImageOcr(input: ScheduleImageOcrInput): Promise<void> {
    let settings = input.imageOcrSettings;
    if (!this.deps.imageOcrHook) {
      if (settings === undefined) {
        settings = await this.deps.kernel.workspaceAuth.getAiSettingsSecret(input.workspaceId);
      }
      if (!isWorkspaceImageOcrConfigured(settings)) return;
    }
    const existing = await this.deps.kernel.blob.getAttachmentById(
      input.workspaceId,
      input.blobId,
    );
    if (!existing || existing.deletedAt !== null) return;
    if (
      existing.extractionStatus === ATTACHMENT_EXTRACTION_STATUSES.byKey.Ready &&
      decodeExtractedTextPayload(existing.extractedText)?.trim()
    ) {
      return;
    }
    const bytes = input.bytes ?? (input.loadBytes ? await input.loadBytes() : null);
    if (!bytes || bytes.byteLength === 0 || this.disposing) return;

    await this.processBlob({
      workspaceId: input.workspaceId,
      blobId: input.blobId,
      mimeType: input.mimeType,
      bytes,
      principal: input.principal,
      ...(settings !== undefined ? { imageOcrSettings: settings } : {}),
    });
  }

  scheduleSyncDocumentAttachmentFts(workspaceId: WorkspaceId, documentId: DocumentId): void {
    if (this.disposing) return;
    if (this.deps.kernel.tx.isInTransaction()) {
      this.deps.kernel.tx.onAfterCommit(() => {
        this.scheduleSyncDocumentAttachmentFts(workspaceId, documentId);
      });
      return;
    }
    const jobKey = `fts:${workspaceId}\u0000${documentId}`;
    if (this.pendingJobs.has(jobKey)) {
      this.dirtyDocumentSyncs.add(jobKey);
      return;
    }

    const job = (async () => {
      await Promise.resolve();
      try {
        let shouldRun = !this.disposing;
        while (shouldRun) {
          this.dirtyDocumentSyncs.delete(jobKey);
          try {
            await syncDocumentAttachmentFtsFromDerivatives(
              this.deps.kernel,
              workspaceId,
              documentId,
              this.deps.kernel.tx.runInTx.bind(this.deps.kernel.tx),
            );
          } catch (err) {
            if (!this.disposing && !isDatabaseClosedError(err)) {
              this.deps.logger?.warn(
                { err: redactErrorForLogging(err), workspaceId, documentId },
                "Background document attachment FTS sync failed",
              );
            }
          }
          shouldRun = !this.disposing && this.dirtyDocumentSyncs.has(jobKey);
        }
      } finally {
        this.dirtyDocumentSyncs.delete(jobKey);
        this.pendingJobs.delete(jobKey);
      }
    })();

    this.pendingJobs.set(jobKey, job);
  }

  async drainPendingJobs(): Promise<void> {
    for (;;) {
      const jobs = [...this.pendingJobs.values()];
      if (jobs.length === 0) return;
      await Promise.allSettled(jobs);
    }
  }

  beginShutdown(): void {
    this.disposing = true;
    this.imageOcrGate.dispose();
  }

  dispose(): void {
    this.disposing = true;
    this.imageOcrGate.dispose();
    for (const controller of this.activeControllers) {
      controller.abort();
    }
    this.activeControllers.clear();
    this.dirtyDocumentSyncs.clear();
  }

  private async persistFailure(
    input: ProcessBlobInput,
    code: BlobExtractionErrorCode,
  ): Promise<BlobProcessingResult> {
    const derivatives: BlobDerivativePayload[] = [errorPayload(code)];
    await this.persist(input, derivatives, undefined, code);
    return { status: ATTACHMENT_EXTRACTION_STATUSES.byKey.Failed, errorCode: code, derivatives };
  }

  private async persistSuccess(
    input: ProcessBlobInput,
    derivatives: readonly BlobDerivativePayload[],
    indexText: string | undefined,
  ): Promise<BlobProcessingResult> {
    await this.persist(input, derivatives, indexText);
    return { status: ATTACHMENT_EXTRACTION_STATUSES.byKey.Ready, errorCode: null, derivatives };
  }

  private async persist(
    input: ProcessBlobInput,
    derivatives: readonly BlobDerivativePayload[],
    indexText?: string,
    failureErrorCode?: BlobExtractionErrorCode,
  ): Promise<void> {
    if (this.disposing) return;
    await this.deps.commandPipeline.run(
      persistBlobDerivativesCommand(),
      input.principal,
      {
        workspaceId: input.workspaceId,
        blobId: input.blobId,
        derivatives,
        ...(indexText !== undefined ? { indexText } : {}),
        ...(failureErrorCode !== undefined ? { failureErrorCode } : {}),
      },
      createExecutionContext({ transport: AUDIT_TRANSPORTS.byKey.System, commandTransport: "system" }),
    );
  }
}

export function createBlobProcessorRegistry(
  deps: BlobProcessorRegistryDeps,
): BlobProcessorRegistry {
  return new DefaultBlobProcessorRegistry(deps);
}
