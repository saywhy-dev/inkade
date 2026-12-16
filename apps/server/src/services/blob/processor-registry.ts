import { InkadeError, type AttachmentId, type BlobExtractionErrorCode, type WorkspaceId } from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { CommandPipeline } from "../../application/command-pipeline.ts";
import { createExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import { persistBlobDerivativesCommand } from "./derivative-commands.ts";
import {
  BlobProcessorError,
  createAudioProcessor,
  createImageProcessor,
  createPdfProcessor,
  createTextProcessor,
  isClosedExtractionCode,
  type BlobDerivativePayload,
  type BlobProcessor,
  type BlobProcessorContext,
} from "./processor-types.ts";

export type {
  BlobProcessor,
  BlobProcessorContext,
  BlobProcessorResult,
  BlobDerivativePayload,
} from "./processor-types.ts";
export interface ProcessBlobInput {
  readonly workspaceId: WorkspaceId;
  readonly blobId: AttachmentId;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly principal: Principal;
  /** Optional audio transcript supplied by an already-completed offline transcription. */
  readonly audioTranscript?: string | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface BlobProcessingResult {
  readonly status: "ready" | "failed";
  readonly errorCode: BlobExtractionErrorCode | null;
  readonly derivatives: readonly BlobDerivativePayload[];
}

export interface BlobProcessorRegistryDeps {
  readonly kernel: InkadeDbKernel;
  readonly commandPipeline: CommandPipeline;
  /** Injectable PDF seam for bounded-page tests; production uses `unpdf`. */
  readonly pdfExtract?: ((bytes: Uint8Array) => Promise<{
    readonly text: string[];
    readonly totalPages: number;
  }>) | undefined;
  /** Network-free by default; hosts may inject a metadata/transcript seam. */
  readonly audioHook?: AudioProcessorHook | undefined;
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
  processBlob(input: ProcessBlobInput): Promise<BlobProcessingResult>;
}

const DEFAULT_TIMEOUT_MS = 15_000;

function closedCode(error: unknown): BlobExtractionErrorCode {
  if (error instanceof BlobProcessorError) return error.code;
  if (isClosedExtractionCode(error)) return error;
  return "EXTRACTION_FAILED";
}

function errorPayload(code: BlobExtractionErrorCode): BlobDerivativePayload {
  return {
    kind: "metadata",
    payloadJson: JSON.stringify({ code }),
    byteSize: Buffer.byteLength(JSON.stringify({ code }), "utf8"),
    errorCode: code,
  };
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
 * D6: all parsing and decoding happens here, strictly outside `kernel.withTx`. Only the tiny
 * derivative/FTS write crosses the transaction boundary, through the shared CommandPipeline.
 */
export class DefaultBlobProcessorRegistry implements BlobProcessorRegistry {
  private readonly processors: BlobProcessor[];

  constructor(private readonly deps: BlobProcessorRegistryDeps) {
    this.processors = [
      createPdfProcessor(deps.pdfExtract ? { extract: deps.pdfExtract } : {}),
      createTextProcessor(),
      createImageProcessor(),
      createAudioProcessor(deps.audioHook),
    ];
  }

  register(processor: BlobProcessor): void {
    // Last registered wins: a host-supplied processor can intentionally replace a built-in.
    this.processors.unshift(processor);
  }

  async processBlob(input: ProcessBlobInput): Promise<BlobProcessingResult> {
    if (this.deps.kernel.tx.isInTransaction()) {
      throw new InkadeError(
        "INTERNAL_ERROR",
        "Blob processing must run outside kernel.withTx",
      );
    }
    const processor = this.processors.find((candidate) => candidate.match(input.mimeType));
    let result: BlobProcessingResult;
    if (!processor) {
      result = await this.persistFailure(input, "EXTRACTION_UNSUPPORTED");
    } else {
      const timeoutMs = input.timeoutMs ?? processor.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const controller = new AbortController();
      const ctx: BlobProcessorContext = {
        workspaceId: input.workspaceId,
        blobId: input.blobId,
        mimeType: input.mimeType,
        bytes: input.bytes,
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
        result = await this.persistSuccess(input, processed.derivatives, processed.indexText);
      } catch (error) {
        result = await this.persistFailure(input, closedCode(error));
      }
    }
    return result;
  }

  private async persistFailure(
    input: ProcessBlobInput,
    code: BlobExtractionErrorCode,
  ): Promise<BlobProcessingResult> {
    const derivatives = [errorPayload(code)];
    await this.persist(input, derivatives);
    return { status: "failed", errorCode: code, derivatives };
  }

  private async persistSuccess(
    input: ProcessBlobInput,
    derivatives: readonly BlobDerivativePayload[],
    indexText: string | undefined,
  ): Promise<BlobProcessingResult> {
    await this.persist(input, derivatives, indexText);
    return { status: "ready", errorCode: null, derivatives };
  }

  private async persist(
    input: ProcessBlobInput,
    derivatives: readonly BlobDerivativePayload[],
    indexText?: string,
  ): Promise<void> {
    await this.deps.commandPipeline.run(
      persistBlobDerivativesCommand(),
      input.principal,
      {
        workspaceId: input.workspaceId,
        blobId: input.blobId,
        derivatives,
        ...(indexText !== undefined ? { indexText } : {}),
      },
      createExecutionContext({ transport: "system", commandTransport: "system" }),
    );
  }
}

export function createBlobProcessorRegistry(
  deps: BlobProcessorRegistryDeps,
): BlobProcessorRegistry {
  return new DefaultBlobProcessorRegistry(deps);
}
