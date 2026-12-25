import { describe, expect, test } from "bun:test";
import { ATTACHMENT_EXTRACTION_STATUSES } from "@inkade/core";
import { BlobProcessorError } from "../blob/processor-errors.ts";
import { extractPdfDerivatives } from "../blob/pdf-extract.ts";
import { createAudioProcessor } from "../blob/processor-types.ts";
import { decodePdfPagesPayload } from "../pdf/page-payload.ts";
import { assertWorkerTaskResultWithinBudget, MAX_PDF_DERIVATIVE_COUNT, PDF_PAGES_PAYLOAD_MAX_BYTES, WORKER_TASK_RESULT_MAX_BYTES } from "./task-specs.ts";
import { extractPdfTaskResult } from "./task-executors-pdf.ts";
import { toPdfExtractionTaskResult } from "./task-executors.ts";

const MIB = 1024 * 1024;

function bytesOf(length: number): Uint8Array {
  return new Uint8Array(length).fill(0x25);
}

function derivativeOf(
  derivatives: readonly { readonly kind: string; readonly payloadJson: string; readonly byteSize: number }[],
  kind: string,
): { readonly kind: string; readonly payloadJson: string; readonly byteSize: number } {
  const found = derivatives.find((entry) => entry.kind === kind);
  if (!found) throw new Error(`missing derivative ${kind}`);
  return found;
}

describe("extractPdfDerivatives budgets and single encoding", () => {
  test("pdf_pages stays inside its 4 MiB budget by truncating trailing page text, never page numbers", async () => {
    const pageText = "page-body:" + "x".repeat(3 * MIB);
    const extracted = await extractPdfDerivatives(bytesOf(1024), {
      extract: () =>
        Promise.resolve({
          text: Array.from({ length: 4 }, (_, index) => `p${index + 1} ${pageText}`),
          totalPages: 4,
        }),
    });
    const pdfPages = derivativeOf(extracted.derivatives, "pdf_pages");
    expect(Buffer.byteLength(pdfPages.payloadJson, "utf8")).toBeLessThanOrEqual(
      PDF_PAGES_PAYLOAD_MAX_BYTES,
    );
    expect(pdfPages.byteSize).toBe(Buffer.byteLength(pdfPages.payloadJson, "utf8"));
    expect(extracted.derivatives).toHaveLength(3);
    expect(extracted.derivatives.length).toBeLessThanOrEqual(MAX_PDF_DERIVATIVE_COUNT);

    const decoded = decodePdfPagesPayload(pdfPages.payloadJson);
    expect(decoded).not.toBeNull();
    expect(decoded?.totalPages).toBe(4);
    expect(decoded?.pages.map((page) => page.page)).toEqual([1, 2, 3, 4]);
    expect(decoded?.pages[0]?.text.length).toBeGreaterThan(0);
    // Later pages lose their text instead of shifting page numbers or dropping the extraction.
    expect(decoded?.pages[3]?.text).toBe("");
    expect(extracted.pages.map((page) => page.page)).toEqual([1, 2, 3, 4]);
  });

  test("the serialized task result never exceeds the 8 MiB wire budget, even with escape-heavy text", async () => {
    const shapes: readonly (readonly string[])[] = [
      [ "y".repeat(6 * MIB), "z".repeat(6 * MIB) ],
      [ '"'.repeat(2 * MIB), '"'.repeat(2 * MIB), '"'.repeat(2 * MIB), '"'.repeat(2 * MIB) ],
      Array.from({ length: 8 }, () => "\\".repeat(512 * 1024)),
    ];
    for (const shape of shapes) {
      const extracted = await extractPdfDerivatives(bytesOf(512), {
        extract: () => Promise.resolve({ text: shape, totalPages: shape.length }),
      });
      const result = toPdfExtractionTaskResult(extracted);
      expect(Buffer.byteLength(JSON.stringify(result), "utf8")).toBeLessThanOrEqual(
        WORKER_TASK_RESULT_MAX_BYTES,
      );
      assertWorkerTaskResultWithinBudget("blob_extract_pdf", result);
      for (const derivative of result.derivatives) {
        expect(derivative.byteSize).toBe(Buffer.byteLength(derivative.payloadJson, "utf8"));
      }
    }
  });

  test("extracted_text keeps the single JSON.stringify encoding the API committer writes verbatim", async () => {
    const extracted = await extractPdfDerivatives(bytesOf(256), {
      extract: () => Promise.resolve({ text: ["alpha", "beta"], totalPages: 2 }),
    });
    const payload = derivativeOf(extracted.derivatives, "extracted_text");
    expect(payload.payloadJson.startsWith('"')).toBe(true);
    expect(JSON.parse(payload.payloadJson)).toBe("alpha\n\nbeta");
    expect(extracted.indexText).toBe("alpha\n\nbeta");
    expect(JSON.parse(derivativeOf(extracted.derivatives, "pdf_pages").payloadJson)).toEqual({
      totalPages: 2,
      pages: [
        { page: 1, text: "alpha" },
        { page: 2, text: "beta" },
      ],
    });
  });

  test("extracted_text truncates on a code-point boundary instead of splitting a surrogate pair", async () => {
    // The emoji straddles the 500k UTF-16-unit cap: a naive `slice(0, 500_000)` would keep only its
    // high surrogate and `JSON.stringify` would rewrite it as `\ud83d`.
    const text = `${"a".repeat(499_999)}😀b`;
    const extracted = await extractPdfDerivatives(bytesOf(256), {
      extract: () => Promise.resolve({ text: [text], totalPages: 1 }),
    });
    const payload = derivativeOf(extracted.derivatives, "extracted_text");
    const extractedText = JSON.parse(payload.payloadJson) as string;
    expect(extractedText).toHaveLength(499_999);
    const lastUnit = extractedText.charCodeAt(extractedText.length - 1);
    expect(lastUnit >= 0xd800 && lastUnit <= 0xdbff).toBe(false);
    expect(extracted.indexText).toBe(extractedText);
  });

  test("closed failure codes: empty bytes, oversized bytes, abort and extractor errors", async () => {
    const emptyBytes = await extractPdfDerivatives(new Uint8Array(0), {
      extract: () => Promise.resolve({ text: [], totalPages: 0 }),
    }).catch((err: unknown) => err);
    expect(emptyBytes).toBeInstanceOf(BlobProcessorError);

    const oversized = await extractPdfDerivatives(bytesOf(50 * MIB + 1), {
      extract: () => Promise.resolve({ text: [], totalPages: 0 }),
    }).catch((err: unknown) => err);
    expect(oversized).toMatchObject({ code: "EXTRACTION_LIMIT_EXCEEDED" });

    const aborted = await extractPdfDerivatives(bytesOf(32), {
      signal: AbortSignal.abort(),
      extract: () => Promise.resolve({ text: ["x"], totalPages: 1 }),
    }).catch((err: unknown) => err);
    expect(aborted).toMatchObject({ code: "EXTRACTION_TIMEOUT" });

    const extractorFailure = await extractPdfDerivatives(bytesOf(32), {
      extract: () => Promise.reject(new Error("pdfjs exploded: /secret/path")),
    }).catch((err: unknown) => err);
    expect(extractorFailure).toMatchObject({ code: "EXTRACTION_FAILED" });

    const tooManyPages = await extractPdfDerivatives(bytesOf(32), {
      extract: () =>
        Promise.resolve({ text: Array.from({ length: 501 }, () => "x"), totalPages: 501 }),
    }).catch((err: unknown) => err);
    expect(tooManyPages).toMatchObject({ code: "EXTRACTION_LIMIT_EXCEEDED" });
  });

  test("audio processor keeps its metadata + transcript encoding (IngestService zero regression)", async () => {
    const processor = createAudioProcessor(() => ({
      transcript: "audio transcript",
      metadata: { durationMs: 1234 },
    }));
    const result = await processor.process({
      workspaceId: "ws_audio_probe",
      blobId: "att_audio_probe",
      mimeType: "audio/mpeg",
      bytes: bytesOf(64),
    });
    expect(result.derivatives.map((entry) => entry.kind)).toEqual(["metadata", "transcript"]);
    const transcript = derivativeOf(result.derivatives, "transcript");
    expect(JSON.parse(transcript.payloadJson)).toBe("audio transcript");
    // Audio keeps its historical byteSize (`byteLength(text)`, not the encoded payload length):
    // `BlobProcessorRegistry` behavior must not change in this slice.
    expect(transcript.byteSize).toBe(Buffer.byteLength("audio transcript", "utf8"));
    expect(result.indexText).toBe("audio transcript");
    expect(ATTACHMENT_EXTRACTION_STATUSES.byKey.Ready).toBe("ready");
  });

  test("extractPdfTaskResult dynamically imports pdf-extract and returns ready task result", async () => {
    const result = await extractPdfTaskResult(bytesOf(64), {
      extract: () => Promise.resolve({ text: ["dynamic page"], totalPages: 1 }),
    });
    expect(result.status).toBe("ready");
    expect(result.indexText).toBe("dynamic page");
    expect(result.derivatives.map((entry) => entry.kind)).toEqual([
      "pdf_pages",
      "metadata",
      "extracted_text",
    ]);
  });
});
