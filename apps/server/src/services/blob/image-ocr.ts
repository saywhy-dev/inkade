import { loadAiModule } from "../../lib/ai-runtime.ts";
import {
  AI_PROVIDER_PRESETS,
  asWorkspaceId,
  ATTACHMENT_EXTRACTION_STATUSES,
  InkadeError,
  type AttachmentId,
  type AttachmentRecord,
  type WorkspaceId,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { redactErrorForLogging } from "../../lib/redact-secrets.ts";
import {
  createPinnedFetchForTransport,
  type SafeFetchTransport,
} from "../../lib/ssrf-fetch.ts";
import type { ServerLogger } from "../../logger.ts";
import type { Principal } from "../../types.ts";
import {
  createChatLanguageModel,
  isPrivateAiEndpointExplicitlyAllowed,
  validateAiEndpointUrl,
} from "../ai-provider-factory.ts";
import { decodeExtractedTextPayload } from "./derivative-commands.ts";
import { BlobProcessorError } from "./processor-errors.ts";
import {
  isAutoImageOcrMime,
  type BlobProcessorContext,
  type ImageDimensions,
  type ImageOcrExtractor,
  type WorkspaceImageOcrSettings,
} from "./processor-types.ts";

const NO_VISIBLE_TEXT_SENTINEL = "[[NO_VISIBLE_TEXT]]";

const IMAGE_FORMAT_TO_MEDIA_TYPE: Readonly<Record<ImageDimensions["format"], string>> = {
  png: "image/png",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

export type ImageOcrHook = (
  ctx: BlobProcessorContext,
  metadata: ImageDimensions,
) => Promise<string | null | undefined> | string | null | undefined;

export interface WorkspaceImageOcrDeps {
  readonly kernel: Pick<InkadeDbKernel, "tx" | "workspaceAuth">;
  readonly transport: SafeFetchTransport;
  readonly logger?: ServerLogger | undefined;
  readonly hook?: ImageOcrHook | undefined;
}

/**
 * Returns whether the workspace has an enabled AI gateway configured for vision/OCR extraction.
 * Local/unconfigured workspaces return `false` so image processing degrades gracefully to metadata-only.
 */
export function isWorkspaceImageOcrConfigured(
  settings: WorkspaceImageOcrSettings,
): boolean {
  if (!settings.enabled) return false;
  if (!settings.baseUrl.trim() || !settings.model.trim()) return false;
  if (settings.provider !== AI_PROVIDER_PRESETS.byKey.Ollama && !settings.apiKey.trim()) return false;
  return true;
}

function isAbortOrTimeoutError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === "AbortError" || err.name === "TimeoutError")
  );
}

function normalizeOcrOutputText(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === NO_VISIBLE_TEXT_SENTINEL) {
    return null;
  }
  return trimmed;
}

async function runCustomImageOcrHook(
  hook: ImageOcrHook,
  ctx: BlobProcessorContext,
  metadata: ImageDimensions,
  logger: ServerLogger | undefined,
): Promise<string | null> {
  try {
    const text = await hook(ctx, metadata);
    return typeof text === "string" ? normalizeOcrOutputText(text) : null;
  } catch (err) {
    if (err instanceof BlobProcessorError) throw err;
    if (ctx.signal?.aborted || isAbortOrTimeoutError(err)) {
      throw new BlobProcessorError("EXTRACTION_TIMEOUT");
    }
    logger?.warn(
      {
        error: redactErrorForLogging(err),
        workspaceId: ctx.workspaceId,
        blobId: ctx.blobId,
      },
      "Custom image OCR hook failed",
    );
    throw new BlobProcessorError("EXTRACTION_FAILED");
  }
}

/**
 * Creates the lock-free image OCR extractor backed by workspace AI settings (or an injected test hook).
 * External HTTP calls and SSRF validation execute strictly outside `kernel.withTx`, and failures map
 * exclusively to closed `BlobExtractionErrorCode` values with redacted diagnostics.
 */
export function createWorkspaceImageOcrExtractor(
  deps: WorkspaceImageOcrDeps,
): ImageOcrExtractor {
  return async (ctx, metadata) => {
    if (deps.kernel.tx.isInTransaction()) {
      throw new InkadeError("INTERNAL_ERROR", "Image OCR must run outside kernel.withTx");
    }
    if (ctx.signal?.aborted) {
      throw new BlobProcessorError("EXTRACTION_TIMEOUT");
    }
    if (deps.hook) {
      return runCustomImageOcrHook(deps.hook, ctx, metadata, deps.logger);
    }

    const workspaceId = asWorkspaceId(ctx.workspaceId);
    const settings =
      ctx.imageOcrSettings ??
      (await deps.kernel.workspaceAuth.getAiSettingsSecret(workspaceId));
    if (!isWorkspaceImageOcrConfigured(settings)) {
      return null;
    }
    if (ctx.signal?.aborted) {
      throw new BlobProcessorError("EXTRACTION_TIMEOUT");
    }

    const allowPrivateLoopback = isPrivateAiEndpointExplicitlyAllowed(settings.baseUrl);
    let validatedBaseUrl: string;
    try {
      validatedBaseUrl = await validateAiEndpointUrl(settings.baseUrl, {
        allowPrivateLoopback,
        resolveDns: deps.transport.resolveDns,
        allowLocalForTest: deps.transport.allowLocalForTest,
      });
    } catch (err) {
      deps.logger?.warn(
        {
          error: redactErrorForLogging(err, [settings.apiKey]),
          workspaceId: ctx.workspaceId,
          blobId: ctx.blobId,
        },
        "Image OCR endpoint failed SSRF/URL validation",
      );
      throw new BlobProcessorError("EXTRACTION_FAILED");
    }

    const model = createChatLanguageModel({
      provider: settings.provider,
      baseUrl: validatedBaseUrl,
      model: settings.model.trim(),
      apiKey: settings.apiKey,
      fetchFn: createPinnedFetchForTransport(deps.transport, {
        allowPrivateLoopback: isPrivateAiEndpointExplicitlyAllowed(validatedBaseUrl),
        rejectRedirects: true,
      }),
    });

    const mediaType = IMAGE_FORMAT_TO_MEDIA_TYPE[metadata.format];

    try {
      const { generateText } = await loadAiModule();
      const result = await generateText({
        model,
        maxRetries: 0,
        temperature: 0,
        system: [
          "You are an exact OCR transcription engine.",
          "Transcribe all visible text in the image verbatim, preserving exact error codes, identifiers, commands, numbers, and line breaks.",
          "Do NOT summarize, explain, translate, or add commentary.",
          `If there is no legible text in the image, respond with exactly: ${NO_VISIBLE_TEXT_SENTINEL}`,
        ].join(" "),
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Extract all visible text from this image." },
              { type: "file", data: ctx.bytes, mediaType },
            ],
          },
        ],
        ...(ctx.signal ? { abortSignal: ctx.signal } : {}),
      });
      return normalizeOcrOutputText(result.text);
    } catch (err) {
      if (err instanceof BlobProcessorError) throw err;
      if (ctx.signal?.aborted || isAbortOrTimeoutError(err)) {
        throw new BlobProcessorError("EXTRACTION_TIMEOUT");
      }
      deps.logger?.warn(
        {
          error: redactErrorForLogging(err, [settings.apiKey]),
          workspaceId: ctx.workspaceId,
          blobId: ctx.blobId,
        },
        "Image OCR vision extraction failed",
      );
      throw new BlobProcessorError("EXTRACTION_FAILED");
    }
  };
}

export interface AttachmentImageOcrSchedulerTarget {
  hasCustomImageOcrHook(): boolean;
  scheduleImageOcr(input: {
    readonly workspaceId: WorkspaceId;
    readonly blobId: AttachmentId;
    readonly mimeType: string;
    readonly principal: Principal;
    readonly loadBytes: () => Promise<Uint8Array | null>;
    readonly imageOcrSettings?: WorkspaceImageOcrSettings | undefined;
  }): void;
}

async function readAttachmentBytesIfLive(
  kernel: Pick<InkadeDbKernel, "blob">,
  getBytes: (storageKey: string, maxBytes: number) => Promise<Uint8Array | null>,
  logger: ServerLogger | undefined,
  workspaceId: WorkspaceId,
  attachmentId: AttachmentId,
): Promise<Uint8Array | null> {
  const attachment = await kernel.blob.getAttachmentById(workspaceId, attachmentId);
  if (!attachment || attachment.deletedAt !== null) return null;
  try {
    const bytes = await getBytes(attachment.storageKey, Math.max(attachment.byteSize, 1));
    if (bytes === null) {
      logger?.warn(
        { workspaceId, attachmentId },
        "Skipped image OCR because attachment blob is missing from the blob store",
      );
      return null;
    }
    return bytes;
  } catch (err) {
    logger?.warn(
      { err: redactErrorForLogging(err), workspaceId, attachmentId },
      "Skipped image OCR because attachment blob could not be read from the blob store",
    );
    return null;
  }
}

/**
 * Schedules asynchronous background OCR for supported image attachments when either a custom
 * OCR hook or workspace vision/OCR settings are configured, deferring execution after tx commit
 * when a CommandPipeline `ExecutionContext` is provided.
 */
export async function scheduleAttachmentImageOcrIfConfigured(input: {
  readonly kernel: Pick<InkadeDbKernel, "blob" | "workspaceAuth">;
  readonly blobProcessors?: AttachmentImageOcrSchedulerTarget | undefined;
  readonly getBytes: (storageKey: string, maxBytes: number) => Promise<Uint8Array | null>;
  readonly logger?: ServerLogger | undefined;
  readonly principal: Principal;
  readonly attachment: AttachmentRecord;
  readonly ctx?: ExecutionContext | undefined;
}): Promise<void> {
  const { blobProcessors, attachment, principal, ctx } = input;
  if (!blobProcessors || !isAutoImageOcrMime(attachment.mimeType)) return;
  if (
    attachment.extractionStatus === ATTACHMENT_EXTRACTION_STATUSES.byKey.Ready &&
    decodeExtractedTextPayload(attachment.extractedText)?.trim()
  ) {
    return;
  }
  let imageOcrSettings: WorkspaceImageOcrSettings | undefined;
  if (!blobProcessors.hasCustomImageOcrHook()) {
    const settings = await input.kernel.workspaceAuth.getAiSettingsSecret(principal.workspaceId);
    if (!isWorkspaceImageOcrConfigured(settings)) return;
    imageOcrSettings = settings;
  }
  const dispatch = (): void => {
    blobProcessors.scheduleImageOcr({
      workspaceId: principal.workspaceId,
      blobId: attachment.id,
      mimeType: attachment.mimeType,
      principal,
      ...(imageOcrSettings !== undefined ? { imageOcrSettings } : {}),
      loadBytes: () =>
        readAttachmentBytesIfLive(
          input.kernel,
          input.getBytes,
          input.logger,
          principal.workspaceId,
          attachment.id,
        ),
    });
  };
  if (ctx?.postCommit !== undefined) {
    ctx.postCommit.enqueueCleanup(`blob.image_ocr:${attachment.id}`, dispatch);
    return;
  }
  dispatch();
}
