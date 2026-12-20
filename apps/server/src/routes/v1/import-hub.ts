import type { Context, Hono } from "hono";
import {
  asSpaceId,
  IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES,
  importCommitInputSchema,
  importConflictPolicySchema,
  importFormatSchema,
  importPreviewInputSchema,
  InkadeError,
  type ImportCommitInput,
} from "@inkade/core";
import {
  POST_IMPORT_COMMIT_ENDPOINT,
  POST_IMPORT_PREVIEW_ENDPOINT,
} from "@inkade/core/contracts";
import { defineCommand } from "../../application/command-contract.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  multipartTagsFieldSchema,
  parseJsonBodyOrThrow,
  readCappedFormData,
  readMultipartFile,
} from "../http-io.ts";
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

async function parseImportMultipartOrJson<T>(
  c: Context<InkadeAppEnv>,
  parseJson: (normalizedJson: unknown) => T,
) {
  const contentType = c.req.header("content-type") ?? "";
  // Dual-mode route: `multipart/form-data` validates FormData fields outside single-branch
  // `validateContractJson`; JSON payloads bind to the endpoint descriptor via `parseJson`.
  if (contentType.includes("multipart/form-data")) {
    const fd = await readCappedFormData(c, UPLOAD_BODY_MAX_BYTES);
    const rawFormat = fd.get("format") ?? fd.get("sourceType");
    const formatParsed = importFormatSchema.safeParse(rawFormat);
    if (!formatParsed.success) {
      throw new InkadeError("VALIDATION_ERROR", "Valid import format is required");
    }

    const fileEntry = fd.get("file");
    const payloadTextEntry = fd.get("payloadText");
    let payloadBase64: string | undefined;
    let payloadText: string | undefined;
    let filename: string | undefined;

    if (fileEntry instanceof Blob) {
      const file = await readMultipartFile(fd, {
        defaultFilename: "upload",
        defaultMimeType: "application/octet-stream",
      });
      if (file.bytes.byteLength > IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          `Import file size (${file.bytes.byteLength} bytes) exceeds maximum ${IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES} bytes`,
        );
      }
      payloadBase64 = Buffer.from(file.bytes).toString("base64");
      filename = file.filename;
    } else if (typeof payloadTextEntry === "string" && payloadTextEntry.trim()) {
      payloadText = payloadTextEntry;
    } else {
      throw new InkadeError("VALIDATION_ERROR", 'Multipart field "file" or "payloadText" is required');
    }

    const spaceIdRaw = fd.get("targetSpaceId");
    const conflictRaw = fd.get("conflictPolicy");
    const conflictPolicy =
      typeof conflictRaw === "string" && conflictRaw.trim()
        ? importConflictPolicySchema.parse(conflictRaw.trim())
        : "rename";
    const defaultTags = multipartTagsFieldSchema.parse(fd.get("defaultTags"));

    return importPreviewInputSchema.parse({
      format: formatParsed.data,
      ...(filename ? { filename } : {}),
      ...(payloadBase64 ? { payloadBase64 } : {}),
      ...(payloadText ? { payloadText } : {}),
      ...(typeof spaceIdRaw === "string" && spaceIdRaw.trim()
        ? { targetSpaceId: asSpaceId(spaceIdRaw.trim()) }
        : {}),
      conflictPolicy,
      ...(defaultTags ? { defaultTags } : {}),
    });
  }

  const rawJson = await parseJsonBodyOrThrow<unknown>(c.req.raw, UPLOAD_BODY_MAX_BYTES);
  return parseJson(normalizeImportJsonPayload(rawJson));
}

export function registerImportHubRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  // Multi-stage import runs preflight + chunked pipeline commits (`openTx: false`) so it never
  // holds an outer `BEGIN IMMEDIATE` write lock across blob/prepare stages while still sharing
  // the single CommandPipeline decision, audit, and telemetry envelope.
  const commitImportCommand = defineCommand<
    ImportCommitInput,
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
    const input = await parseImportMultipartOrJson(c, (raw) =>
      parseContractJsonValue(
        POST_IMPORT_PREVIEW_ENDPOINT,
        importPreviewInputSchema,
        raw,
        "Invalid import payload",
      ),
    );
    const preview = await services.importHub.previewImport(c.get("principal"), input);
    return contractJson(c, POST_IMPORT_PREVIEW_ENDPOINT, preview);
  });

  router.post(v1Subpath(POST_IMPORT_COMMIT_ENDPOINT), async (c) => {
    const parsed = await parseImportMultipartOrJson(c, (raw) =>
      parseContractJsonValue(
        POST_IMPORT_COMMIT_ENDPOINT,
        importCommitInputSchema,
        raw,
        "Invalid import payload",
      ),
    );
    const result = await services.commandPipeline.run(
      commitImportCommand,
      c.get("principal"),
      parsed,
      c.get("execCtx"),
    );
    return contractJson(c, POST_IMPORT_COMMIT_ENDPOINT, result, 201);
  });
}
