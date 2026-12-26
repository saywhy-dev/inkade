import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import {
  chunkEntityContent,
  computeUtf8ByteLength,
  parseDocumentOnce,
  tokenizeForFtsIndex,
} from "@inkade/core/compute-lite";
import {
  asDocumentId,
  asOutlineNodeId,
  asUserId,
  DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
  isPermanentSyncRejectionCode,
  type SyncMutationOp,
} from "@inkade/core";
import { computeLocalTextEmbedding } from "../../lib/rag.ts";
import { BlobProcessorError } from "../blob/processor-errors.ts";
import { mapMutationErrorToRejectedResult } from "../sync/sync-push-aliases.ts";
import { buildMinimalPdfBytes, createTestApp } from "../../test/harness.ts";
import {
  buildCleanChildEnv,
  BUN_JSC_STRIPPED_VARS,
  classifyFtsComputeRoute,
  classifyTextComputeRoute,
  COMPUTE_ANY_TEXT_MIN_BYTES,
  COMPUTE_STRUCTURED_PARSE_MIN_BYTES,
  ComputeJobError,
  ComputeJobRunner,
  mapComputeJobError,
  resolveComputeInvocation,
} from "./compute-job-runner.ts";
import { runComputeJobCli } from "./job-entry.ts";
import {
  guardComputeJobEnvelope,
  guardExportJobRequest,
  guardParseJobRequest,
  guardPdfJobRequest,
  parseLinuxVmHwmBytes,
  readEnvelopeFromFile,
  COMPUTE_ERROR_CODES,
  COMPUTE_PROTOCOL_VERSION,
} from "./job-protocol.ts";
import { parseJsonlFileStream, removeStagingJobDirSafe } from "./compute-staging.ts";

const tempDirs: string[] = [];
const activeRunners: ComputeJobRunner[] = [];

function makeTempDir(prefix = "inkade-compute-test-"): string {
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

async function readLogLines(logPath: string): Promise<string[]> {
  if (!existsSync(logPath)) return [];
  return (await Bun.file(logPath).text())
    .split("\n")
    .filter((line) => line.length > 0);
}

async function waitForLogLines(
  logPath: string,
  predicate: (lines: readonly string[]) => boolean,
  timeoutMs = 5_000,
): Promise<string[]> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const lines = await readLogLines(logPath);
    if (predicate(lines)) return lines;
    await Bun.sleep(5);
  }
  throw new Error(`Timed out waiting for log events in ${logPath}`);
}

function buildLargeStructuredMarkdown(): string {
  return [
    "# Priority Probe",
    "",
    ...Array.from(
      { length: 1600 },
      (_, idx) => `## Section ${idx}\n\nParagraph ${idx} ${"x".repeat(80)}\n`,
    ),
  ].join("\n");
}

function writeParseProbeScript(dir: string): void {
  const realParsePath = join(import.meta.dir, "job-parse.ts");
  writeFileSync(
    join(dir, "job-parse.ts"),
    `
import { appendFileSync, readFileSync } from "node:fs";
const req = JSON.parse(readFileSync(process.argv[2], "utf8"));
const logPath = process.env.COMPUTE_TEST_EVENT_LOG;
const log = (line) => { if (logPath) appendFileSync(logPath, line + "\\n"); };
log("start:" + req.op + ":" + req.jobId);
if (req.op === "tokenize_fts") {
  const delayMs = Number(process.env.COMPUTE_TEST_TOKENIZE_DELAY_MS ?? "0");
  if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
}
const { runParseJob } = await import(${JSON.stringify(realParsePath)});
const code = await runParseJob(process.argv.slice(2));
log("end:" + req.op + ":" + req.jobId);
process.exit(code);
`,
  );
}

describe("UTF-8 byte threshold routing (multi-byte CJK safe)", () => {
  test("classifies multi-byte CJK strictly by computeUtf8ByteLength, never .length", () => {
    // 50,000 CJK characters = 50,000 UTF-16 units (< 128 KiB), but 150,000 UTF-8 bytes (>= 128 KiB).
    const cjkStructured = `# ${"中".repeat(50_000)}`;
    expect(cjkStructured.length).toBeLessThan(COMPUTE_STRUCTURED_PARSE_MIN_BYTES);
    expect(computeUtf8ByteLength(cjkStructured)).toBeGreaterThanOrEqual(
      COMPUTE_STRUCTURED_PARSE_MIN_BYTES,
    );
    expect(classifyTextComputeRoute(cjkStructured)).toBe("subprocess");

    // Plain prose above 65_536 UTF-16 chars and between 128 KiB and 2 MiB UTF-8 stays on main thread.
    const plainMid = "中".repeat(70_000);
    expect(computeUtf8ByteLength(plainMid)).toBeGreaterThanOrEqual(
      COMPUTE_STRUCTURED_PARSE_MIN_BYTES,
    );
    expect(computeUtf8ByteLength(plainMid)).toBeLessThan(COMPUTE_ANY_TEXT_MIN_BYTES);
    expect(classifyTextComputeRoute(plainMid)).toBe("main");
    expect(classifyFtsComputeRoute(plainMid)).toBe("main");

    // 700,000 CJK characters = 700,000 UTF-16 units (< 2 MiB), but 2,100,000 UTF-8 bytes (>= 2 MiB).
    const cjkOver2MiB = "汉".repeat(700_000);
    expect(cjkOver2MiB.length).toBeLessThan(COMPUTE_ANY_TEXT_MIN_BYTES);
    expect(computeUtf8ByteLength(cjkOver2MiB)).toBeGreaterThanOrEqual(COMPUTE_ANY_TEXT_MIN_BYTES);
    expect(classifyTextComputeRoute(cjkOver2MiB)).toBe("subprocess");
    expect(classifyFtsComputeRoute(cjkOver2MiB)).toBe("subprocess");
  });
});

describe("protocol runtime guards and environment sanitization", () => {
  test("pure TS guards accept valid payloads and reject malformed ones", () => {
    expect(
      guardPdfJobRequest({
        v: COMPUTE_PROTOCOL_VERSION,
        kind: "pdf",
        op: "extract",
        jobId: "j1",
        inputPath: "/a",
        outputPath: "/b",
      }),
    ).not.toBeNull();
    expect(guardPdfJobRequest({ v: 99, kind: "pdf", op: "extract" })).toBeNull();
    expect(
      guardParseJobRequest({
        v: COMPUTE_PROTOCOL_VERSION,
        kind: "parse",
        op: "chunk_and_embed",
        jobId: "j2",
        inputPath: "/a",
        outputPath: "/b",
        embedLocal: "yes",
        dimensions: 128,
      }),
    ).toBeNull();
    expect(
      guardExportJobRequest({
        v: COMPUTE_PROTOCOL_VERSION,
        kind: "export",
        op: "noop",
        jobId: "j3",
      }),
    ).not.toBeNull();
    expect(
      guardComputeJobEnvelope({
        v: COMPUTE_PROTOCOL_VERSION,
        ok: true,
        jobId: "j3",
        kind: "export",
        op: "noop",
        peakRssBytes: 1024,
        durationMs: 12,
      }),
    ).not.toBeNull();
    expect(
      guardComputeJobEnvelope({
        v: COMPUTE_PROTOCOL_VERSION,
        ok: false,
        jobId: "j3",
        kind: "export",
        op: "noop",
        errorCode: "X",
        errorMessage: "boom",
        retryable: "nope",
        peakRssBytes: 0,
        durationMs: 0,
      }),
    ).toBeNull();
  });

  test("buildCleanChildEnv strips BUN_JSC_* flags and secret env vars", () => {
    const dirtyEnv: Record<string, string> = {
      PATH: "/usr/bin",
      INKADE_WORKER_SECRET: "super-secret",
      OPENAI_API_KEY: "sk-secret",
      BUN_JSC_useDFGJIT: "0",
      BUN_JSC_useFTLJIT: "0",
      BUN_JSC_useJIT: "0",
    };
    const cleaned = buildCleanChildEnv(dirtyEnv, {
      BUN_JSC_useDFGJIT: "0",
      CUSTOM_TEST_FLAG: "ok",
    });
    for (const key of BUN_JSC_STRIPPED_VARS) {
      expect(cleaned[key]).toBeUndefined();
    }
    expect(cleaned.INKADE_WORKER_SECRET).toBeUndefined();
    expect(cleaned.OPENAI_API_KEY).toBeUndefined();
    expect(cleaned.PATH).toBe("/usr/bin");
    expect(cleaned.CUSTOM_TEST_FLAG).toBe("ok");
  });

  test("resolveComputeInvocation supports Docker script mode and single-binary --compute-job self invocation", () => {
    const dir = makeTempDir("inkade-compute-inv-");
    const scriptPath = join(dir, "job-pdf.js");
    writeFileSync(scriptPath, "");
    const scriptInv = resolveComputeInvocation("pdf", "/tmp/req.json", {
      mode: "script",
      scriptDir: dir,
      execPath: "/usr/bin/bun",
    });
    expect(scriptInv.mode).toBe("script");
    expect(scriptInv.command).toEqual(["/usr/bin/bun", scriptPath, "/tmp/req.json"]);

    const binPath = join(dir, "inkade-sidecar");
    writeFileSync(binPath, "");
    const binInv = resolveComputeInvocation("parse", "/tmp/req.json", {
      mode: "binary",
      computeBinaryPath: binPath,
    });
    expect(binInv.mode).toBe("binary");
    expect(binInv.command).toEqual([binPath, "--compute-job", "parse", "/tmp/req.json"]);

    const autoBinInv = resolveComputeInvocation("export", "/tmp/req.json", {
      mode: "auto",
      computeBinaryPath: binPath,
    });
    expect(autoBinInv.mode).toBe("binary");
    expect(autoBinInv.command).toEqual([binPath, "--compute-job", "export", "/tmp/req.json"]);

    // Compiled single binary (/$bunfs/ and /~BUN/) self-invokes via --compute-job.
    const tripleDir = makeTempDir("inkade-compute-triple-");
    const tripleExec = join(tripleDir, "inkade-sidecar-aarch64-apple-darwin");
    const tripleInv = resolveComputeInvocation("parse", "/tmp/req.json", {
      mode: "auto",
      execPath: tripleExec,
      moduleUrl: "file:///$bunfs/root/index.js",
      platform: "darwin",
    });
    expect(tripleInv.mode).toBe("binary");
    expect(tripleInv.entrypoint).toBe(tripleExec);
    expect(tripleInv.command).toEqual([tripleExec, "--compute-job", "parse", "/tmp/req.json"]);

    const winDir = makeTempDir("inkade-compute-win-");
    const winExec = join(winDir, "inkade-sidecar-x86_64-pc-windows-msvc.exe");
    const winInv = resolveComputeInvocation("pdf", "/tmp/req.json", {
      mode: "auto",
      execPath: winExec,
      moduleUrl: "file:///~BUN/root/index.js",
      platform: "win32",
    });
    expect(winInv.mode).toBe("binary");
    expect(winInv.entrypoint).toBe(winExec);
    expect(winInv.command).toEqual([winExec, "--compute-job", "pdf", "/tmp/req.json"]);

    // Missing script entrypoint outside compiled mode reports Unavailable.
    const emptyDir = makeTempDir("inkade-compute-missing-");
    let unavailableErr: unknown = null;
    try {
      resolveComputeInvocation("export", "/tmp/req.json", {
        mode: "script",
        scriptDir: emptyDir,
        moduleDir: emptyDir,
      });
    } catch (err) {
      unavailableErr = err;
    }
    expect(unavailableErr).toBeInstanceOf(ComputeJobError);
    expect((unavailableErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.Unavailable);
    expect((unavailableErr as ComputeJobError).message).toContain("No compute entrypoint found");
  });

  test("parseSummary skips prototype-pollution keys and parseLinuxVmHwmBytes reads VmHWM in KiB", () => {
    const rawEnvelope = JSON.parse(
      '{"v":1,"ok":true,"jobId":"j-proto","kind":"export","op":"noop","summary":{"ok":true,"__proto__":{"polluted":true},"constructor":"bad","prototype":"bad"},"peakRssBytes":1024,"durationMs":1}',
    ) as unknown;
    const parsed = guardComputeJobEnvelope(rawEnvelope);
    expect(parsed).not.toBeNull();
    if (parsed && parsed.ok && parsed.summary) {
      expect(parsed.summary.ok).toBe(true);
      expect(Object.hasOwn(parsed.summary, "__proto__")).toBe(false);
      expect(Object.hasOwn(parsed.summary, "constructor")).toBe(false);
      expect(Object.hasOwn(parsed.summary, "prototype")).toBe(false);
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    }

    const statusSample = "Name:\tbun\nVmPeak:\t99999 kB\nVmHWM:\t49152 kB\nVmRSS:\t20480 kB\n";
    expect(parseLinuxVmHwmBytes(statusSample)).toBe(49152 * 1024);
    expect(parseLinuxVmHwmBytes("Name:\tbun\nVmRSS:\t20480 kB\n")).toBeNull();
  });
});

describe("ComputeJobRunner real subprocess execution", () => {
  test("extractPdf runs job-pdf in a subprocess with fd:3 isolation from stdout noise", async () => {
    const dataDir = makeTempDir("inkade-compute-pdf-");
    const runner = makeRunner(dataDir);
    const pdfBytes = buildMinimalPdfBytes(["Compute PDF page alpha", "Compute PDF page beta"]);
    const result = await runner.extractPdf(pdfBytes, { mimeType: "application/pdf" });
    expect(result.status).toBe("ready");
    expect(result.indexText).toContain("Compute PDF page alpha");
    expect(result.indexText).toContain("Compute PDF page beta");
    expect(result.derivatives.map((d) => d.kind)).toEqual([
      "pdf_pages",
      "metadata",
      "extracted_text",
    ]);
    expect(runner.getDiagnostics().last5PeaksMb.length).toBeGreaterThanOrEqual(1);

    // Also prove fd:3 envelope survives arbitrary stdout noise.
    const noisyDir = makeTempDir("inkade-compute-noise-");
    const realPdfJobPath = join(import.meta.dir, "job-pdf.ts");
    const noisyScript = join(noisyDir, "job-pdf.ts");
    writeFileSync(
      noisyScript,
      `
process.stdout.write("Warning: Indexing all PDF objects\\n");
process.stdout.write("NOT VALID JSON AT ALL {{{\\n");
const { runPdfJob } = await import(${JSON.stringify(realPdfJobPath)});
const code = await runPdfJob(process.argv.slice(2));
process.exit(code);
`,
    );
    const noisyRunner = makeRunner(noisyDir, { scriptDir: noisyDir, mode: "script" });
    const noisyResult = await noisyRunner.extractPdf(pdfBytes);
    expect(noisyResult.status).toBe("ready");
    expect(noisyResult.indexText).toContain("Compute PDF page alpha");
  });

  test("job-parse runs parse, tokenize_fts, and streaming JSONL chunk_and_embed matching lib/rag.ts", async () => {
    const dataDir = makeTempDir("inkade-compute-parse-");
    const runner = makeRunner(dataDir);

    const structuredMd = [
      "# Heading Alpha",
      "",
      "Intro #perf [[Target Note|Alias]].",
      "",
      ...Array.from(
        { length: 2400 },
        (_, idx) => `## Section ${idx}\n\nParagraph ${idx} 中文内容 ${"x".repeat(48)}\n`,
      ),
    ].join("\n");
    expect(computeUtf8ByteLength(structuredMd)).toBeGreaterThanOrEqual(
      COMPUTE_STRUCTURED_PARSE_MIN_BYTES,
    );
    const parsed = await runner.parseDocument(structuredMd);
    expect(parsed).toEqual(parseDocumentOnce(structuredMd));

    // > 2 MiB UTF-8 text via CJK characters whose UTF-16 `.length` is still < 2 MiB.
    const largeFtsText = `alpha beta 检索关键词 ${"中".repeat(700_000)} tail_marker_ok`;
    expect(largeFtsText.length).toBeLessThan(COMPUTE_ANY_TEXT_MIN_BYTES);
    expect(computeUtf8ByteLength(largeFtsText)).toBeGreaterThanOrEqual(COMPUTE_ANY_TEXT_MIN_BYTES);
    const tokenized = await runner.tokenizeForFts(largeFtsText);
    expect(tokenized).toBe(tokenizeForFtsIndex(largeFtsText));

    const chunkInput = {
      entityType: "document" as const,
      entityId: asDocumentId("doc_compute_chunk"),
      scopeRootType: "document" as const,
      scopeRootId: "doc_compute_chunk",
      trustTier: "owner_authored" as const,
      title: "Chunk Test",
      kind: "article" as const,
      contentMarkdown: structuredMd,
      tags: ["compute"],
    };
    const chunked = await runner.chunkAndEmbedEntity(chunkInput, {
      embedLocal: true,
      dimensions: DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
    });
    expect(chunked.ranAsync).toBe(true);
    const expectedDrafts = chunkEntityContent(chunkInput, { tokenCounter: "estimate" });
    expect(chunked.drafts.length).toBe(expectedDrafts.length);
    expect(chunked.drafts[0]?.contentHash).toBe(expectedDrafts[0]?.contentHash);
    expect(chunked.localVectors).not.toBeNull();
    expect(chunked.localVectors).toHaveLength(expectedDrafts.length);

    const expectedVec = new Float32Array(
      computeLocalTextEmbedding(expectedDrafts[0]?.contentText ?? "", DEFAULT_LOCAL_EMBEDDING_DIMENSIONS),
    );
    expect(Array.from(chunked.localVectors?.[0] ?? [])).toEqual(Array.from(expectedVec));
  });

  test("job-parse maps unsegmentable over-limit markdown to retryable COMPUTE_RESOURCE_LIMIT", async () => {
    const dataDir = makeTempDir("inkade-compute-resource-limit-");
    const runner = makeRunner(dataDir);
    const unclosedPre = `<pre>\n${"hidden prose line\n".repeat(Math.ceil((600 * 1024) / 18))}`;
    expect(computeUtf8ByteLength(unclosedPre)).toBeGreaterThan(512 * 1024);
    const parseErr = await runner.parseDocument(unclosedPre).catch((e: unknown) => e);
    expect(parseErr).toBeInstanceOf(ComputeJobError);
    expect((parseErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.ResourceLimit);
    expect((parseErr as ComputeJobError).retryable).toBe(true);
    expect((parseErr as ComputeJobError).message).toContain("Unbounded Markdown parse required");

    const envRunner = makeRunner(makeTempDir("inkade-compute-resource-limit-env-"), {
      childEnvOverrides: { INKADE_MAX_UNBOUNDED_MARKDOWN_BYTES: String(64 * 1024) },
    });
    const smallerUnclosed = `<pre>\n${"hidden prose line\n".repeat(Math.ceil((140 * 1024) / 18))}`;
    expect(computeUtf8ByteLength(smallerUnclosed)).toBeGreaterThan(64 * 1024);
    expect(computeUtf8ByteLength(smallerUnclosed)).toBeLessThan(512 * 1024);
    const envErr = await envRunner.parseDocument(smallerUnclosed).catch((e: unknown) => e);
    expect(envErr).toBeInstanceOf(ComputeJobError);
    expect((envErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.ResourceLimit);
    expect((envErr as ComputeJobError).retryable).toBe(true);

    const chunkErr = await envRunner.chunkAndEmbedEntity({
      entityType: "document",
      entityId: asDocumentId("doc_resource_limit"),
      scopeRootType: "document",
      scopeRootId: "doc_resource_limit",
      trustTier: "owner_authored",
      title: "Resource Limit",
      kind: "article",
      contentMarkdown: smallerUnclosed,
    }, { embedLocal: false, dimensions: 0 }).catch((e: unknown) => e);
    expect(chunkErr).toBeInstanceOf(ComputeJobError);
    expect((chunkErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.ResourceLimit);
    expect((chunkErr as ComputeJobError).retryable).toBe(true);

    const oversizedChunkErr = await envRunner.chunkAndEmbedEntity({
      entityType: "document",
      entityId: asDocumentId("doc_chunk_single_limit"),
      scopeRootType: "document",
      scopeRootId: "doc_chunk_single_limit",
      trustTier: "owner_authored",
      title: "Single Chunk Limit",
      kind: "article",
      contentMarkdown: `${"Paragraph filler.\n\n".repeat(4_000)}<pre>\n${"x".repeat(80 * 1024)}\n</pre>\n\n${"Tail filler.\n\n".repeat(4_000)}`,
    }, { embedLocal: false, dimensions: 0 }).catch((e: unknown) => e);
    expect(oversizedChunkErr).toBeInstanceOf(ComputeJobError);
    expect((oversizedChunkErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.ResourceLimit);
    expect((oversizedChunkErr as ComputeJobError).message).toContain("chunk-exceeds-unbounded-limit");

    const nowIso = "2026-12-25T00:00:00.000Z";
    const oversizedOutlineErr = await envRunner.chunkAndEmbedEntity({
      entityType: "document",
      entityId: asDocumentId("doc_outline_limit"),
      scopeRootType: "document",
      scopeRootId: "doc_outline_limit",
      trustTier: "owner_authored",
      title: "Outline Limit",
      kind: "outline",
      contentMarkdown: "",
      outlineNodes: [{
        id: asOutlineNodeId("on_big"),
        documentId: asDocumentId("doc_outline_limit"),
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "n".repeat(140 * 1024),
        contentText: "n".repeat(140 * 1024),
        noteMarkdown: "",
        noteText: "",
        checked: null,
        collapsed: false,
        authorType: "human",
        authorId: asUserId("usr_1"),
        sourceBindingId: null,
        mirrorOfNodeId: null,
        mirrorCount: null,
        rolledOverToDocId: null,
        embeddedEntity: null,
        createdAt: nowIso,
        updatedAt: nowIso,
        deletedAt: null,
      }],
    }, { embedLocal: false, dimensions: 0 }).catch((e: unknown) => e);
    expect(oversizedOutlineErr).toBeInstanceOf(ComputeJobError);
    expect((oversizedOutlineErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.ResourceLimit);
    expect((oversizedOutlineErr as ComputeJobError).message).toContain("outline-node-exceeds-unbounded-limit");

    const plainText = "b".repeat(140 * 1024);
    const ignoredContentTextResult = await envRunner.chunkAndEmbedEntity({
      entityType: "document",
      entityId: asDocumentId("doc_content_text_unused"),
      scopeRootType: "document",
      scopeRootId: "doc_content_text_unused",
      trustTier: "owner_authored",
      title: "Unused Content Text",
      kind: "article",
      contentMarkdown: `## Body\n\n${plainText}`,
      contentText: `Body ${plainText}`,
    }, { embedLocal: false, dimensions: 0 });
    expect(ignoredContentTextResult.drafts.length).toBeGreaterThan(0);
    expect(ignoredContentTextResult.drafts.every((d) => d.headingPath === "Body")).toBe(true);

    const fallbackContentTextErr = await envRunner.chunkAndEmbedEntity({
      entityType: "document",
      entityId: asDocumentId("doc_content_text_fallback_limit"),
      scopeRootType: "document",
      scopeRootId: "doc_content_text_fallback_limit",
      trustTier: "owner_authored",
      title: "Content Text Fallback Limit",
      kind: "article",
      contentMarkdown: "",
      contentText: `<pre>\n${"t".repeat(140 * 1024)}`,
    }, { embedLocal: false, dimensions: 0 }).catch((e: unknown) => e);
    expect(fallbackContentTextErr).toBeInstanceOf(ComputeJobError);
    expect((fallbackContentTextErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.ResourceLimit);
    expect((fallbackContentTextErr as ComputeJobError).message).toContain("bounded-plan-unavailable");
  });

  test("[P1-1 v5.2] maps ComputeJobError across HTTP and Sync Push boundaries without 500 INTERNAL_ERROR", async () => {
    const syncOp: SyncMutationOp = {
      op: "object.lifecycle",
      entityType: "document",
      entityId: asDocumentId("doc_compute_err_map"),
      transition: "trash",
    };
    const retryableCodes = [
      COMPUTE_ERROR_CODES.ResourceLimit,
      COMPUTE_ERROR_CODES.Busy,
      COMPUTE_ERROR_CODES.QueueTimeout,
      COMPUTE_ERROR_CODES.ExecTimeout,
      COMPUTE_ERROR_CODES.Aborted,
    ] as const;
    for (const code of retryableCodes) {
      const err = new ComputeJobError(code, `detail for ${code}`, { retryable: true });
      expect(mapComputeJobError(err)).toMatchObject({ httpStatus: 503, code: "SERVICE_UNAVAILABLE", retryable: true });
      const syncRes = mapMutationErrorToRejectedResult("mut_retry", syncOp, err);
      expect(syncRes.status).toBe("rejected");
      if (syncRes.status === "rejected") {
        expect(syncRes.errorCode).toBe("SERVICE_UNAVAILABLE");
        expect(isPermanentSyncRejectionCode(syncRes.errorCode)).toBe(false);
        expect(syncRes.errorMessage).toContain(code);
      }
    }

    const oomErr = new ComputeJobError(COMPUTE_ERROR_CODES.Oom, "child oom", { retryable: false, exitCode: 137 });
    expect(mapComputeJobError(oomErr)).toMatchObject({ httpStatus: 503, code: "SERVICE_UNAVAILABLE", retryable: false });
    const oomSync = mapMutationErrorToRejectedResult("mut_oom", syncOp, oomErr);
    expect(oomSync.status).toBe("rejected");
    if (oomSync.status === "rejected") {
      expect(oomSync.errorCode).toBe("PAYLOAD_TOO_LARGE");
      expect(isPermanentSyncRejectionCode(oomSync.errorCode)).toBe(true);
    }

    // End-to-end HTTP check: POST /api/v1/documents with 630 KiB unclosed <pre> returns 503 SERVICE_UNAVAILABLE.
    const harness = await createTestApp({ prefix: "inkade-compute-http-limit-" });
    try {
      const unclosedPre = `<pre>\n${"x".repeat(630_000)}`;
      expect(computeUtf8ByteLength(unclosedPre)).toBe(630_006);
      const res = await harness.instance.app.request("/api/v1/documents", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          spaceId: "spc_research",
          kind: "article",
          title: "Unclosed Pre 630K",
          contentMarkdown: unclosedPre,
        }),
      });
      expect(res.status).toBe(503);
      const body = (await res.json()) as {
        readonly error: {
          readonly code: string;
          readonly message: string;
          readonly details?: { readonly computeErrorCode?: string; readonly retryable?: boolean };
        };
      };
      expect(body.error.code).toBe("SERVICE_UNAVAILABLE");
      expect(body.error.message).toContain("Unbounded Markdown parse required");
      expect(body.error.details).toEqual({
        computeErrorCode: COMPUTE_ERROR_CODES.ResourceLimit,
        retryable: true,
      });
    } finally {
      await harness.cleanup();
    }
  });

  test("job-export runs noop and docx in isolated subprocess", async () => {
    const dataDir = makeTempDir("inkade-compute-export-");
    const runner = makeRunner(dataDir);

    const probe = await runner.probeExportHealth();
    expect(probe.ok).toBe(true);
    if (probe.ok) expect(probe.summary?.probe).toBe("ok");

    const docx = await runner.exportDocx({
      title: "Compute Export",
      markdown: "# Compute Export\n\nHello from **isolated** DOCX worker.\n",
      creator: "Inkade Test",
    });
    expect(docx.bytes.byteLength).toBeGreaterThan(100);
    // DOCX is a ZIP archive starting with PK\x03\x04.
    expect(Array.from(docx.bytes.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
  });

  test("job-export noop subprocess never loads @inkade/core root barrel or docx export module eagerly", async () => {
    const { resolve } = await import("node:path");
    const coreRootEntry = resolve(import.meta.dir, "../../../../../packages/core/src/index.ts");
    const docxExportEntry = resolve(import.meta.dir, "../../lib/docx/export.ts");
    const jobExportEntry = resolve(import.meta.dir, "./job-export.ts");
    // Keep zero-dep nanoid external to avoid Bun 1.3.14 concurrent shard EISDIR on nanoid/index.js.
    const result = await Bun.build({
      entrypoints: [jobExportEntry],
      target: "bun",
      splitting: true,
      metafile: true,
      external: ["nanoid"],
    });
    expect(result.success).toBe(true);
    const inputPaths = Object.keys(result.metafile?.inputs ?? {}).map((p) => resolve(p));
    expect(inputPaths).not.toContain(coreRootEntry);
    // docx export is dynamically imported so noop probe does not execute it in entry chunk.
    const entryOutput = result.outputs.find((out) => out.kind === "entry-point");
    expect(entryOutput).toBeDefined();
    const entryText = await entryOutput!.text();
    expect(entryText).not.toContain("function markdownToDocxBytes(");
    expect(entryText).toMatch(/await import\("\.\/chunk-[^"]+\.js"\)/);
    expect(inputPaths).toContain(docxExportEntry);
  });

  test("strips BUN_JSC_* inside real spawned child process env", async () => {
    const savedDfg = process.env.BUN_JSC_useDFGJIT;
    const savedFtl = process.env.BUN_JSC_useFTLJIT;
    const savedJit = process.env.BUN_JSC_useJIT;
    process.env.BUN_JSC_useDFGJIT = "0";
    process.env.BUN_JSC_useFTLJIT = "0";
    process.env.BUN_JSC_useJIT = "0";
    try {
      const dir = makeTempDir("inkade-compute-jsc-");
      const probeScript = join(dir, "job-export.ts");
      writeFileSync(
        probeScript,
        `
import { writeEnvelopeFdOrFallback, readPeakRssBytes } from ${JSON.stringify(join(import.meta.dir, "job-protocol.ts"))};
const hasAny =
  process.env.BUN_JSC_useDFGJIT !== undefined ||
  process.env.BUN_JSC_useFTLJIT !== undefined ||
  process.env.BUN_JSC_useJIT !== undefined;
writeEnvelopeFdOrFallback({
  v: 1,
  ok: !hasAny,
  jobId: "env-check",
  kind: "export",
  op: "noop",
  ...(hasAny
    ? { errorCode: "JSC_LEAK", errorMessage: "BUN_JSC_* leaked to child", retryable: false }
    : { summary: { stripped: true } }),
  peakRssBytes: readPeakRssBytes(),
  durationMs: 1,
});
process.exit(hasAny ? 1 : 0);
`,
      );
      const runner = makeRunner(dir, { scriptDir: dir, mode: "script" });
      const envProbe = await runner.probeExportHealth();
      expect(envProbe.ok).toBe(true);
    } finally {
      if (savedDfg === undefined) delete process.env.BUN_JSC_useDFGJIT;
      else process.env.BUN_JSC_useDFGJIT = savedDfg;
      if (savedFtl === undefined) delete process.env.BUN_JSC_useFTLJIT;
      else process.env.BUN_JSC_useFTLJIT = savedFtl;
      if (savedJit === undefined) delete process.env.BUN_JSC_useJIT;
      else process.env.BUN_JSC_useJIT = savedJit;
    }
  });

  test("AbortSignal cancels running child (SIGTERM -> SIGKILL) and records kills", async () => {
    const dir = makeTempDir("inkade-compute-abort-");
    const sleeper = join(dir, "job-export.ts");
    writeFileSync(
      sleeper,
      `
process.on("SIGTERM", () => {});
await new Promise((resolve) => setTimeout(resolve, 10_000));
`,
    );
    const runner = makeRunner(dir, {
      scriptDir: dir,
      mode: "script",
      killGraceMs: 150,
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120);
    let caught: unknown = null;
    try {
      await runner.probeExportHealth({ signal: controller.signal, execTimeoutMs: 5_000 });
    } catch (err) {
      caught = err;
    } finally {
      clearTimeout(timer);
    }
    expect(caught).toBeInstanceOf(ComputeJobError);
    expect((caught as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.Aborted);
    expect(runner.getDiagnostics().kills).toBeGreaterThanOrEqual(1);
  });

  test("classifies exit 137 as non-retryable COMPUTE_OOM", async () => {
    const dir = makeTempDir("inkade-compute-oom-");
    const oomScript = join(dir, "job-export.ts");
    writeFileSync(oomScript, "process.exit(137);\n");
    const runner = makeRunner(dir, { scriptDir: dir, mode: "script" });
    let caught: unknown = null;
    try {
      await runner.probeExportHealth();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ComputeJobError);
    expect((caught as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.Oom);
    expect((caught as ComputeJobError).retryable).toBe(false);
    expect((caught as ComputeJobError).exitCode).toBe(137);
  });

  test("separates queue timeout from exec timeout and enforces concurrency=1 & queue cap", async () => {
    const dir = makeTempDir("inkade-compute-conc-");
    const jobScript = join(dir, "job-export.ts");
    writeFileSync(
      jobScript,
      `
import { writeEnvelopeFdOrFallback, readPeakRssBytes } from ${JSON.stringify(join(import.meta.dir, "job-protocol.ts"))};
await new Promise((resolve) => setTimeout(resolve, 350));
writeEnvelopeFdOrFallback({
  v: 1,
  ok: true,
  jobId: "slow",
  kind: "export",
  op: "noop",
  summary: { done: true },
  peakRssBytes: readPeakRssBytes(),
  durationMs: 350,
});
process.exit(0);
`,
    );
    const runner = makeRunner(dir, {
      scriptDir: dir,
      mode: "script",
      maxConcurrentComputeTotal: 1,
      reservedInteractiveComputeSlots: 0,
      maxQueueLength: 1,
      queueTimeoutMs: 120,
      execTimeoutMs: 1_500,
    });
    const first = runner.probeExportHealth();
    const second = runner.probeExportHealth();
    const third = runner.probeExportHealth();

    const thirdErr = await third.catch((err: unknown) => err);
    expect(thirdErr).toBeInstanceOf(ComputeJobError);
    expect((thirdErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.Busy);
    expect((thirdErr as ComputeJobError).retryable).toBe(true);

    const secondErr = await second.catch((err: unknown) => err);
    expect(secondErr).toBeInstanceOf(ComputeJobError);
    expect((secondErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.QueueTimeout);
    expect((secondErr as ComputeJobError).retryable).toBe(true);

    const firstRes = await first;
    expect(firstRes.ok).toBe(true);

    // Now verify execTimeout starts AFTER spawn, not during queue wait:
    // Job A runs ~350ms; Job B waits ~350ms in queue (queueTimeout=2000ms) and has execTimeout=700ms.
    const runnerSep = makeRunner(makeTempDir("inkade-compute-sep-"), {
      scriptDir: dir,
      mode: "script",
      maxConcurrentComputeTotal: 1,
      reservedInteractiveComputeSlots: 0,
      maxQueueLength: 4,
      queueTimeoutMs: 2_000,
      execTimeoutMs: 700,
    });
    const [resA, resB] = await Promise.all([
      runnerSep.probeExportHealth({ execTimeoutMs: 700 }),
      runnerSep.probeExportHealth({ execTimeoutMs: 700 }),
    ]);
    expect(resA.ok).toBe(true);
    expect(resB.ok).toBe(true);
  });

  test("enforces 0700/0600 staging permissions, rejects symlink escape, cleans stale entries and beginShutdown kills children", async () => {
    const dir = makeTempDir("inkade-compute-stage-");
    const outsideDir = makeTempDir("inkade-compute-outside-");
    const stagingDir = join(dir, "compute-staging");
    mkdirSync(stagingDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(stagingDir, "leftover-from-prev-run.txt"), "stale");
    const outsideFile = join(outsideDir, "secret.txt");
    writeFileSync(outsideFile, "do-not-follow");
    symlinkSync(outsideFile, join(stagingDir, "escape-link"));

    const runner = makeRunner(dir);
    // Startup cleanup removed both stale file and symlink without deleting outside target.
    expect(existsSync(outsideFile)).toBe(true);
    expect(existsSync(join(stagingDir, "leftover-from-prev-run.txt"))).toBe(false);
    expect(existsSync(join(stagingDir, "escape-link"))).toBe(false);
    const diag = runner.getDiagnostics();
    expect(diag.staging.lastCleanupAt).not.toBeNull();
    expect(diag.staging.lastCleanupMs).not.toBeNull();
    expect(diag.staging.lastCleanupRemoved).toBe(2);

    const dirMode = statSync(stagingDir).mode & 0o777;
    expect(dirMode).toBe(0o700);
    expect(() => runner.assertSafeStagingPath(outsideFile)).toThrow(ComputeJobError);

    symlinkSync(outsideFile, join(stagingDir, "bad-link"));
    expect(() => runner.assertSafeStagingPath(join(stagingDir, "bad-link"))).toThrow(
      ComputeJobError,
    );

    // Check file permissions created inside jobDir during execution + beginShutdown cleanup.
    const slowDir = makeTempDir("inkade-compute-shut-");
    const modeScript = join(slowDir, "job-export.ts");
    writeFileSync(
      modeScript,
      `
import { statSync } from "node:fs";
const reqPath = process.argv[2];
const mode = statSync(reqPath).mode & 0o777;
if (mode !== 0o600) process.exit(42);
await new Promise((resolve) => setTimeout(resolve, 10_000));
`,
    );
    const shutRunner = makeRunner(dir, {
      scriptDir: slowDir,
      mode: "script",
      killGraceMs: 100,
    });
    const pending = shutRunner.probeExportHealth();
    await Bun.sleep(100);
    await shutRunner.beginShutdown();
    const shutErr = await pending.catch((err: unknown) => err);
    expect(shutErr).toBeInstanceOf(ComputeJobError);
    expect((shutErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.Aborted);
    chmodSync(stagingDir, 0o700);
    expect(statSync(stagingDir).mode & 0o777).toBe(0o700);
  });

  test("job-entry dispatches valid kinds and rejects unknown subcommand", async () => {
    const dir = makeTempDir("inkade-compute-entry-");
    const reqPath = join(dir, "req.json");
    const envPath = join(dir, "env.json");
    writeFileSync(
      reqPath,
      JSON.stringify({ v: 1, kind: "export", op: "noop", jobId: "entry-noop" }),
    );
    const prevEnv = process.env.INKADE_COMPUTE_ENVELOPE_PATH;
    process.env.INKADE_COMPUTE_ENVELOPE_PATH = envPath;
    try {
      const okCode = await runComputeJobCli(["export", reqPath]);
      expect(okCode).toBe(0);
      expect(existsSync(envPath)).toBe(true);
      const badCode = await runComputeJobCli(["unknown-kind"]);
      expect(badCode).toBe(2);
    } finally {
      if (prevEnv === undefined) delete process.env.INKADE_COMPUTE_ENVELOPE_PATH;
      else process.env.INKADE_COMPUTE_ENVELOPE_PATH = prevEnv;
    }
  });

  test("parseJsonlFileStream decodes CJK and Emoji across 64 KiB boundaries without U+FFFD and maps bad JSON to retryable InvalidEnvelope", () => {
    const dir = makeTempDir("inkade-compute-jsonl-");
    const jsonlPath = join(dir, "chunks.jsonl");
    const baseRecord = {
      entityType: "document",
      entityId: "doc_1",
      scopeRootType: "document",
      scopeRootId: "doc_1",
      trustTier: "owner_authored",
      chunkIndex: 0,
      headingPath: null,
      nodeId: null,
      tokenCount: 10,
      snippet: "摘要🚀中文",
      contentHash: "abc123",
    };
    const prefix = JSON.stringify({ ...baseRecord, contentText: "" });
    const contentPrefix = `${prefix.slice(0, prefix.indexOf('"contentText":""') + '"contentText":"'.length)}`;
    const padLen = Math.max(0, 65_535 - Buffer.byteLength(contentPrefix, "utf8"));
    const expectedText = `${"a".repeat(padLen)}中🚀汉`;
    const fullLine = JSON.stringify({ ...baseRecord, contentText: expectedText });
    const splitBytes = Buffer.from(fullLine, "utf8");
    // Byte 65535..65537 splits the 3-byte UTF-8 sequence for "中" across the 64 KiB read chunk.
    expect(splitBytes.byteLength).toBeGreaterThan(65_536);
    writeFileSync(jsonlPath, `${fullLine}\n`);

    const records: Array<{ readonly contentText: string }> = [];
    parseJsonlFileStream(jsonlPath, (rec) => {
      records.push(rec);
    });
    expect(records).toHaveLength(1);
    expect(records[0]?.contentText).toBe(expectedText);
    expect(records[0]?.contentText).not.toContain("\uFFFD");

    const badPath = join(dir, "bad.jsonl");
    writeFileSync(badPath, "{half-written\n");
    let badErr: unknown = null;
    try {
      parseJsonlFileStream(badPath, () => undefined);
    } catch (err) {
      badErr = err;
    }
    expect(badErr).toBeInstanceOf(ComputeJobError);
    expect((badErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.InvalidEnvelope);
    expect((badErr as ComputeJobError).retryable).toBe(true);
  });

  test("half-written corrupt envelope with SIGKILL/137 prefers COMPUTE_OOM and >64KiB envelope returns null", async () => {
    const dir = makeTempDir("inkade-compute-oom-env-");
    const bigEnvPath = join(dir, "big.envelope.json");
    writeFileSync(bigEnvPath, "x".repeat(65 * 1024));
    expect(readEnvelopeFromFile(bigEnvPath)).toBeNull();

    const corruptEnvPath = join(dir, "corrupt.envelope.json");
    writeFileSync(corruptEnvPath, '{"v":1,"ok":tru');
    expect(readEnvelopeFromFile(corruptEnvPath)).toBeNull();

    const jobScript = join(dir, "job-export.ts");
    writeFileSync(
      jobScript,
      `
import { writeFileSync } from "node:fs";
const envPath = process.env.INKADE_COMPUTE_ENVELOPE_PATH;
if (envPath) writeFileSync(envPath, '{"v":1,"ok":tru');
process.exit(137);
`,
    );
    const runner = makeRunner(dir, { scriptDir: dir, mode: "script" });
    const err = await runner.probeExportHealth().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ComputeJobError);
    expect((err as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.Oom);
    expect((err as ComputeJobError).retryable).toBe(false);
  });

  test("assertSafeStagingPath failure never leaks concurrency slot and dangling symlink is removed", async () => {
    const dir = makeTempDir("inkade-compute-slot-");
    const jobScript = join(dir, "job-export.ts");
    writeFileSync(
      jobScript,
      `
import { writeEnvelopeFdOrFallback, readPeakRssBytes } from ${JSON.stringify(join(import.meta.dir, "job-protocol.ts"))};
writeEnvelopeFdOrFallback({
  v: 1,
  ok: true,
  jobId: "slot-ok",
  kind: "export",
  op: "noop",
  summary: { ok: true },
  peakRssBytes: readPeakRssBytes(),
  durationMs: 1,
});
process.exit(0);
`,
    );
    const runner = makeRunner(dir, {
      scriptDir: dir,
      mode: "script",
      maxConcurrentComputeTotal: 1,
      reservedInteractiveComputeSlots: 0,
    });
    const originalAssert = runner.assertSafeStagingPath.bind(runner);
    let failOnce = true;
    runner.assertSafeStagingPath = (targetPath: string): string => {
      if (failOnce) {
        failOnce = false;
        throw new ComputeJobError(COMPUTE_ERROR_CODES.StagingError, "injected staging failure");
      }
      return originalAssert(targetPath);
    };

    const firstErr = await runner.probeExportHealth().catch((e: unknown) => e);
    expect(firstErr).toBeInstanceOf(ComputeJobError);
    expect((firstErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.StagingError);
    expect(runner.getDiagnostics().active).toBe(0);

    const secondRes = await runner.probeExportHealth();
    expect(secondRes.ok).toBe(true);
    expect(runner.getDiagnostics().active).toBe(0);

    // Dangling symlink inside staging is unlinked by removeStagingJobDirSafe.
    const stagingDir = runner.getStagingDir();
    const danglingLink = join(stagingDir, "dangling-job");
    symlinkSync(join(dir, "does-not-exist-target"), danglingLink);
    removeStagingJobDirSafe(stagingDir, danglingLink);
    let stillExists = true;
    try {
      statSync(danglingLink);
    } catch {
      // lstatSync would also fail with ENOENT after unlink.
      stillExists = false;
    }
    expect(stillExists).toBe(false);
    // Double-check with Bun.spawnSync test -L (follows neither link nor target).
    const checkLink = Bun.spawnSync(["test", "-L", danglingLink]);
    expect(checkLink.exitCode).not.toBe(0);
  });

  test("releases the priority slot even when staging cleanup throws in finally", async () => {
    const dir = makeTempDir("inkade-compute-release-finally-");
    const sabotageMarker = join(dir, "sabotage-once.marker");
    writeFileSync(
      join(dir, "job-export.ts"),
      `
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { writeEnvelopeFdOrFallback, readPeakRssBytes } from ${JSON.stringify(join(import.meta.dir, "job-protocol.ts"))};
writeEnvelopeFdOrFallback({
  v: 1,
  ok: true,
  jobId: "cleanup-throw",
  kind: "export",
  op: "noop",
  summary: { probe: "ok" },
  peakRssBytes: readPeakRssBytes(),
  durationMs: 1,
});
// Make the parent staging root unsearchable so finally's cleanup throws while the job itself succeeded.
if (!existsSync(${JSON.stringify(sabotageMarker)})) {
  writeFileSync(${JSON.stringify(sabotageMarker)}, "1");
  chmodSync("..", 0o400);
}
process.exit(0);
`,
    );
    const runner = makeRunner(dir, {
      scriptDir: dir,
      mode: "script",
      maxConcurrentComputeTotal: 1,
      reservedInteractiveComputeSlots: 0,
      maxQueueLength: 1,
      queueTimeoutMs: 200,
      execTimeoutMs: 2_000,
    });
    const stagingDir = runner.getStagingDir();
    try {
      const cleanupErr = await runner.probeExportHealth().catch((e: unknown) => e);
      expect(cleanupErr).toBeInstanceOf(Error);
      expect(runner.getDiagnostics()).toMatchObject({ active: 0, queueDepth: 0 });
    } finally {
      chmodSync(stagingDir, 0o700);
    }

    // If release had been skipped, the single-slot queue would time out instead of running.
    const recovered = await runner.probeExportHealth();
    expect(recovered.ok).toBe(true);
    expect(runner.getDiagnostics()).toMatchObject({ active: 0, queueDepth: 0 });
  });

  test("invalid JSON artifacts and missing FTS output converge to retryable COMPUTE_INVALID_ENVELOPE", async () => {
    const dir = makeTempDir("inkade-compute-badart-");
    const parseScript = join(dir, "job-parse.ts");
    writeFileSync(
      parseScript,
      `
import { readFileSync, writeFileSync } from "node:fs";
import { writeEnvelopeFdOrFallback, readPeakRssBytes } from ${JSON.stringify(join(import.meta.dir, "job-protocol.ts"))};
const req = JSON.parse(readFileSync(process.argv[2], "utf8"));
if (req.op === "parse") {
  writeFileSync(req.outputPath, "{not-json");
}
writeEnvelopeFdOrFallback({
  v: 1,
  ok: true,
  jobId: req.jobId,
  kind: "parse",
  op: req.op,
  resultPath: req.outputPath,
  peakRssBytes: readPeakRssBytes(),
  durationMs: 1,
});
process.exit(0);
`,
    );
    const runner = makeRunner(dir, { scriptDir: dir, mode: "script" });
    const parseErr = await runner.parseDocument(`# ${"中".repeat(50_000)}`).catch((e: unknown) => e);
    expect(parseErr).toBeInstanceOf(ComputeJobError);
    expect((parseErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.InvalidEnvelope);
    expect((parseErr as ComputeJobError).retryable).toBe(true);

    const ftsErr = await runner.tokenizeForFts("汉".repeat(700_000)).catch((e: unknown) => e);
    expect(ftsErr).toBeInstanceOf(ComputeJobError);
    expect((ftsErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.InvalidEnvelope);
    expect((ftsErr as ComputeJobError).retryable).toBe(true);
  });
});

describe("ComputeJobRunner priority queue isolation", () => {
  test("standard profile keeps a second background queued while interactive parseDocument gets the reserved slot immediately", async () => {
    const dir = makeTempDir("inkade-compute-priority-std-");
    const logPath = join(dir, "events.log");
    writeParseProbeScript(dir);
    const runner = makeRunner(dir, {
      scriptDir: dir,
      mode: "script",
      maxConcurrentComputeTotal: 2,
      reservedInteractiveComputeSlots: 1,
      maxQueueLength: 8,
      queueTimeoutMs: 5_000,
      execTimeoutMs: 5_000,
      childEnvOverrides: {
        COMPUTE_TEST_EVENT_LOG: logPath,
        COMPUTE_TEST_TOKENIZE_DELAY_MS: "700",
      },
    });
    const largeText = `alpha ${"汉".repeat(700_000)} tail`;
    const structuredMd = buildLargeStructuredMarkdown();

    const bg1 = runner.tokenizeForFts(largeText);
    await waitForLogLines(logPath, (lines) =>
      lines.some((line) => line.startsWith("start:tokenize_fts:")),
    );
    expect(runner.getDiagnostics()).toMatchObject({
      active: 1,
      activeByPriority: { interactive: 0, background: 1, export: 0 },
      maxConcurrentComputeTotal: 2,
      reservedInteractiveComputeSlots: 1,
      maxConcurrentBackgroundCompute: 1,
    });

    const bg2 = runner.tokenizeForFts(largeText);
    await Bun.sleep(20);
    expect(runner.getDiagnostics()).toMatchObject({
      active: 1,
      queueDepth: 1,
      queueDepthByPriority: { interactive: 0, background: 1, export: 0 },
    });

    const interactive = runner.parseDocument(structuredMd, { priority: "interactive" });
    await waitForLogLines(logPath, (lines) =>
      lines.some((line) => line.startsWith("start:parse:")),
    );
    expect(runner.getDiagnostics()).toMatchObject({
      active: 2,
      activeByPriority: { interactive: 1, background: 1, export: 0 },
      queueDepth: 1,
      queueDepthByPriority: { interactive: 0, background: 1, export: 0 },
    });
    const beforeParseEnd = await readLogLines(logPath);
    expect(beforeParseEnd.some((line) => line.startsWith("end:tokenize_fts:"))).toBe(false);

    const parsed = await interactive;
    expect(parsed.plainText.length).toBeGreaterThan(0);
    await Promise.all([bg1, bg2]);
    const lines = await readLogLines(logPath);
    const starts = lines.filter((line) => line.startsWith("start:"));
    expect(starts).toHaveLength(3);
    expect(starts[0]).toContain("start:tokenize_fts:");
    expect(starts[1]).toContain("start:parse:");
    expect(starts[2]).toContain("start:tokenize_fts:");
    expect(runner.getDiagnostics()).toMatchObject({
      active: 0,
      queueDepth: 0,
      queueDepthByPriority: { interactive: 0, background: 0, export: 0 },
    });
  });

  test("micro profile serves queued interactive > background > export at the runner boundary", async () => {
    const dir = makeTempDir("inkade-compute-priority-micro-");
    const logPath = join(dir, "events.log");
    writeParseProbeScript(dir);
    const realExportPath = join(import.meta.dir, "job-export.ts");
    writeFileSync(
      join(dir, "job-export.ts"),
      `
import { appendFileSync, readFileSync } from "node:fs";
const req = JSON.parse(readFileSync(process.argv[2], "utf8"));
const logPath = process.env.COMPUTE_TEST_EVENT_LOG;
const log = (line) => { if (logPath) appendFileSync(logPath, line + "\\n"); };
log("start:" + req.op + ":" + req.jobId);
const delayMs = Number(process.env.COMPUTE_TEST_EXPORT_DELAY_MS ?? "200");
if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
const { runExportJob } = await import(${JSON.stringify(realExportPath)});
const code = await runExportJob(process.argv.slice(2));
log("end:" + req.op + ":" + req.jobId);
process.exit(code);
`,
    );
    const runner = makeRunner(dir, {
      scriptDir: dir,
      mode: "script",
      maxConcurrentComputeTotal: 1,
      reservedInteractiveComputeSlots: 0,
      maxQueueLength: 8,
      queueTimeoutMs: 5_000,
      execTimeoutMs: 5_000,
      childEnvOverrides: {
        COMPUTE_TEST_EVENT_LOG: logPath,
        COMPUTE_TEST_EXPORT_DELAY_MS: "250",
        COMPUTE_TEST_TOKENIZE_DELAY_MS: "20",
      },
    });
    const largeText = `alpha ${"汉".repeat(700_000)} tail`;
    const structuredMd = buildLargeStructuredMarkdown();

    const activeExport = runner.probeExportHealth();
    await waitForLogLines(logPath, (lines) =>
      lines.some((line) => line.startsWith("start:noop:")),
    );
    const queuedExport = runner.probeExportHealth();
    const background = runner.tokenizeForFts(largeText);
    const interactive = runner.parseDocument(structuredMd);
    expect(runner.getDiagnostics().queueDepthByPriority).toEqual({
      interactive: 1,
      background: 1,
      export: 1,
    });

    const [activeRes, interactiveRes, backgroundRes, queuedRes] = await Promise.all([
      activeExport,
      interactive,
      background,
      queuedExport,
    ]);
    expect(activeRes.ok).toBe(true);
    expect(interactiveRes.plainText.length).toBeGreaterThan(0);
    expect(typeof backgroundRes).toBe("string");
    expect(queuedRes.ok).toBe(true);

    const starts = (await readLogLines(logPath)).filter((line) => line.startsWith("start:"));
    expect(starts).toHaveLength(4);
    expect(starts[0]).toContain("start:noop:");
    expect(starts[1]).toContain("start:parse:");
    expect(starts[2]).toContain("start:tokenize_fts:");
    expect(starts[3]).toContain("start:noop:");
    expect(runner.getDiagnostics()).toMatchObject({
      active: 0,
      queueDepth: 0,
      queueDepthByPriority: { interactive: 0, background: 0, export: 0 },
    });
  });

  test("default method priorities land in the right queue buckets and aborting queued work leaks no slot", async () => {
    const dir = makeTempDir("inkade-compute-priority-defaults-");
    const realExportPath = join(import.meta.dir, "job-export.ts");
    writeFileSync(
      join(dir, "job-export.ts"),
      `
import { readFileSync } from "node:fs";
const req = JSON.parse(readFileSync(process.argv[2], "utf8"));
if (req.op === "noop") await new Promise((resolve) => setTimeout(resolve, 300));
const { runExportJob } = await import(${JSON.stringify(realExportPath)});
process.exit(await runExportJob(process.argv.slice(2)));
`,
    );
    const runner = makeRunner(dir, {
      scriptDir: dir,
      mode: "script",
      maxConcurrentComputeTotal: 1,
      reservedInteractiveComputeSlots: 0,
      maxQueueLength: 8,
      queueTimeoutMs: 5_000,
      execTimeoutMs: 5_000,
    });
    const controller = new AbortController();
    const structuredMd = buildLargeStructuredMarkdown();
    const largeText = `alpha ${"汉".repeat(700_000)} tail`;
    const chunkInput = {
      entityType: "document" as const,
      entityId: asDocumentId("doc_priority_defaults"),
      scopeRootType: "document" as const,
      scopeRootId: "doc_priority_defaults",
      trustTier: "owner_authored" as const,
      title: "Priority Defaults",
      kind: "article" as const,
      contentMarkdown: structuredMd,
      tags: ["compute"],
    };

    const active = runner.probeExportHealth();
    const queued = [
      runner.extractPdf(buildMinimalPdfBytes("priority"), {
        signal: controller.signal,
      }),
      runner.chunkAndEmbedEntity(chunkInput, {
        embedLocal: false,
        dimensions: DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
        signal: controller.signal,
      }),
      runner.tokenizeForFts(largeText, { signal: controller.signal }),
      runner.exportDocx(
        { markdown: "# Priority\n\nBody\n", title: "Priority" },
        { signal: controller.signal },
      ),
      runner.parseDocument(structuredMd, { signal: controller.signal }),
    ];
    expect(runner.getDiagnostics()).toMatchObject({
      active: 1,
      activeByPriority: { interactive: 0, background: 0, export: 1 },
      queueDepth: 5,
      queueDepthByPriority: { interactive: 1, background: 3, export: 1 },
    });

    controller.abort();
    const outcomes = await Promise.all(
      queued.map((promise) =>
        promise.then(
          () => null,
          (err: unknown) => err,
        ),
      ),
    );
    for (const err of outcomes) {
      expect(err).toBeInstanceOf(ComputeJobError);
      expect((err as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.Aborted);
    }
    expect(runner.getDiagnostics()).toMatchObject({
      active: 1,
      queueDepth: 0,
      queueDepthByPriority: { interactive: 0, background: 0, export: 0 },
    });
    expect((await active).ok).toBe(true);
    expect(runner.getDiagnostics()).toMatchObject({
      active: 0,
      queueDepth: 0,
    });
  });
});

describe("ComputeJobRunner priority queue isolation extra fidelity", () => {
  test("uses fd:3 envelope transport on POSIX and keeps only the last five peak RSS samples", async () => {
    const dir = makeTempDir("inkade-compute-fd3-");
    const protocolPath = join(import.meta.dir, "job-protocol.ts");
    writeFileSync(
      join(dir, "job-export.ts"),
      `
import { writeEnvelopeFdOrFallback, readPeakRssBytes } from ${JSON.stringify(protocolPath)};
const expectedFd3 = process.platform !== "win32";
const actualFd3 = process.env.INKADE_COMPUTE_ENVELOPE_FD === "3";
if (actualFd3 !== expectedFd3) process.exit(42);
writeEnvelopeFdOrFallback({
  v: 1,
  ok: true,
  jobId: "fd3-probe",
  kind: "export",
  op: "noop",
  summary: { probe: "ok" },
  peakRssBytes: 1024 * 1024,
  durationMs: 1,
});
process.exit(0);
`,
    );
    const runner = makeRunner(dir, { scriptDir: dir, mode: "script" });
    for (let i = 0; i < 6; i += 1) {
      const probe = await runner.probeExportHealth();
      expect(probe.ok).toBe(true);
    }
    expect(runner.getDiagnostics().last5PeaksMb).toEqual([1, 1, 1, 1, 1]);
  });

  test("ignores zero peakRssBytes so the peak window stays untouched", async () => {
    const dir = makeTempDir("inkade-compute-zero-peak-");
    const protocolPath = join(import.meta.dir, "job-protocol.ts");
    writeFileSync(
      join(dir, "job-export.ts"),
      `
import { writeEnvelopeFdOrFallback } from ${JSON.stringify(protocolPath)};
writeEnvelopeFdOrFallback({
  v: 1,
  ok: true,
  jobId: "zero-peak",
  kind: "export",
  op: "noop",
  summary: { probe: "ok" },
  peakRssBytes: 0,
  durationMs: 1,
});
process.exit(0);
`,
    );
    const runner = makeRunner(dir, { scriptDir: dir, mode: "script" });
    expect((await runner.probeExportHealth()).ok).toBe(true);
    expect(runner.getDiagnostics().last5PeaksMb).toEqual([]);
  });

  test("pdf error envelopes with closed blob codes surface as BlobProcessorError", async () => {
    const dir = makeTempDir("inkade-compute-pdf-err-");
    const protocolPath = join(import.meta.dir, "job-protocol.ts");
    writeFileSync(
      join(dir, "job-pdf.ts"),
      `
import { writeEnvelopeFdOrFallback } from ${JSON.stringify(protocolPath)};
writeEnvelopeFdOrFallback({
  v: 1,
  ok: false,
  jobId: "pdf-error",
  kind: "pdf",
  op: "extract",
  errorCode: "EXTRACTION_LIMIT_EXCEEDED",
  errorMessage: "too large",
  retryable: false,
  peakRssBytes: 0,
  durationMs: 1,
});
process.exit(0);
`,
    );
    const runner = makeRunner(dir, { scriptDir: dir, mode: "script" });
    const err = await runner.extractPdf(buildMinimalPdfBytes("pdf error")).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BlobProcessorError);
    expect((err as BlobProcessorError).code).toBe("EXTRACTION_LIMIT_EXCEEDED");
  });

  test("tokenizeForFts forwards main-route includeShortCjkRuns and preserveOversizedTokens options", async () => {
    const runner = makeRunner(makeTempDir("inkade-compute-fts-opts-"));
    const shortCjk = "中文测试";
    expect(await runner.tokenizeForFts(shortCjk, { includeShortCjkRuns: true })).toBe(
      tokenizeForFtsIndex(shortCjk, { includeShortCjkRuns: true }),
    );
    expect(await runner.tokenizeForFts(shortCjk)).toBe(tokenizeForFtsIndex(shortCjk));
    const oversized = "a".repeat(200);
    expect(
      await runner.tokenizeForFts(oversized, { preserveOversizedTokens: true }),
    ).toBe(tokenizeForFtsIndex(oversized, { preserveOversizedTokens: true }));
    expect(await runner.tokenizeForFts(oversized)).toBe(tokenizeForFtsIndex(oversized));
  });

  test("chunkAndEmbedEntity forwards minTokens, maxTokens, and overlapRatio to the subprocess", async () => {
    const runner = makeRunner(makeTempDir("inkade-compute-chunk-opts-"));
    const structuredMd = `# Long\n\n${"alpha beta gamma delta ".repeat(9000)}`;
    const chunkOptions = { minTokens: 10, maxTokens: 120, overlapRatio: 0.3 };
    const input = {
      entityType: "document" as const,
      entityId: asDocumentId("doc_chunk_opts"),
      scopeRootType: "document" as const,
      scopeRootId: "doc_chunk_opts",
      trustTier: "owner_authored" as const,
      title: "Chunk Options",
      kind: "article" as const,
      contentMarkdown: structuredMd,
      tags: ["compute"],
    };
    const expected = chunkEntityContent(input, {
      ...chunkOptions,
      tokenCounter: "estimate",
    });
    const actual = await runner.chunkAndEmbedEntity(input, {
      embedLocal: false,
      dimensions: DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
      chunkingOptions: chunkOptions,
    });
    expect(actual.drafts.length).toBe(expected.length);
    expect(actual.drafts.map((draft) => draft.contentHash)).toEqual(
      expected.map((draft) => draft.contentHash),
    );
  });

  test("chunkAndEmbedEntity keeps structured-size plain prose on the main thread", async () => {
    const runner = makeRunner(makeTempDir("inkade-compute-chunk-prose-"));
    const plainProse = "plain prose paragraph words ".repeat(5000);
    expect(computeUtf8ByteLength(plainProse)).toBeGreaterThanOrEqual(
      COMPUTE_STRUCTURED_PARSE_MIN_BYTES,
    );
    expect(computeUtf8ByteLength(plainProse)).toBeLessThan(COMPUTE_ANY_TEXT_MIN_BYTES);
    const input = {
      entityType: "document" as const,
      entityId: asDocumentId("doc_plain_prose_chunk"),
      scopeRootType: "document" as const,
      scopeRootId: "doc_plain_prose_chunk",
      trustTier: "owner_authored" as const,
      title: "Plain Prose",
      kind: "article" as const,
      contentMarkdown: plainProse,
      tags: ["compute"],
    };
    const result = await runner.chunkAndEmbedEntity(input, {
      embedLocal: false,
      dimensions: DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
    });
    expect(result.ranAsync).toBe(false);
    expect(result.localVectors).toBeNull();
    expect(result.drafts.length).toBeGreaterThan(0);
  });

  test("surfaces no stderr fallback for empty stderr and keeps non-pdf closed codes as ProcessFailed", async () => {
    const dir = makeTempDir("inkade-compute-envelope-edges-");
    writeFileSync(join(dir, "job-export.ts"), "process.exit(1);\n");
    const silentRunner = makeRunner(dir, { scriptDir: dir, mode: "script" });
    const silentErr = await silentRunner.probeExportHealth().catch((e: unknown) => e);
    expect(silentErr).toBeInstanceOf(ComputeJobError);
    expect((silentErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.InvalidEnvelope);
    expect((silentErr as ComputeJobError).message).toContain("no stderr");

    const parseDir = makeTempDir("inkade-compute-non-pdf-code-");
    const protocolPath = join(import.meta.dir, "job-protocol.ts");
    writeFileSync(
      join(parseDir, "job-parse.ts"),
      `
import { readFileSync } from "node:fs";
import { writeEnvelopeFdOrFallback } from ${JSON.stringify(protocolPath)};
const req = JSON.parse(readFileSync(process.argv[2], "utf8"));
writeEnvelopeFdOrFallback({
  v: 1,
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
`,
    );
    const parseRunner = makeRunner(parseDir, { scriptDir: parseDir, mode: "script" });
    const parseErr = await parseRunner.tokenizeForFts(`alpha ${"汉".repeat(700_000)}`).catch(
      (e: unknown) => e,
    );
    expect(parseErr).toBeInstanceOf(ComputeJobError);
    expect(parseErr).not.toBeInstanceOf(BlobProcessorError);
    expect((parseErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.ProcessFailed);
  });

  test("rejects empty PDF bytes and routes the exact structured parse byte threshold to a subprocess", async () => {
    const runner = makeRunner(makeTempDir("inkade-compute-thresholds-"));
    const emptyErr = await runner.extractPdf(new Uint8Array()).catch((e: unknown) => e);
    expect(emptyErr).toBeInstanceOf(BlobProcessorError);
    expect((emptyErr as BlobProcessorError).code).toBe("EXTRACTION_LIMIT_EXCEEDED");

    const prefix = "# H\n\n";
    const exactThresholdMd = `${prefix}${"a".repeat(COMPUTE_STRUCTURED_PARSE_MIN_BYTES - prefix.length)}`;
    expect(computeUtf8ByteLength(exactThresholdMd)).toBe(COMPUTE_STRUCTURED_PARSE_MIN_BYTES);
    const input = {
      entityType: "document" as const,
      entityId: asDocumentId("doc_exact_threshold"),
      scopeRootType: "document" as const,
      scopeRootId: "doc_exact_threshold",
      trustTier: "owner_authored" as const,
      title: "Exact Threshold",
      kind: "article" as const,
      contentMarkdown: exactThresholdMd,
      tags: ["compute"],
    };
    const result = await runner.chunkAndEmbedEntity(input, {
      embedLocal: false,
      dimensions: DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
    });
    expect(result.ranAsync).toBe(true);
    expect(result.drafts.length).toBeGreaterThan(0);
  });

  test("exportDocx defaults missing mediaCount/hyperlinkCount summary metrics to zero", async () => {
    const dir = makeTempDir("inkade-compute-docx-summary-");
    const protocolPath = join(import.meta.dir, "job-protocol.ts");
    writeFileSync(
      join(dir, "job-export.ts"),
      `
import { writeFileSync } from "node:fs";
import { readFileSync } from "node:fs";
import { writeEnvelopeFdOrFallback } from ${JSON.stringify(protocolPath)};
const req = JSON.parse(readFileSync(process.argv[2], "utf8"));
writeFileSync(req.outputPath, Buffer.from([0x50, 0x4b, 0x03, 0x04]));
writeEnvelopeFdOrFallback({
  v: 1,
  ok: true,
  jobId: req.jobId,
  kind: "export",
  op: "docx",
  resultPath: req.outputPath,
  summary: { probe: "ok" },
  peakRssBytes: 0,
  durationMs: 1,
});
process.exit(0);
`,
    );
    const runner = makeRunner(dir, { scriptDir: dir, mode: "script" });
    const exported = await runner.exportDocx({ markdown: "# Minimal", title: "Minimal" });
    expect(exported.bytes.byteLength).toBe(4);
    expect(exported.mediaCount).toBe(0);
    expect(exported.hyperlinkCount).toBe(0);
  });

  test("tracks tasksByKind, outcomes, lastFallbackReason, and caps fallbackReasons keys", async () => {
    const dir = makeTempDir("inkade-compute-diag-metrics-");
    const protocolPath = join(import.meta.dir, "job-protocol.ts");
    writeFileSync(
      join(dir, "job-export.ts"),
      `
import { readFileSync } from "node:fs";
import { writeEnvelopeFdOrFallback } from ${JSON.stringify(protocolPath)};
const mode = process.env.COMPUTE_DIAG_MODE ?? "ok";
const req = JSON.parse(readFileSync(process.argv[2], "utf8"));
if (mode === "sleep") {
  await new Promise((resolve) => setTimeout(resolve, 2_000));
} else if (mode === "oom") {
  process.exit(137);
}
writeEnvelopeFdOrFallback({
  v: 1,
  ok: true,
  jobId: req.jobId,
  kind: "export",
  op: req.op,
  summary: { probe: "ok" },
  peakRssBytes: 1024 * 1024,
  durationMs: 1,
});
process.exit(0);
`,
    );

    const okRunner = makeRunner(dir, {
      scriptDir: dir,
      mode: "script",
      childEnvOverrides: { COMPUTE_DIAG_MODE: "ok" },
    });
    expect((await okRunner.probeExportHealth()).ok).toBe(true);
    expect((await okRunner.extractPdf(buildMinimalPdfBytes("diag pdf"))).status).toBe("ready");
    const md = `# Diag\n\n${"## S\n\nline\n\n".repeat(12_000)}`;
    expect((await okRunner.parseDocument(md)).plainText.length).toBeGreaterThan(0);

    const afterSuccess = okRunner.getDiagnostics();
    expect(afterSuccess.tasksByKind).toEqual({
      pdf: { started: 1, succeeded: 1, failed: 0 },
      parse: { started: 1, succeeded: 1, failed: 0 },
      export: { started: 1, succeeded: 1, failed: 0 },
    });

    // Resource limit increments resourceLimits and records fallback reason without inflating fallbacks.
    const unclosedPre = `<pre>\n${"x".repeat(600 * 1024)}`;
    const limitErr = await okRunner.parseDocument(unclosedPre).catch((e: unknown) => e);
    expect((limitErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.ResourceLimit);

    // Explicit fallback events increment outcomes.fallbacks and strictly cap keys at 32 (including "other").
    okRunner.recordFallback("bpe_unavailable");
    okRunner.recordFallback("  ");
    okRunner.recordFallback("__proto__");
    okRunner.recordFallback("toString");
    okRunner.recordFallback("valueOf");
    okRunner.recordFallback("hasOwnProperty");
    for (let i = 0; i < 40; i += 1) {
      okRunner.recordFallback(`reason_${i}`);
    }
    const afterFallbacks = okRunner.getDiagnostics();
    expect(afterFallbacks.outcomes.resourceLimits).toBe(1);
    expect(afterFallbacks.outcomes.fallbacks).toBe(45);
    expect(afterFallbacks.fallbackReasons.resource_limit).toBe(1);
    expect(afterFallbacks.fallbackReasons.bpe_unavailable).toBe(1);
    expect(afterFallbacks.fallbackReasons.sanitized_reason).toBe(4);
    for (const forbidden of ["__proto__", "toString", "valueOf", "hasOwnProperty"]) {
      expect(Object.hasOwn(afterFallbacks.fallbackReasons, forbidden)).toBe(false);
    }
    expect<unknown>(Reflect.get(afterFallbacks.fallbackReasons, "toString")).toBe(
      Reflect.get(Object.prototype, "toString"),
    );
    expect<unknown>(Reflect.get(afterFallbacks.fallbackReasons, "valueOf")).toBe(
      Reflect.get(Object.prototype, "valueOf"),
    );
    expect<unknown>(Reflect.get(afterFallbacks.fallbackReasons, "hasOwnProperty")).toBe(
      Reflect.get(Object.prototype, "hasOwnProperty"),
    );
    expect(Object.prototype.hasOwnProperty.call(afterFallbacks.fallbackReasons, "bpe_unavailable")).toBe(true);
    expect(afterFallbacks.fallbackReasons.hasOwnProperty("bpe_unavailable")).toBe(true);
    expect(afterFallbacks.fallbackReasons.other).toBe(12);
    expect(afterFallbacks.lastFallbackReason).toBe("other");
    expect(Object.keys(afterFallbacks.fallbackReasons).length).toBeLessThanOrEqual(32);

    const freshFallbackRunner = makeRunner(makeTempDir("inkade-compute-diag-cap-"), {
      scriptDir: dir,
      mode: "script",
    });
    for (let i = 0; i < 35; i += 1) {
      freshFallbackRunner.recordFallback(`distinct_${i}`);
    }
    freshFallbackRunner.recordFallback("toString");
    const freshFallbacks = freshFallbackRunner.getDiagnostics().fallbackReasons;
    expect(Object.keys(freshFallbacks).length).toBeLessThanOrEqual(32);
    expect(freshFallbacks.other).toBe(5);
    expect(Object.hasOwn(freshFallbacks, "toString")).toBe(false);
    expect<unknown>(Reflect.get(freshFallbacks, "toString")).toBe(
      Reflect.get(Object.prototype, "toString"),
    );
    expect(freshFallbacks.hasOwnProperty("distinct_0")).toBe(true);

    // ExecTimeout and OOM outcomes.
    const timeoutRunner = makeRunner(makeTempDir("inkade-compute-diag-timeout-"), {
      scriptDir: dir,
      mode: "script",
      killGraceMs: 50,
      childEnvOverrides: { COMPUTE_DIAG_MODE: "sleep" },
    });
    const execErr = await timeoutRunner.probeExportHealth({ execTimeoutMs: 80 }).catch((e: unknown) => e);
    expect((execErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.ExecTimeout);
    expect(timeoutRunner.getDiagnostics().outcomes.execTimeouts).toBe(1);
    expect(timeoutRunner.getDiagnostics().tasksByKind.export).toEqual({
      started: 1,
      succeeded: 0,
      failed: 1,
    });

    const oomRunner = makeRunner(makeTempDir("inkade-compute-diag-oom-"), {
      scriptDir: dir,
      mode: "script",
      childEnvOverrides: { COMPUTE_DIAG_MODE: "oom" },
    });
    const oomErr = await oomRunner.probeExportHealth().catch((e: unknown) => e);
    expect((oomErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.Oom);
    expect(oomRunner.getDiagnostics().outcomes.oomKills).toBe(1);
    expect(oomRunner.getDiagnostics().tasksByKind.export).toEqual({
      started: 1,
      succeeded: 0,
      failed: 1,
    });
  });
});
