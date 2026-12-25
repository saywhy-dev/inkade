import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asDocumentId, DEFAULT_LOCAL_EMBEDDING_DIMENSIONS } from "@inkade/core";
import { buildMinimalPdfBytes } from "../../test/harness.ts";
import { BlobProcessorError } from "../blob/processor-errors.ts";
import {
  COMPUTE_ANY_TEXT_MIN_BYTES,
  COMPUTE_STRUCTURED_PARSE_MIN_BYTES,
  ComputeJobError,
  ComputeJobRunner,
} from "./compute-job-runner.ts";
import { COMPUTE_ERROR_CODES, COMPUTE_PROTOCOL_VERSION } from "./job-protocol.ts";

const tempDirs: string[] = [];
const activeRunners: ComputeJobRunner[] = [];

function makeTempDir(prefix = "inkade-compute-mut-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeRunner(
  dataDir: string,
  overrides: Partial<ConstructorParameters<typeof ComputeJobRunner>[0]> = {},
): ComputeJobRunner {
  const runner = new ComputeJobRunner({
    dataDir,
    ...overrides,
  });
  activeRunners.push(runner);
  return runner;
}

afterEach(async () => {
  while (activeRunners.length > 0) {
    await activeRunners.pop()?.beginShutdown();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

const PROTOCOL_PATH = join(import.meta.dir, "job-protocol.ts");

function writeMockScripts(dir: string): void {
  writeFileSync(
    join(dir, "job-pdf.ts"),
    `
import { readFileSync, writeFileSync } from "node:fs";
import { writeEnvelopeFdOrFallback } from ${JSON.stringify(PROTOCOL_PATH)};
const req = JSON.parse(readFileSync(process.argv[2], "utf8"));
const mode = process.env.MUT_PDF_MODE ?? "ok";
if (mode === "blob_err") {
  writeEnvelopeFdOrFallback({
    v: ${COMPUTE_PROTOCOL_VERSION},
    ok: false,
    jobId: req.jobId,
    kind: "pdf",
    op: req.op,
    errorCode: "EXTRACTION_LIMIT_EXCEEDED",
    errorMessage: "limit exceeded",
    retryable: false,
    peakRssBytes: 1024,
    durationMs: 1,
  });
  process.exit(0);
}
if (mode === "require_mime" && req.mimeType !== "application/pdf") {
  process.exit(41);
}
if (mode === "forbid_mime" && "mimeType" in req) {
  process.exit(42);
}
writeFileSync(
  req.outputPath,
  JSON.stringify({
    status: "ready",
    derivatives: [{ kind: "metadata", payloadJson: "{}", byteSize: 2 }],
    indexText: "mock pdf text",
  }),
);
writeEnvelopeFdOrFallback({
  v: ${COMPUTE_PROTOCOL_VERSION},
  ok: true,
  jobId: req.jobId,
  kind: "pdf",
  op: req.op,
  resultPath: req.outputPath,
  peakRssBytes: 1024 * 1024,
  durationMs: 1,
});
process.exit(0);
`,
  );

  writeFileSync(
    join(dir, "job-parse.ts"),
    `
import { readFileSync, writeFileSync } from "node:fs";
import { writeEnvelopeFdOrFallback } from ${JSON.stringify(PROTOCOL_PATH)};
const req = JSON.parse(readFileSync(process.argv[2], "utf8"));
const mode = process.env.MUT_PARSE_MODE ?? "ok";
if (req.op === "parse") {
  if (mode === "invalid_payload") {
    writeFileSync(req.outputPath, JSON.stringify({ invalid: true }));
  } else {
    writeFileSync(
      req.outputPath,
      JSON.stringify({
        plainText: "mock",
        headings: [],
        inlineTags: [],
        wikiLinks: [],
        tasks: [],
        outlinePreview: null,
        wordCount: 1,
      }),
    );
  }
} else if (req.op === "tokenize_fts") {
  if (mode === "blob_err") {
    writeEnvelopeFdOrFallback({
      v: ${COMPUTE_PROTOCOL_VERSION},
      ok: false,
      jobId: req.jobId,
      kind: "parse",
      op: req.op,
      errorCode: "EXTRACTION_LIMIT_EXCEEDED",
      errorMessage: "non-pdf closed code",
      retryable: false,
      peakRssBytes: 0,
      durationMs: 1,
    });
    process.exit(0);
  }
  if (mode === "require_short_cjk" && req.includeShortCjkRuns !== true) {
    process.exit(51);
  }
  if (mode === "forbid_short_cjk" && "includeShortCjkRuns" in req) {
    process.exit(52);
  }
  writeFileSync(req.outputPath, "mock tokens");
} else if (req.op === "chunk_and_embed") {
  if (mode === "require_min_tokens" && req.minTokens !== 17) {
    process.exit(61);
  }
  const line = {
    entityType: "document",
    entityId: "doc_mut",
    scopeRootType: "document",
    scopeRootId: "doc_mut",
    trustTier: "owner_authored",
    chunkIndex: 0,
    headingPath: null,
    nodeId: null,
    tokenCount: 1,
    snippet: "s",
    contentText: "s",
    contentHash: "h",
    ...(mode === "bad_vec" ? { localVectorF32Base64: "INVALID!!!" } : {}),
  };
  writeFileSync(req.outputPath, JSON.stringify(line) + "\\n");
}
writeEnvelopeFdOrFallback({
  v: ${COMPUTE_PROTOCOL_VERSION},
  ok: true,
  jobId: req.jobId,
  kind: "parse",
  op: req.op,
  resultPath: req.outputPath,
  peakRssBytes: 1024 * 1024,
  durationMs: 1,
});
process.exit(0);
`,
  );

  writeFileSync(
    join(dir, "job-export.ts"),
    `
import { readFileSync, writeFileSync } from "node:fs";
import { writeEnvelopeFdOrFallback } from ${JSON.stringify(PROTOCOL_PATH)};
const req = JSON.parse(readFileSync(process.argv[2], "utf8"));
const mode = process.env.MUT_EXPORT_MODE ?? "ok";
if (mode === "sleep") {
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  process.exit(0);
}
if (mode === "ignore_sigterm_sleep") {
  process.on("SIGTERM", () => {});
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  process.exit(0);
}
if (req.op === "docx") {
  writeFileSync(req.outputPath, Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  writeEnvelopeFdOrFallback({
    v: ${COMPUTE_PROTOCOL_VERSION},
    ok: true,
    jobId: req.jobId,
    kind: "export",
    op: "docx",
    resultPath: req.outputPath,
    summary: { mediaCount: 3, hyperlinkCount: 7 },
    peakRssBytes: 0,
    durationMs: 1,
  });
  process.exit(0);
}
writeEnvelopeFdOrFallback({
  v: ${COMPUTE_PROTOCOL_VERSION},
  ok: true,
  jobId: req.jobId,
  kind: "export",
  op: req.op,
  summary: { probe: "ok" },
  peakRssBytes: 1024,
  durationMs: 1,
});
process.exit(0);
`,
  );
}

describe("ComputeJobRunner fast mutation hardening", () => {
  test("fallback reason tracking, overflow cap, and idempotent shutdown", async () => {
    const dir = makeTempDir();
    writeMockScripts(dir);
    const runner = makeRunner(dir, { scriptDir: dir, mode: "script" });

    runner.recordFallback("   ");
    expect(runner.getDiagnostics().outcomes.fallbacks).toBe(0);

    runner.recordFallback("other");
    for (let i = 0; i < 31; i += 1) {
      runner.recordFallback(`reason_${i}`);
    }
    expect(runner.getDiagnostics().fallbackReasons.other).toBe(1);
    expect(Object.keys(runner.getDiagnostics().fallbackReasons).length).toBe(32);

    // 32nd distinct named reason overflows into "other".
    runner.recordFallback("reason_overflow");
    const diag = runner.getDiagnostics();
    expect(diag.outcomes.fallbacks).toBe(33);
    expect(diag.fallbackReasons.other).toBe(2);
    expect(Object.keys(diag.fallbackReasons).length).toBe(32);
    expect(diag.fallbackReasons.reason_overflow).toBeUndefined();

    // Idempotent beginShutdown returns the same promise.
    const p1 = runner.beginShutdown();
    const p2 = runner.beginShutdown();
    expect(p1).toBe(p2);
    await p1;
  });

  test("timeout vs caller abort vs shutdown termination and single kill accounting", async () => {
    const dir = makeTempDir();
    writeMockScripts(dir);

    // 1. Exec timeout (script sleeps 1.5s if timeout mutant breaks, never hitting 15s runner timeout).
    const timeoutRunner = makeRunner(makeTempDir(), {
      scriptDir: dir,
      mode: "script",
      killGraceMs: 20,
      childEnvOverrides: { MUT_EXPORT_MODE: "sleep" },
    });
    const timeoutErr = await timeoutRunner.probeExportHealth({ execTimeoutMs: 80 }).catch((e: unknown) => e);
    expect(timeoutErr).toBeInstanceOf(ComputeJobError);
    expect((timeoutErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.ExecTimeout);

    // 2. Shutdown kill (abortedByCaller === false, killedByRunner === true, timedOutExec === false).
    const shutRunner = makeRunner(makeTempDir(), {
      scriptDir: dir,
      mode: "script",
      killGraceMs: 20,
      childEnvOverrides: { MUT_EXPORT_MODE: "ignore_sigterm_sleep" },
    });
    const inflight = shutRunner.probeExportHealth({ execTimeoutMs: 2_000 });
    await Bun.sleep(60);
    const [s1, s2] = [shutRunner.beginShutdown(), shutRunner.beginShutdown()];
    expect(s1).toBe(s2);
    await s1;
    const shutErr = await inflight.catch((e: unknown) => e);
    expect(shutErr).toBeInstanceOf(ComputeJobError);
    expect((shutErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.Aborted);
    expect(shutRunner.getDiagnostics().kills).toBe(1);

    // 3. Export DOCX preserves numeric mediaCount & hyperlinkCount.
    const okRunner = makeRunner(makeTempDir(), {
      scriptDir: dir,
      mode: "script",
      childEnvOverrides: { MUT_EXPORT_MODE: "ok" },
    });
    const docx = await okRunner.exportDocx({ title: "T", markdown: "# T" });
    expect(docx.mediaCount).toBe(3);
    expect(docx.hyperlinkCount).toBe(7);
  });

  test("PDF, parse, tokenize_fts, and chunk_and_embed routing & envelope guards", async () => {
    const dir = makeTempDir();
    writeMockScripts(dir);

    const pdfRunner = makeRunner(makeTempDir(), {
      scriptDir: dir,
      mode: "script",
      childEnvOverrides: { MUT_PDF_MODE: "require_mime" },
    });
    const emptyErr = await pdfRunner.extractPdf(new Uint8Array()).catch((e: unknown) => e);
    expect(emptyErr).toBeInstanceOf(BlobProcessorError);
    const okPdf = await pdfRunner.extractPdf(buildMinimalPdfBytes("ok"), {
      mimeType: "application/pdf",
    });
    expect(okPdf.status).toBe("ready");

    const pdfNoMimeRunner = makeRunner(makeTempDir(), {
      scriptDir: dir,
      mode: "script",
      childEnvOverrides: { MUT_PDF_MODE: "forbid_mime" },
    });
    expect((await pdfNoMimeRunner.extractPdf(buildMinimalPdfBytes("ok"))).status).toBe("ready");

    const pdfErrRunner = makeRunner(makeTempDir(), {
      scriptDir: dir,
      mode: "script",
      childEnvOverrides: { MUT_PDF_MODE: "blob_err" },
    });
    const pdfErr = await pdfErrRunner.extractPdf(buildMinimalPdfBytes("err")).catch((e: unknown) => e);
    expect(pdfErr).toBeInstanceOf(BlobProcessorError);
    expect((pdfErr as BlobProcessorError).code).toBe("EXTRACTION_LIMIT_EXCEEDED");

    // Parse: short markdown stays on main route; invalid payload rejected.
    const parseBadRunner = makeRunner(makeTempDir(), {
      scriptDir: dir,
      mode: "script",
      childEnvOverrides: { MUT_PARSE_MODE: "invalid_payload" },
    });
    expect((await parseBadRunner.parseDocument("# short")).plainText).toBe("short");
    const badParseErr = await parseBadRunner
      .parseDocument(`# ${"x".repeat(COMPUTE_STRUCTURED_PARSE_MIN_BYTES)}`)
      .catch((e: unknown) => e);
    expect(badParseErr).toBeInstanceOf(ComputeJobError);
    expect((badParseErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.InvalidEnvelope);

    // Tokenize: short text stays on main route; non-pdf closed code stays ProcessFailed; options forwarded.
    expect(await parseBadRunner.tokenizeForFts("hello world")).toContain("hello");
    const nonPdfErrRunner = makeRunner(makeTempDir(), {
      scriptDir: dir,
      mode: "script",
      childEnvOverrides: { MUT_PARSE_MODE: "blob_err" },
    });
    const largePlain = "a".repeat(COMPUTE_ANY_TEXT_MIN_BYTES);
    const nonPdfErr = await nonPdfErrRunner.tokenizeForFts(largePlain).catch((e: unknown) => e);
    expect(nonPdfErr).toBeInstanceOf(ComputeJobError);
    expect(nonPdfErr).not.toBeInstanceOf(BlobProcessorError);
    expect((nonPdfErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.ProcessFailed);

    const optFtsRunner = makeRunner(makeTempDir(), {
      scriptDir: dir,
      mode: "script",
      childEnvOverrides: { MUT_PARSE_MODE: "require_short_cjk" },
    });
    expect(
      await optFtsRunner.tokenizeForFts(largePlain, { includeShortCjkRuns: true }),
    ).toBe("mock tokens");

    const noOptFtsRunner = makeRunner(makeTempDir(), {
      scriptDir: dir,
      mode: "script",
      childEnvOverrides: { MUT_PARSE_MODE: "forbid_short_cjk" },
    });
    expect(await noOptFtsRunner.tokenizeForFts(largePlain)).toBe("mock tokens");

    // Chunk: exact thresholds, short main route, minTokens forwarded, embedLocal=false ignores vector base64.
    const chunkRunner = makeRunner(makeTempDir(), {
      scriptDir: dir,
      mode: "script",
      childEnvOverrides: { MUT_PARSE_MODE: "require_min_tokens" },
    });
    const baseInput = {
      entityType: "document" as const,
      entityId: asDocumentId("doc_mut"),
      scopeRootType: "document" as const,
      scopeRootId: "doc_mut",
      trustTier: "owner_authored" as const,
      title: "T",
      kind: "article" as const,
      contentMarkdown: "# small",
      tags: [],
    };
    const mainChunk = await chunkRunner.chunkAndEmbedEntity(baseInput, {
      embedLocal: false,
      dimensions: DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
    });
    expect(mainChunk.ranAsync).toBe(false);

    const prefix = "# H\n\n";
    const exactStructured = `${prefix}${"a".repeat(COMPUTE_STRUCTURED_PARSE_MIN_BYTES - prefix.length)}`;
    const asyncStructured = await chunkRunner.chunkAndEmbedEntity(
      { ...baseInput, contentMarkdown: exactStructured },
      {
        embedLocal: false,
        dimensions: DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
        chunkingOptions: { minTokens: 17 },
      },
    );
    expect(asyncStructured.ranAsync).toBe(true);

    const noVecRunner = makeRunner(makeTempDir(), {
      scriptDir: dir,
      mode: "script",
      childEnvOverrides: { MUT_PARSE_MODE: "bad_vec" },
    });
    const exactAny = "b".repeat(COMPUTE_ANY_TEXT_MIN_BYTES);
    const asyncPlain = await noVecRunner.chunkAndEmbedEntity(
      { ...baseInput, title: "", contentMarkdown: exactAny },
      { embedLocal: false, dimensions: DEFAULT_LOCAL_EMBEDDING_DIMENSIONS },
    );
    expect(asyncPlain.ranAsync).toBe(true);
    expect(asyncPlain.localVectors).toBeNull();
  });
});
