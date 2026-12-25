import { describe, expect, test } from "bun:test";
import { MAX_PDF_BYTES } from "./blob-limits.ts";
import {
  extractPdfDerivativesWith,
  fitPdfPagesPayload,
  toPdfExtractionWireResult,
  truncateAtCodePointBoundary,
  truncateToEncodedBudget,
} from "./pdf-extract-pure.ts";
import { BlobProcessorError } from "./processor-errors.ts";

async function expectErrorCode(work: Promise<unknown>, code: string): Promise<void> {
  const err = await work.then(
    () => {
      throw new Error(`Expected rejection with code ${code}`);
    },
    (caught: unknown) => caught,
  );
  expect(err).toMatchObject({ code });
}

describe("pdf-extract-pure helpers and budgets", () => {
  test("truncateToEncodedBudget enforces zero, negative, ASCII, and UTF-8 exact boundaries", () => {
    expect(truncateToEncodedBudget("hello", 0)).toBe("");
    expect(truncateToEncodedBudget("hello", -1)).toBe("");
    expect(truncateToEncodedBudget("abc", 3)).toBe("abc");
    expect(truncateToEncodedBudget("abc", 2)).toBe("ab");
    expect(truncateToEncodedBudget("你好", 6)).toBe("你好");
    expect(truncateToEncodedBudget("你好", 5)).toBe("你");
    expect(truncateToEncodedBudget("你好", 3)).toBe("你");
    expect(truncateToEncodedBudget("你好", 2)).toBe("");
  });

  test("truncateAtCodePointBoundary preserves exact length and respects UTF-16 surrogate bounds", () => {
    // Exact length equal to maxUnits with lone high surrogate must NOT drop the unit
    expect(truncateAtCodePointBoundary("a\uD83D", 2)).toBe("a\uD83D");
    // Boundary characters around [0xD800, 0xDBFF] when truncating from longer string
    expect(truncateAtCodePointBoundary("a\uD7FFb", 2)).toBe("a\uD7FF");
    expect(truncateAtCodePointBoundary("a\uD800b", 2)).toBe("a");
    expect(truncateAtCodePointBoundary("a\uDBFFb", 2)).toBe("a");
    expect(truncateAtCodePointBoundary("a\uDC00b", 2)).toBe("a\uDC00");
    // Valid emoji surrogate pair "a😀" (3 UTF-16 units)
    expect(truncateAtCodePointBoundary("a\uD83D\uDE00", 2)).toBe("a");
    expect(truncateAtCodePointBoundary("a\uD83D\uDE00", 3)).toBe("a\uD83D\uDE00");
  });

  test("fitPdfPagesPayload enforces exact skeleton budget, exact remaining fit, and tail blanking", () => {
    const skeleton = JSON.stringify({
      totalPages: 2,
      pages: [
        { page: 1, text: "" },
        { page: 2, text: "" },
      ],
    });
    const skeletonBytes = Buffer.byteLength(skeleton, "utf8");

    // skeletonBytes === budgetBytes passes with empty strings
    const exactEmpty = fitPdfPagesPayload(
      2,
      [
        { page: 1, text: "abc" },
        { page: 2, text: "def" },
      ],
      skeletonBytes,
    );
    expect(exactEmpty.pages).toEqual([
      { page: 1, text: "" },
      { page: 2, text: "" },
    ]);

    // skeletonBytes > budgetBytes throws EXTRACTION_LIMIT_EXCEEDED
    expect(() =>
      fitPdfPagesPayload(2, [{ page: 1, text: "" }, { page: 2, text: "" }], skeletonBytes - 1),
    ).toThrow(BlobProcessorError);

    // Exact remaining budget fit keeps page 1 intact and blanks page 2
    const exactFit = fitPdfPagesPayload(
      2,
      [
        { page: 1, text: "12345" },
        { page: 2, text: "67890" },
      ],
      skeletonBytes + 5,
    );
    expect(exactFit.pages).toEqual([
      { page: 1, text: "12345" },
      { page: 2, text: "" },
    ]);

    // Partial truncation stops and clears all subsequent pages
    const skeleton3Bytes = Buffer.byteLength(
      JSON.stringify({
        totalPages: 3,
        pages: [
          { page: 1, text: "" },
          { page: 2, text: "" },
          { page: 3, text: "" },
        ],
      }),
      "utf8",
    );
    const partial = fitPdfPagesPayload(
      3,
      [
        { page: 1, text: "123" },
        { page: 2, text: "456789" },
        { page: 3, text: "tail" },
      ],
      skeleton3Bytes + 6,
    );
    expect(partial.pages[0]?.text).toBe("123");
    expect(partial.pages[1]?.text.length).toBeGreaterThan(0);
    expect(partial.pages[1]?.text.length).toBeLessThan(6);
    expect(partial.pages[2]?.text).toBe("");
  });

  test("extractPdfDerivativesWith handles byte caps, signals, errors, page caps, and wire omission", async () => {
    const sample = new Uint8Array([1]);

    // Byte length boundaries: 0 rejected, 1 accepted, MAX_PDF_BYTES accepted, MAX_PDF_BYTES + 1 rejected
    await expectErrorCode(
      extractPdfDerivativesWith(new Uint8Array(0), () => Promise.resolve({ text: [], totalPages: 0 })),
      "EXTRACTION_LIMIT_EXCEEDED",
    );
    const maxExact = await extractPdfDerivativesWith(
      { byteLength: MAX_PDF_BYTES } as unknown as Uint8Array,
      () => Promise.resolve({ text: ["ok"], totalPages: 1 }),
    );
    expect(maxExact.indexText).toBe("ok");
    await expectErrorCode(
      extractPdfDerivativesWith(
        { byteLength: MAX_PDF_BYTES + 1 } as unknown as Uint8Array,
        () => Promise.resolve({ text: ["ok"], totalPages: 1 }),
      ),
      "EXTRACTION_LIMIT_EXCEEDED",
    );

    // Pre-aborted and mid-extraction abort signals
    const preAbort = new AbortController();
    preAbort.abort();
    await expectErrorCode(
      extractPdfDerivativesWith(sample, () => Promise.resolve({ text: ["a"], totalPages: 1 }), {
        signal: preAbort.signal,
      }),
      "EXTRACTION_TIMEOUT",
    );
    const midAbort = new AbortController();
    await expectErrorCode(
      extractPdfDerivativesWith(sample, () => {
        midAbort.abort();
        return Promise.resolve({ text: ["a"], totalPages: 1 });
      }, { signal: midAbort.signal }),
      "EXTRACTION_TIMEOUT",
    );

    // Error mapping: BlobProcessorError passes through; plain Error wraps to EXTRACTION_FAILED
    await expectErrorCode(
      extractPdfDerivativesWith(sample, () => Promise.reject(new BlobProcessorError("EXTRACTION_TIMEOUT"))),
      "EXTRACTION_TIMEOUT",
    );
    await expectErrorCode(
      extractPdfDerivativesWith(sample, () => Promise.reject(new Error("unpdf crash"))),
      "EXTRACTION_FAILED",
    );

    // Page caps: 500 allowed, totalPages=501 rejected, text.length=501 with totalPages=1 rejected
    const p500 = await extractPdfDerivativesWith(sample, () =>
      Promise.resolve({ text: Array.from({ length: 500 }, (_, i) => `p${i}`), totalPages: 500 }),
    );
    expect(p500.totalPages).toBe(500);
    await expectErrorCode(
      extractPdfDerivativesWith(sample, () => Promise.resolve({ text: ["x"], totalPages: 501 })),
      "EXTRACTION_LIMIT_EXCEEDED",
    );
    await expectErrorCode(
      extractPdfDerivativesWith(sample, () =>
        Promise.resolve({ text: Array.from({ length: 501 }, () => "x"), totalPages: 1 }),
      ),
      "EXTRACTION_LIMIT_EXCEEDED",
    );

    // Empty/whitespace filtering and wire result indexText omission
    const filtered = await extractPdfDerivativesWith(
      sample,
      () => Promise.resolve({ text: ["a", "   ", "b"], totalPages: 3 }),
      { mimeType: "application/x-pdf" },
    );
    expect(filtered.indexText).toBe("a\n\nb");
    expect(toPdfExtractionWireResult(filtered).indexText).toBe("a\n\nb");
    expect(JSON.parse(filtered.derivatives.find((d) => d.kind === "metadata")!.payloadJson)).toEqual({
      pageCount: 3,
      byteSize: 1,
      mimeType: "application/x-pdf",
    });

    const blank = await extractPdfDerivativesWith(sample, () =>
      Promise.resolve({ text: ["   "], totalPages: 1 }),
    );
    expect(blank.indexText).toBeUndefined();
    expect("indexText" in toPdfExtractionWireResult(blank)).toBe(false);
    expect(JSON.parse(blank.derivatives.find((d) => d.kind === "metadata")!.payloadJson)).toEqual({
      pageCount: 1,
      byteSize: 1,
      mimeType: "application/pdf",
    });
  });

  test("extractPdfDerivativesWith shrinks pagesBudget when JSON-escaped text exceeds 8 MiB wire budget", async () => {
    const sample = new Uint8Array([1]);
    // Each \u0001 expands to 6 bytes in JSON; 500k units -> ~3 MiB each for extracted_text & indexText.
    // Combined with a ~4 MiB pdf_pages payload, initial wireBytes > 8 MiB so pagesBudget halves.
    const esc = "\u0001".repeat(500_000);
    const result = await extractPdfDerivativesWith(sample, () =>
      Promise.resolve({ text: [esc, esc], totalPages: 2 }),
    );
    const wireJson = JSON.stringify(toPdfExtractionWireResult(result));
    expect(Buffer.byteLength(wireJson, "utf8")).toBeLessThanOrEqual(8 * 1024 * 1024);
    expect(result.pages[0]?.text.length).toBeGreaterThan(0);
    expect(result.pages[1]?.text).toBe("");
  });
});
