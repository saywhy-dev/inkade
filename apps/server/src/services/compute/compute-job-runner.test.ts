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
import { asDocumentId, DEFAULT_LOCAL_EMBEDDING_DIMENSIONS } from "@inkade/core";
import { computeLocalTextEmbedding } from "../../lib/rag.ts";
import { buildMinimalPdfBytes } from "../../test/harness.ts";
import {
  buildCleanChildEnv,
  BUN_JSC_STRIPPED_VARS,
  classifyFtsComputeRoute,
  classifyTextComputeRoute,
  COMPUTE_ANY_TEXT_MIN_BYTES,
  COMPUTE_STRUCTURED_PARSE_MIN_BYTES,
  ComputeJobError,
  ComputeJobRunner,
  resolveComputeInvocation,
} from "./compute-job-runner.ts";
import { dispatchComputeEntry } from "./job-entry.ts";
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
import { guardGardenHighlightOutput } from "./compute-job-guards.ts";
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

  test("resolveComputeInvocation supports Docker script mode and Desktop binary mode", () => {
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

    const binPath = join(dir, "inkade-compute");
    writeFileSync(binPath, "");
    const binInv = resolveComputeInvocation("parse", "/tmp/req.json", {
      mode: "binary",
      computeBinaryPath: binPath,
    });
    expect(binInv.mode).toBe("binary");
    expect(binInv.command).toEqual([binPath, "parse", "/tmp/req.json"]);

    const autoBinInv = resolveComputeInvocation("export", "/tmp/req.json", {
      mode: "auto",
      computeBinaryPath: binPath,
    });
    expect(autoBinInv.mode).toBe("binary");
    expect(autoBinInv.command).toEqual([binPath, "export", "/tmp/req.json"]);

    // Compiled mode (/$bunfs/ and /~BUN/) falls back to inkade-compute-<triple>[.exe].
    const tripleDir = makeTempDir("inkade-compute-triple-");
    const tripleBin = join(tripleDir, "inkade-compute-aarch64-apple-darwin");
    writeFileSync(tripleBin, "");
    const tripleInv = resolveComputeInvocation("parse", "/tmp/req.json", {
      mode: "auto",
      execPath: join(tripleDir, "inkade-sidecar-aarch64-apple-darwin"),
      moduleUrl: "file:///$bunfs/root/index.js",
      platform: "darwin",
    });
    expect(tripleInv.mode).toBe("binary");
    expect(tripleInv.entrypoint).toBe(tripleBin);

    const winDir = makeTempDir("inkade-compute-win-");
    const winTripleBin = join(winDir, "inkade-compute-x86_64-pc-windows-msvc.exe");
    writeFileSync(winTripleBin, "");
    const winInv = resolveComputeInvocation("pdf", "/tmp/req.json", {
      mode: "auto",
      execPath: join(winDir, "inkade-sidecar-x86_64-pc-windows-msvc.exe"),
      moduleUrl: "file:///~BUN/root/index.js",
      platform: "win32",
    });
    expect(winInv.mode).toBe("binary");
    expect(winInv.entrypoint).toBe(winTripleBin);

    // Missing compiled binary reports Unavailable containing expected siblingBinary path.
    const emptyDir = makeTempDir("inkade-compute-missing-");
    const expectedSibling = join(emptyDir, "inkade-compute");
    let unavailableErr: unknown = null;
    try {
      resolveComputeInvocation("export", "/tmp/req.json", {
        mode: "auto",
        execPath: join(emptyDir, "inkade-sidecar-aarch64-apple-darwin"),
        moduleUrl: "file:///$bunfs/root/index.js",
        platform: "darwin",
      });
    } catch (err) {
      unavailableErr = err;
    }
    expect(unavailableErr).toBeInstanceOf(ComputeJobError);
    expect((unavailableErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.Unavailable);
    expect((unavailableErr as ComputeJobError).message).toContain(expectedSibling);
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

  test("guardGardenHighlightOutput preserves HAST tree & style properties, bounds depth, and rejects unsafe keys", () => {
    const valid = guardGardenHighlightOutput({
      hast: {
        type: "root",
        children: [
          {
            type: "element",
            tagName: "pre",
            properties: { class: "shiki github-light", style: "background-color:#fff;color:#24292e" },
            children: [
              {
                type: "element",
                tagName: "code",
                properties: {},
                children: [
                  {
                    type: "element",
                    tagName: "span",
                    properties: { style: "color:#d73a49" },
                    children: [{ type: "text", value: "const" }],
                  },
                ],
              },
            ],
          },
        ],
      },
    });
    expect(valid?.hast?.type).toBe("root");
    const pre = valid?.hast?.children[0];
    expect(pre?.tagName).toBe("pre");
    expect(pre?.properties?.style).toBe("background-color:#fff;color:#24292e");
    const code = pre?.children?.[0];
    expect(code?.tagName).toBe("code");
    const span = code?.children?.[0];
    expect(span?.properties?.style).toBe("color:#d73a49");
    expect(span?.children?.[0]?.value).toBe("const");

    // Rejects prototype pollution keys.
    const polluted = JSON.parse(
      '{"hast":{"type":"root","children":[{"type":"element","tagName":"span","properties":{"__proto__":{"x":1}}}]}}',
    ) as unknown;
    expect(guardGardenHighlightOutput(polluted)).toBeNull();

    // Rejects nesting deeper than 16.
    let deep: Record<string, unknown> = { type: "text", value: "leaf" };
    for (let i = 0; i < 18; i += 1) {
      deep = { type: "element", tagName: "span", children: [deep] };
    }
    expect(guardGardenHighlightOutput({ hast: { type: "root", children: [deep] } })).toBeNull();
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

  test("job-export runs noop, garden_highlight, and docx in isolated subprocess", async () => {
    const dataDir = makeTempDir("inkade-compute-export-");
    const runner = makeRunner(dataDir);

    const probe = await runner.probeExportHealth();
    expect(probe.ok).toBe(true);
    if (probe.ok) expect(probe.summary?.probe).toBe("ok");

    const highlighted = await runner.highlightGardenCode("const answer: number = 42;", "ts");
    expect(highlighted.hast).not.toBeNull();
    const preNode = highlighted.hast?.children[0];
    expect(preNode?.tagName).toBe("pre");
    expect(typeof preNode?.properties?.style).toBe("string");
    const codeNode = preNode?.children?.[0];
    expect(codeNode?.tagName).toBe("code");
    const collectText = (node: typeof preNode): string => {
      if (!node) return "";
      if (node.type === "text") return node.value ?? "";
      return (node.children ?? []).map(collectText).join("");
    };
    expect(collectText(codeNode)).toContain("const answer: number = 42;");

    const docx = await runner.exportDocx({
      title: "Compute Export",
      markdown: "# Compute Export\n\nHello from **isolated** DOCX worker.\n",
      creator: "Inkade Test",
    });
    expect(docx.bytes.byteLength).toBeGreaterThan(100);
    // DOCX is a ZIP archive starting with PK\x03\x04.
    expect(Array.from(docx.bytes.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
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
      maxConcurrentHeavyJobs: 1,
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
      maxConcurrentHeavyJobs: 1,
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
      const okCode = await dispatchComputeEntry(["export", reqPath]);
      expect(okCode).toBe(0);
      expect(existsSync(envPath)).toBe(true);
      const badCode = await dispatchComputeEntry(["unknown-kind"]);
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
      maxConcurrentHeavyJobs: 1,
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
