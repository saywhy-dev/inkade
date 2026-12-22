import { describe, expect, test } from "bun:test";
import {
  PDF_PAGES_PAYLOAD_MAX_BYTES,
  WORKER_TASK_RESULT_MAX_BYTES,
  WORKER_TASK_SPECS,
} from "./task-specs.ts";

const MIB = 1024 * 1024;

const pdfResultSchema = WORKER_TASK_SPECS.blob_extract_pdf.resultSchema;

function derivativeOf(
  kind: "pdf_pages" | "metadata" | "extracted_text",
  payloadJson: string,
  errorCode?: "EXTRACTION_FAILED",
): { kind: string; payloadJson: string; byteSize: number; errorCode?: string } {
  return {
    kind,
    payloadJson,
    byteSize: Buffer.byteLength(payloadJson, "utf8"),
    ...(errorCode !== undefined ? { errorCode } : {}),
  };
}

const HEALTHY_PAGES = JSON.stringify({ totalPages: 1, pages: [{ page: 1, text: "page one" }] });

describe("receiving-side blob_extract_pdf result schema", () => {
  test("accepts the healthy three-derivative result the producer emits", () => {
    const parsed = pdfResultSchema.safeParse({
      status: "ready",
      derivatives: [
        derivativeOf("pdf_pages", HEALTHY_PAGES),
        derivativeOf("metadata", JSON.stringify({ pageCount: 1, byteSize: 8, mimeType: "application/pdf" })),
        derivativeOf("extracted_text", JSON.stringify("page one")),
      ],
      indexText: "page one",
    });
    expect(parsed.success).toBe(true);
  });

  test("rejects a pdf_pages derivative above the 4 MiB payload budget", () => {
    // 5 MiB of page text: the outer 8 MiB envelope still fits, so only the inner budget can stop it.
    const oversized = JSON.stringify({
      totalPages: 1,
      pages: [{ page: 1, text: "x".repeat(5 * MIB) }],
    });
    expect(Buffer.byteLength(oversized, "utf8")).toBeGreaterThan(PDF_PAGES_PAYLOAD_MAX_BYTES);
    expect(Buffer.byteLength(oversized, "utf8")).toBeLessThan(WORKER_TASK_RESULT_MAX_BYTES);

    const parsed = pdfResultSchema.safeParse({
      status: "ready",
      derivatives: [derivativeOf("pdf_pages", oversized)],
    });
    expect(parsed.success).toBe(false);
    const messages = parsed.success ? [] : parsed.error.issues.map((issue) => issue.message);
    expect(messages.some((message) => message.includes(`${PDF_PAGES_PAYLOAD_MAX_BYTES} bytes`))).toBe(true);
  });

  test("rejects two pdf_pages derivatives even when the first one is healthy", () => {
    // Only the first entry is read by `findDerivative`/the ready-state check, while the committer
    // writes every entry: a broken duplicate would overwrite the healthy row afterwards.
    const parsed = pdfResultSchema.safeParse({
      status: "ready",
      derivatives: [
        derivativeOf("pdf_pages", HEALTHY_PAGES),
        derivativeOf("pdf_pages", "", "EXTRACTION_FAILED"),
      ],
    });
    expect(parsed.success).toBe(false);
    const issues = parsed.success ? [] : parsed.error.issues;
    expect(
      issues.some((issue) => issue.message.includes('derivative kind "pdf_pages" appears more than once')),
    ).toBe(true);
  });
});
