import type { Context, Hono } from "hono";
import {
  IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES,
  importCommitInputSchema,
  importPreviewInputSchema,
  InkadeError,
} from "@inkade/core";
import { normalizeRawMultipartTags } from "@inkade/core/validators";
import {
  POST_IMPORT_COMMIT_ENDPOINT,
  POST_IMPORT_PREVIEW_ENDPOINT,
} from "@inkade/core/contracts";
import { defineCommand } from "../../application/command-contract.ts";
import type { InternalImportCommitInput, InternalImportPreviewInput } from "../../services/import/types.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { parseJsonBodyOrThrow, safeParseMultipartFields } from "../http-io.ts";
import {
  decodeHeaderMetadataValue,
  isMultipartContentType,
  isOctetStreamContentType,
  streamMultipartToTempFile,
  streamUploadToTempFile,
} from "../stream-upload.ts";
import { contractJson, parseContractJsonValue, v1Subpath } from "../contract-route.ts";
import { UPLOAD_BODY_MAX_BYTES } from "../http-body-limit.ts";

function normalizeImportJsonPayload(rawJson: unknown): unknown {
  return rawJson && typeof rawJson === "object" && !Array.isArray(rawJson)
    ? {
        ...(rawJson as Record<string, unknown>),
        format:
          (rawJson as Record<string, unknown>).format ??
          (rawJson as Record<string, unknown>).sourceType,
      }
    : rawJson;
}

function normalizeOptionalStringField(raw: unknown): unknown {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw !== "string") return raw;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readOctetStreamImportMetadata(req: Request): {
  readonly format: unknown;
  readonly filename?: unknown;
  readonly targetSpaceId?: unknown;
  readonly conflictPolicy?: unknown;
  readonly defaultTags?: unknown;
} {
  const url = new URL(req.url, "http://127.0.0.1");
  const pick = (headerName: string, queryName: string): string | undefined =>
    decodeHeaderMetadataValue(req.headers.get(headerName)) ??
    (url.searchParams.get(queryName)?.trim() || undefined);
  const rawTargetSpaceId = normalizeOptionalStringField(
    pick("x-inkade-target-space-id", "targetSpaceId"),
  );
  const rawConflictPolicy = normalizeOptionalStringField(
    pick("x-inkade-conflict-policy", "conflictPolicy"),
  );
  const defaultTags = normalizeRawMultipartTags(pick("x-inkade-default-tags", "defaultTags") ?? null);
  return {
    format: pick("x-inkade-format", "format") ?? pick("x-inkade-source-type", "sourceType"),
    ...(rawTargetSpaceId !== undefined ? { targetSpaceId: rawTargetSpaceId } : {}),
    ...(rawConflictPolicy !== undefined ? { conflictPolicy: rawConflictPolicy } : {}),
    ...(defaultTags !== undefined ? { defaultTags } : {}),
  };
}

function buildBinaryImportInput<TOut extends InternalImportPreviewInput>(
  parseSchema: (raw: unknown) => TOut,
  metadata: Record<string, unknown>,
  filename: string,
  payloadFilePath: string,
): TOut {
  // Reuse the public @inkade/core schema for metadata validation without encoding the binary
  // archive into Base64; strip the placeholder text before handing payloadFilePath to ImportService.
  const validated = parseSchema({
    ...metadata,
    filename,
    payloadText: "_",
  });
  const { payloadBase64: _ignoredBase64, payloadText: _ignoredText, ...rest } = validated;
  return {
    ...rest,
    payloadFilePath,
  } as TOut;
}

async function withParsedImportInput<TInput extends InternalImportPreviewInput, TResult>(
  c: Context<InkadeAppEnv>,
  parseMultipart: (raw: unknown) => TInput,
  parseJson: (normalizedJson: unknown) => TInput,
  handler: (input: TInput) => Promise<TResult>,
): Promise<TResult> {
  const contentType = c.req.header("content-type") ?? "";
  if (isOctetStreamContentType(contentType)) {
    const streamed = await streamUploadToTempFile(c.req.raw, {
      maxBytes: IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES,
      defaultFilename: "upload",
      defaultMimeType: "application/octet-stream",
      exceedErrorCode: "VALIDATION_ERROR",
      exceedMessage: (maxBytes, actualBytes) =>
        actualBytes !== undefined
          ? `Import file size (${actualBytes} bytes) exceeds maximum ${maxBytes} bytes`
          : `Import file size exceeds maximum ${maxBytes} bytes`,
    });
    try {
      const metadata = readOctetStreamImportMetadata(c.req.raw);
      const input = buildBinaryImportInput(
        parseMultipart,
        metadata,
        streamed.file.filename,
        streamed.file.filePath,
      );
      return await handler(input);
    } finally {
      await streamed.cleanup();
    }
  }

  // Dual-mode route: `multipart/form-data` streams binary files directly to a `0600` temp file
  // (zero Base64 round-trip); JSON payloads stay bound to the endpoint descriptor via `parseJson`.
  if (isMultipartContentType(contentType)) {
    const streamed = await streamMultipartToTempFile(c.req.raw, {
      maxBytes: IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES,
      defaultFilename: "upload",
      defaultMimeType: "application/octet-stream",
      exceedErrorCode: "VALIDATION_ERROR",
      exceedMessage: (maxBytes, actualBytes) =>
        actualBytes !== undefined
          ? `Import file size (${actualBytes} bytes) exceeds maximum ${maxBytes} bytes`
          : `Import file size exceeds maximum ${maxBytes} bytes`,
    });
    try {
      const pickField = (name: string): FormDataEntryValue | null => {
        const unexpected = streamed.fileFieldNames.get(name);
        if (unexpected !== undefined) return new File([], unexpected);
        return streamed.fields.get(name) ?? null;
      };
      const rawTargetSpaceId = normalizeOptionalStringField(pickField("targetSpaceId"));
      const rawConflictPolicy = normalizeOptionalStringField(pickField("conflictPolicy"));
      const defaultTags = normalizeRawMultipartTags(pickField("defaultTags"));
      const baseMeta = {
        format: pickField("format") ?? pickField("sourceType"),
        ...(rawTargetSpaceId !== undefined ? { targetSpaceId: rawTargetSpaceId } : {}),
        ...(rawConflictPolicy !== undefined ? { conflictPolicy: rawConflictPolicy } : {}),
        ...(defaultTags !== undefined ? { defaultTags } : {}),
      };

      if (streamed.file !== null) {
        const input = buildBinaryImportInput(
          parseMultipart,
          baseMeta,
          streamed.file.filename,
          streamed.file.filePath,
        );
        return await handler(input);
      }

      if (streamed.fileFieldNames.has("payloadText")) {
        throw new InkadeError("VALIDATION_ERROR", 'Multipart field "payloadText" must be text');
      }
      const payloadTextEntry = streamed.fields.get("payloadText");
      if (typeof payloadTextEntry === "string" && payloadTextEntry.trim()) {
        const input = parseMultipart({
          ...baseMeta,
          payloadText: payloadTextEntry,
        });
        return await handler(input);
      }

      throw new InkadeError("VALIDATION_ERROR", 'Multipart field "file" or "payloadText" is required');
    } finally {
      await streamed.cleanup();
    }
  }

  const rawJson = await parseJsonBodyOrThrow(c.req.raw, UPLOAD_BODY_MAX_BYTES);
  const input = parseJson(normalizeImportJsonPayload(rawJson));
  return await handler(input);
}

export function registerImportHubRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  // Multi-stage import runs preflight + chunked pipeline commits (`openTx: false`) so it never
  // holds an outer `BEGIN IMMEDIATE` write lock across blob/prepare stages while still sharing
  // the single CommandPipeline decision, audit, and telemetry envelope.
  const commitImportCommand = defineCommand<
    InternalImportCommitInput,
    undefined,
    Awaited<ReturnType<InkadeServices["importHub"]["commitImport"]>>
  >({
    kind: "import.commit",
    auditAction: "commit_import",
    mutating: true,
    mutatesSync: false,
    openTx: false,
    commit: ({ principal, input, execCtx }) =>
      services.importHub.commitImport(principal, input, execCtx),
  });

  router.post(v1Subpath(POST_IMPORT_PREVIEW_ENDPOINT), async (c) => {
    const preview = await withParsedImportInput(
      c,
      (raw) => safeParseMultipartFields(importPreviewInputSchema, raw, "Invalid import multipart payload"),
      (raw) =>
        parseContractJsonValue(
          POST_IMPORT_PREVIEW_ENDPOINT,
          importPreviewInputSchema,
          raw,
          "Invalid import payload",
        ),
      (input) => services.importHub.previewImport(c.get("principal"), input),
    );
    return contractJson(c, POST_IMPORT_PREVIEW_ENDPOINT, preview);
  });

  router.post(v1Subpath(POST_IMPORT_COMMIT_ENDPOINT), async (c) => {
    const result = await withParsedImportInput(
      c,
      (raw) => safeParseMultipartFields(importCommitInputSchema, raw, "Invalid import multipart payload"),
      (raw) =>
        parseContractJsonValue(
          POST_IMPORT_COMMIT_ENDPOINT,
          importCommitInputSchema,
          raw,
          "Invalid import payload",
        ),
      (parsed) =>
        services.commandPipeline.run(
          commitImportCommand,
          c.get("principal"),
          parsed,
          c.get("execCtx"),
        ),
    );
    return contractJson(c, POST_IMPORT_COMMIT_ENDPOINT, result, 201);
  });
}
