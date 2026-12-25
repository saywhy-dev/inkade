import { markdownToDocxBytes } from "../../lib/docx/export.ts";
import { highlightGardenCodeToHast } from "../../lib/garden-export/shiki-loader.ts";
import {
  COMPUTE_ERROR_CODES,
  COMPUTE_PROTOCOL_VERSION,
  guardDocxExportInput,
  guardExportJobRequest,
  guardGardenHighlightInput,
  parseJsonUnknown,
  readFileNoFollowUtf8,
  readPeakRssBytes,
  writeComputeErrorEnvelope,
  writeEnvelopeFdOrFallback,
  writeFileMode0600,
  type ExportJobRequest,
} from "./job-protocol.ts";

/**
 * Isolated export job entrypoint (`dist/job-export.js` or `inkade-compute export`).
 *
 * Reuses `lib/garden-export/shiki-loader.ts` and `lib/docx/export.ts`.
 * Strictly zero `unpdf`, zero `@inkade/db`, zero `hono`, and zero `@shikijs/*` imports.
 */

function decodeMediaItems(
  rawMedia: NonNullable<ReturnType<typeof guardDocxExportInput>>["media"],
): Array<{
  readonly url: string;
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly filename?: string | undefined;
}> {
  if (rawMedia === undefined) return [];
  return rawMedia.map((item) => ({
    url: item.url,
    bytes: new Uint8Array(Buffer.from(item.dataBase64, "base64")),
    mimeType: item.mimeType,
    ...(item.filename !== undefined ? { filename: item.filename } : {}),
  }));
}

async function executeExportRequest(req: ExportJobRequest): Promise<{
  readonly resultPath?: string | undefined;
  readonly summary: Readonly<Record<string, string | number | boolean | null>>;
}> {
  if (req.op === "noop") {
    return {
      summary: {
        probe: "ok",
      },
    };
  }
  if (req.op === "garden_highlight") {
    const input = guardGardenHighlightInput(parseJsonUnknown(readFileNoFollowUtf8(req.inputPath)));
    if (input === null) {
      throw new Error("Invalid garden_highlight input payload");
    }
    const hast = await highlightGardenCodeToHast(input.code, input.lang);
    writeFileMode0600(req.outputPath, JSON.stringify({ hast }));
    return {
      resultPath: req.outputPath,
      summary: {
        highlighted: hast !== null,
      },
    };
  }
  const input = guardDocxExportInput(parseJsonUnknown(readFileNoFollowUtf8(req.inputPath)));
  if (input === null) {
    throw new Error("Invalid docx export input payload");
  }
  const media = decodeMediaItems(input.media);
  const docxResult = await markdownToDocxBytes({
    markdown: input.markdown,
    ...(input.title !== undefined ? { title: input.title } : {}),
    ...(input.creator !== undefined ? { creator: input.creator } : {}),
    ...(input.createdAt !== undefined ? { createdAt: input.createdAt } : {}),
    ...(input.updatedAt !== undefined ? { updatedAt: input.updatedAt } : {}),
    ...(media.length > 0 ? { media } : {}),
  });
  writeFileMode0600(req.outputPath, docxResult.bytes);
  return {
    resultPath: req.outputPath,
    summary: {
      byteLength: docxResult.bytes.byteLength,
      mediaCount: docxResult.mediaCount,
      hyperlinkCount: docxResult.hyperlinkCount,
    },
  };
}

export async function runExportJob(args: readonly string[]): Promise<number> {
  const startedAtMs = performance.now();
  const reqPath = args[0];
  if (reqPath === undefined || reqPath.length === 0) {
    writeComputeErrorEnvelope({
      jobId: "unknown",
      kind: "export",
      op: "unknown",
      errorCode: COMPUTE_ERROR_CODES.InvalidRequest,
      errorMessage: "Missing export job request file path",
      retryable: false,
      startedAtMs,
    });
    return 2;
  }

  let jobId = "unknown";
  let op = "unknown";
  try {
    const req = guardExportJobRequest(parseJsonUnknown(readFileNoFollowUtf8(reqPath)));
    if (req === null) {
      writeComputeErrorEnvelope({
        jobId,
        kind: "export",
        op,
        errorCode: COMPUTE_ERROR_CODES.InvalidRequest,
        errorMessage: "Invalid export job request payload",
        retryable: false,
        startedAtMs,
      });
      return 2;
    }
    jobId = req.jobId;
    op = req.op;
    const outcome = await executeExportRequest(req);
    writeEnvelopeFdOrFallback({
      v: COMPUTE_PROTOCOL_VERSION,
      ok: true,
      jobId: req.jobId,
      kind: "export",
      op: req.op,
      ...(outcome.resultPath !== undefined ? { resultPath: outcome.resultPath } : {}),
      summary: outcome.summary,
      peakRssBytes: readPeakRssBytes(),
      durationMs: Math.max(0, performance.now() - startedAtMs),
    });
    return 0;
  } catch (err) {
    writeComputeErrorEnvelope({
      jobId,
      kind: "export",
      op,
      errorCode: COMPUTE_ERROR_CODES.ProcessFailed,
      errorMessage: err instanceof Error ? err.message : String(err),
      retryable: false,
      startedAtMs,
    });
    return 1;
  }
}

if (import.meta.main) {
  const exitCode = await runExportJob(process.argv.slice(2));
  process.exit(exitCode);
}
