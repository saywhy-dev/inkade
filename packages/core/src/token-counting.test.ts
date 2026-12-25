import { afterEach, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chunkEntityContent } from "./chunking.ts";
import { chunkEntityContent as chunkEntityContentComputeLite } from "./compute-lite.ts";
import {
  computeUtf8ByteLength,
  configureTokenCountingMode,
  countBpeTokens,
  countTokensForMode,
  estimateTokensPractical,
  estimateTokenUpperBound,
  getTokenCountingMode,
  MAX_BPE_COUNT_INPUT_CHARS,
  resetTokenCountingForTests,
  setBpeCodecLoaderForTests,
  splitTextByEstimatedTokens,
  truncateToTokenBudget,
  truncateToTokenBudgetEstimate,
  verifyBpeCodecResolvable,
  type BpeCodecApi,
} from "./token-counting.ts";

const CORE_SRC_DIR = resolve(import.meta.dir);

function hasSplitSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function makeSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function buildRandomAsciiGibberish(len: number): string {
  const alpha = "qxzjkpvmbwfrtyghdlnsceaoQXZJKPVMBWFRTYGHDLNSCEAO0123456789!@#$%^&*";
  const rand = makeSeededRandom(0x5eed1234);
  let out = "";
  for (let i = 0; i < len; i += 1) {
    out += alpha[Math.floor(rand() * alpha.length)] ?? "x";
  }
  return out;
}

const CALIBRATION_CORPUS: readonly (readonly [category: string, text: string])[] = [
  [
    "en_prose",
    "Inkade is a local-first knowledge kernel designed for calm engineering teams and autonomous coding agents. It combines Markdown articles, structured outlines, task tracking, and full-text search inside a single SQLite database with strict server-side scope enforcement. ".repeat(7),
  ],
  [
    "zh_common",
    "知识库需要把离线同步、权限边界、增量分块与全文检索统一在一个稳定的内核里，避免在前端、服务端和移动端重复实现不同版本的过滤逻辑与数据校验规则。".repeat(10),
  ],
  ["zh_rare_cjk", "䶮𠮷𠀀𪚥龥𰻝靐龘齉麤𡈼𢆡𣗊𤅶𥅈𦈡𧆨𨉖𩇔".repeat(12)],
  [
    "ja_ko",
    "知識ベースとローカルファースト同期エンジンを組み合わせて、安全な検索と高速な編集体験を提供します。로컬 퍼스트 지식 관리 커널은 빠른 검색과 명확한 권한 경계를 제공합니다.".repeat(6),
  ],
  [
    "zh_en_mixed",
    "Sync V4 使用 push-before-pull 协议，通过 cursor pagination 和 CVR reconciliation 保持多端最终一致性；同时严格执行 fail-closed SQL Scope Pushdown。".repeat(10),
  ],
  ["emoji_zwj", "👨‍👩‍👧‍👦 🏳️‍🌈 👩🏽‍🔬 🚀🎉✨🔥💡🛠️📦🔍".repeat(15)],
  [
    "json_uuid",
    JSON.stringify(
      Array.from({ length: 25 }, (_, i) => ({
        id: `550e8400-e29b-41d4-a716-44665544${String(i).padStart(4, "0")}`,
        kind: "document",
        score: 0.9123,
      })),
    ),
  ],
  [
    "json_pretty",
    JSON.stringify(
      {
        workspace: "ws_default",
        items: Array.from({ length: 20 }, (_, i) => ({
          id: `doc_${i}`,
          title: `Architecture Note ${i}`,
          tags: ["sync", "rag"],
        })),
      },
      null,
      2,
    ),
  ],
  [
    "code_ts",
    "export function reconcileScope(items: readonly string[], allowlist: ReadonlySet<string>): string[] { return items.filter((id) => allowlist.has(id)).map((id) => id.trim()); }\n".repeat(18),
  ],
  [
    "code_py_sql",
    "SELECT e.entity_id, e.heading_path, e.token_count FROM entity_chunks e JOIN entity_roots r ON r.type_id = e.scope_root_type_id AND r.id = e.scope_root_id WHERE r.trashed_at IS NULL AND e.space_id IN (?, ?, ?);\n".repeat(10),
  ],
  [
    "punct_md_table",
    "| Metric | Value | Note |\n| :--- | ---: | :--- |\n| P95 | 18.4ms | <= 100ms |\n| Ratio | 1.24x | [ok] |\n".repeat(6),
  ],
  ["adversarial_mix", "的a构aZ\n是\\{a{架é架{的é的}あ𠮷0架|a构a\nq|한架🎉的𪚥a是".repeat(16)],
  [
    "long_16k_zh_en",
    "Sync V4 协议保证离线优先与严格权限边界，every chunk stays deterministic across Darwin and Linux workers. ".repeat(400),
  ],
  ["random_ascii_gib", buildRandomAsciiGibberish(1200)],
  ["caps_sentence", "The QUICK BROWN FOX JUMPS OVER THE LAZY DOG. ".repeat(200)],
  ["punct_dense_simple", "a!b@c#d$e%f^g&h*i(j)k".repeat(100)],
  ["punct_dense_mixed", "CJ}vcP\\}jt\"Y p'g:R+:V".repeat(50)],
  [
    "camel_code",
    "const userId = getUserById(requestId);\nfunction parseHttpResponseJson(payload: unknown): ParsedResult { return validatePayload(payload); }\n".repeat(200),
  ],
  ["camel_ident", "camelCaseIdentifierName".repeat(500)],
];

afterEach(() => {
  resetTokenCountingForTests();
});

async function runSubprocessToFiles(script: string): Promise<{
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}> {
  const dir = mkdtempSync(join(tmpdir(), "inkade-tok-sub-"));
  const stdoutPath = join(dir, "stdout.txt");
  const stderrPath = join(dir, "stderr.txt");
  try {
    const proc = Bun.spawn([process.execPath, "-e", script], {
      stdout: Bun.file(stdoutPath),
      stderr: Bun.file(stderrPath),
    });
    const exitCode = await proc.exited;
    return {
      exitCode,
      stdout: await Bun.file(stdoutPath).text(),
      stderr: await Bun.file(stderrPath).text(),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("token-counting dual-role contract & default estimate mode", () => {
  test("default mode is pure read-only 'estimate' and never loads gpt-tokenizer in a clean subprocess", async () => {
    const tokenEntry = resolve(CORE_SRC_DIR, "token-counting.ts");
    const computeLiteEntry = resolve(CORE_SRC_DIR, "compute-lite.ts");
    const chunkingEntry = resolve(CORE_SRC_DIR, "chunking.ts");
    const result = await runSubprocessToFiles(`
import { getTokenCountingMode, countBpeTokens, truncateToTokenBudget } from ${JSON.stringify(tokenEntry)};
import { chunkEntityContent as chunkLite } from ${JSON.stringify(computeLiteEntry)};
import { chunkEntityContent as chunkFull } from ${JSON.stringify(chunkingEntry)};

const modeBefore = getTokenCountingMode();
const sample = "Sync V4 离线同步协议 䶮𠮷👨‍👩‍👧‍👦 " + "word ".repeat(300);
const count = countBpeTokens(sample);
const truncated = truncateToTokenBudget(sample, 48);
const liteChunks = chunkLite({
  entityType: "document",
  entityId: "doc_sub_1",
  title: "Subprocess Check",
  kind: "article",
  contentMarkdown: Array.from({ length: 40 }, (_, i) => "Paragraph " + i + ": " + sample.slice(0, 80)).join("\\n\\n"),
});
const fullChunks = chunkFull({
  entityType: "document",
  entityId: "doc_sub_1",
  title: "Subprocess Check",
  kind: "article",
  contentMarkdown: Array.from({ length: 40 }, (_, i) => "Paragraph " + i + ": " + sample.slice(0, 80)).join("\\n\\n"),
});
const modeAfter = getTokenCountingMode();
const loadedTokenizer = Object.keys(require.cache).filter((k) => k.includes("gpt-tokenizer"));
process.stdout.write(JSON.stringify({
  modeBefore,
  modeAfter,
  count,
  truncatedLen: truncated.length,
  liteCount: liteChunks.length,
  equalDrafts: JSON.stringify(liteChunks) === JSON.stringify(fullChunks),
  loadedTokenizer,
}));
`);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const parsed = JSON.parse(result.stdout) as {
      modeBefore: string;
      modeAfter: string;
      count: number;
      truncatedLen: number;
      liteCount: number;
      equalDrafts: boolean;
      loadedTokenizer: string[];
    };
    expect(parsed.modeBefore).toBe("estimate");
    expect(parsed.modeAfter).toBe("estimate");
    expect(parsed.count).toBeGreaterThan(0);
    expect(parsed.truncatedLen).toBeGreaterThan(0);
    expect(parsed.liteCount).toBeGreaterThan(0);
    expect(parsed.equalDrafts).toBe(true);
    expect(parsed.loadedTokenizer).toEqual([]);
  });

  test("configureTokenCountingMode('bpe') verifies resolvability without loading vocab; first count lazily loads and fails closed on bad codecs", () => {
    expect(getTokenCountingMode()).toBe("estimate");

    // Test seam proves zero loader calls at configure time.
    let loaderCalls = 0;
    setBpeCodecLoaderForTests(() => {
      loaderCalls += 1;
      return null;
    });
    expect(verifyBpeCodecResolvable()).toBe(true);
    expect(configureTokenCountingMode("bpe")).toBe("bpe");
    expect(getTokenCountingMode()).toBe("bpe");
    expect(loaderCalls).toBe(0);

    // First actual count/truncation triggers the real lazy load and fails closed.
    expect(() => countBpeTokens("hello world")).toThrow(/gpt-tokenizer\/encoding\/cl100k_base/);
    expect(loaderCalls).toBe(1);
    expect(() =>
      chunkEntityContent(
        {
          entityType: "document",
          entityId: "doc_fail_closed",
          title: "Fail",
          contentMarkdown: "Hello world",
        },
        { tokenCounter: "bpe" },
      ),
    ).toThrow(/gpt-tokenizer\/encoding\/cl100k_base/);
    // Explicit mode count also triggers requireBpeCodec and fails closed.
    expect(() => countTokensForMode("hello", "bpe")).toThrow(/gpt-tokenizer\/encoding\/cl100k_base/);

    setBpeCodecLoaderForTests(() => {
      loaderCalls += 1;
      throw new Error("missing module boom");
    });
    expect(configureTokenCountingMode("bpe")).toBe("bpe");
    expect(() => countBpeTokens("hello")).toThrow(/gpt-tokenizer\/encoding\/cl100k_base/);

    setBpeCodecLoaderForTests(() => ({}) as BpeCodecApi);
    expect(configureTokenCountingMode("bpe")).toBe("bpe");
    expect(() => countBpeTokens("hello")).toThrow(/gpt-tokenizer\/encoding\/cl100k_base/);

    resetTokenCountingForTests();
    expect(configureTokenCountingMode("bpe")).toBe("bpe");
    expect(getTokenCountingMode()).toBe("bpe");
    expect(countBpeTokens("hello world")).toBe(2);
    expect(configureTokenCountingMode("estimate")).toBe("estimate");
    expect(getTokenCountingMode()).toBe("estimate");
  });

  test("bpe startup performs zero vocabulary loads; first countBpeTokens loads once and caches", async () => {
    const realCodec = await import("gpt-tokenizer/encoding/cl100k_base");
    let loaderCalls = 0;
    setBpeCodecLoaderForTests(() => {
      loaderCalls += 1;
      return {
        countTokens: realCodec.countTokens,
        encode: realCodec.encode,
        decode: realCodec.decode,
      };
    });
    configureTokenCountingMode("bpe");
    expect(getTokenCountingMode()).toBe("bpe");
    expect(loaderCalls).toBe(0);

    expect(countBpeTokens("hello world")).toBe(2);
    expect(loaderCalls).toBe(1);
    expect(countBpeTokens("hello world")).toBe(2);
    expect(loaderCalls).toBe(1);
  });

  test("truncateToTokenBudgetEstimate uses the calibrated estimate ruler, respects budget, caps overrun, and never splits surrogates", async () => {
    const cl100k = await import("gpt-tokenizer/encoding/cl100k_base");
    const limits = [0, 1, 2, 3, 4, 8, 16, 32, 64, 128, 256, 512];
    let estimateViolations = 0;
    let overrunViolations = 0;
    let splitSurrogates = 0;
    let checked = 0;

    for (const [, text] of CALIBRATION_CORPUS) {
      for (const limit of limits) {
        const out = truncateToTokenBudgetEstimate(text, limit);
        const actual = out ? cl100k.countTokens(out) : 0;
        checked += 1;
        if (estimateTokensPractical(out) > limit) estimateViolations += 1;
        // Normal/mixed text capacity is calibrated within a 1.15x overrun ceiling once the
        // tiny-budget (<=8 token) prefix approximation granularity no longer dominates.
        if (limit >= 16 && actual > Math.ceil(limit * 1.15)) overrunViolations += 1;
        if (hasSplitSurrogate(out)) splitSurrogates += 1;
      }
    }

    const alphabet = [
      "a", "q", "Z", "0", " ", "\n", "{", "}", "\\", "|",
      "é", "的", "是", "架", "构", "あ", "한", "䶮", "𠮷", "𪚥", "🎉",
    ];
    const rand = makeSeededRandom(0xc0ffee);
    for (let i = 0; i < 200; i += 1) {
      const len = 12 + Math.floor(rand() * 80);
      let s = "";
      for (let j = 0; j < len; j += 1) {
        s += alphabet[Math.floor(rand() * alphabet.length)] ?? "a";
      }
      for (const limit of [16, 32, 64]) {
        const out = truncateToTokenBudgetEstimate(s, limit);
        const actual = out ? cl100k.countTokens(out) : 0;
        checked += 1;
        if (estimateTokensPractical(out) > limit) estimateViolations += 1;
        if (actual > Math.ceil(limit * 1.15)) overrunViolations += 1;
        if (hasSplitSurrogate(out)) splitSurrogates += 1;
      }
      expect(estimateTokensPractical(s)).toBeLessThanOrEqual(estimateTokenUpperBound(s));
    }

    // Lone surrogates remain safely sliced by estimate weight without splitting pairs.
    expect(truncateToTokenBudgetEstimate("\ud800", 2)).toBe("");
    expect(truncateToTokenBudgetEstimate("\ud800", 3)).toBe("\ud800");
    expect(truncateToTokenBudgetEstimate("\ud83d\ude80", 3)).toBe("");
    expect(truncateToTokenBudgetEstimate("\ud83d\ude80", 4)).toBe("\ud83d\ude80");

    // Explicit byte cap remains available only when passed directly.
    const byteCapped = truncateToTokenBudgetEstimate("one two three four five six", 64, 8);
    expect(computeUtf8ByteLength(byteCapped)).toBeLessThanOrEqual(8);
    expect(estimateTokensPractical(byteCapped)).toBeLessThanOrEqual(64);

    expect(checked).toBe(CALIBRATION_CORPUS.length * limits.length + 200 * 3);
    expect(estimateViolations).toBe(0);
    expect(overrunViolations).toBe(0);
    expect(splitSurrogates).toBe(0);
  });

  test("120-token estimate truncation keeps normal capacity and pathology overrun <=1.15x", async () => {
    const cl100k = await import("gpt-tokenizer/encoding/cl100k_base");
    const budget = 120;
    const texts = new Map(CALIBRATION_CORPUS);
    const capacityTargets: readonly (readonly [string, number])[] = [
      ["en_prose", 0.75],
      ["zh_common", 0.75],
      ["code_ts", 0.75],
      ["json_uuid", 0.75],
      ["code_py_sql", 0.75],
      ["ja_ko", 0.75],
      ["emoji_zwj", 0.75],
      ["camel_code", 0.7],
      ["camel_ident", 0.75],
    ];
    for (const [category, minCapacity] of capacityTargets) {
      const text = texts.get(category);
      expect(text).toBeDefined();
      const truncated = truncateToTokenBudget(text ?? "", budget);
      const actual = cl100k.countTokens(truncated);
      expect(estimateTokensPractical(truncated)).toBeLessThanOrEqual(budget);
      expect(actual).toBeGreaterThanOrEqual(Math.ceil(budget * minCapacity));
      expect(actual).toBeLessThanOrEqual(Math.ceil(budget * 1.15));
    }

    const pathologies = [
      "a1".repeat(500),
      "a3f9c2e1b7d4086f5c9a1e2d3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e".repeat(20),
      "TWFuIGlzIGRpc3Rpbmd1aXNoZWQsIG5vdCBvbmx5IGJ5IGhpcyByZWFzb24sIGJ1dCBieSB0aGlzIHNpbmd1bGFyIHBhc3Npb24gZnJvbSBvdGhlciBhbmltYWxzLCB3aGljaCBpcyBhIGx1c3Qgb2YgdGhlIG1pbmQsIHRoYXQgYnkgYSBwZXJ2ZXJzaXR5IG9mIGRlbGlnaHRzIGluIHRoZSBjb250aW51YWwgam9sbGl0eSBhbmQgdW5yZW1pdHRpbmcgbG92ZSBvZiBzZW5zdWFsIHBsZWFzdXJlLCB3aGljaCBpcyBhIHBhc3Npb24gb2YgdGhlIHNvdWwgYXMgdGhlIGZvb2Qgb2YgdGhlIG1pbmQu ".repeat(10),
      "https://example.com/api/v1/resources/TWFuIGlzIGRpc3Rpbmd1aXNoZWQabc123XYZ?token=abcdef0123456789".repeat(12),
      "xqKzVbNmLpRtYwHsJdFgQcXzVbNm".repeat(60),
      "a b c d e f g h i j k l m n o p q r s t u v w x y z 0 1 2 3 4 5 6 7 8 9 ".repeat(30),
      "The QUICK BROWN FOX JUMPS OVER THE LAZY DOG. ".repeat(200),
      "a!b@c#d$e%f^g&h*i(j)k".repeat(100),
      "CJ}vcP\\}jt\"Y p'g:R+:V".repeat(50),
    ];
    for (const text of pathologies) {
      const est = estimateTokensPractical(text);
      const actual = cl100k.countTokens(text);
      expect(actual / est).toBeLessThanOrEqual(1.15);

      const truncated = truncateToTokenBudget(text, 120);
      const truncatedActual = cl100k.countTokens(truncated);
      expect(estimateTokensPractical(truncated)).toBeLessThanOrEqual(120);
      expect(truncatedActual).toBeLessThanOrEqual(Math.ceil(120 * 1.15));
    }
  });

  test("estimateTokensPractical stays calibrated and bounded by UTF-8 bytes", async () => {
    const cl100k = await import("gpt-tokenizer/encoding/cl100k_base");
    const realWorldBandCats = new Set([
      "en_prose",
      "zh_common",
      "zh_en_mixed",
      "emoji_zwj",
      "json_uuid",
      "json_pretty",
      "code_ts",
      "code_py_sql",
      "punct_md_table",
      "long_16k_zh_en",
    ]);

    expect(estimateTokensPractical("")).toBe(0);
    expect(estimateTokenUpperBound("")).toBe(0);

    for (const [cat, text] of CALIBRATION_CORPUS) {
      const actual = cl100k.countTokens(text);
      const est = estimateTokensPractical(text);
      const upper = estimateTokenUpperBound(text);
      const ratio = est / actual;
      expect(est).toBeGreaterThanOrEqual(1);
      expect(est).toBeLessThanOrEqual(upper);
      if (realWorldBandCats.has(cat)) {
        expect(ratio).toBeGreaterThanOrEqual(0.95);
        expect(ratio).toBeLessThanOrEqual(1.75);
      }
    }
  });

  test("bpe truncation re-verifies decoded prefixes and maxUtf8Bytes uses the active BPE counter", () => {
    configureTokenCountingMode("bpe");
    const tricky = truncateToTokenBudget("|,\nhx_en", 1);
    expect(countBpeTokens(tricky)).toBeLessThanOrEqual(1);
    const byteCapped = truncateToTokenBudget("U@js", 2, 3);
    expect(countBpeTokens(byteCapped)).toBeLessThanOrEqual(2);
    expect(computeUtf8ByteLength(byteCapped)).toBeLessThanOrEqual(3);

    const rand = makeSeededRandom(0x445566);
    const alpha = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,!?()[]{}<>/\\|+-=_*&^%$#@~`\"':;\n\t";
    for (let iter = 0; iter < 500; iter += 1) {
      const len = 2 + Math.floor(rand() * 20);
      let s = "";
      for (let j = 0; j < len; j += 1) s += alpha[Math.floor(rand() * alpha.length)] ?? "a";
      const limit = 1 + Math.floor(rand() * 10);
      const out = truncateToTokenBudget(s, limit);
      expect(countBpeTokens(out)).toBeLessThanOrEqual(limit);
      const bytes = 1 + Math.floor(rand() * 20);
      const capped = truncateToTokenBudget(s, limit, bytes);
      expect(countBpeTokens(capped)).toBeLessThanOrEqual(limit);
      expect(computeUtf8ByteLength(capped)).toBeLessThanOrEqual(bytes);
    }
  });

  test("bpe mode segments inputs > MAX_BPE_COUNT_INPUT_CHARS instead of falling back to rough estimates", async () => {
    const cl100k = await import("gpt-tokenizer/encoding/cl100k_base");
    configureTokenCountingMode("bpe");

    const spacedLong = "Sync V4 离线同步协议 alpha beta gamma 🚀\n".repeat(700);
    expect(spacedLong.length).toBeGreaterThan(MAX_BPE_COUNT_INPUT_CHARS);
    const exactSpaced = cl100k.countTokens(spacedLong);
    expect(countBpeTokens(spacedLong)).toBe(exactSpaced);

    const noSpaceLong = "x".repeat(MAX_BPE_COUNT_INPUT_CHARS + 5_000);
    const exactNoSpace = cl100k.countTokens(noSpaceLong);
    const segmentedNoSpace = countBpeTokens(noSpaceLong);
    expect(Math.abs(segmentedNoSpace - exactNoSpace)).toBeLessThanOrEqual(4);

    const truncLimit = 1_200;
    const truncated = truncateToTokenBudget(spacedLong, truncLimit);
    expect(truncated.length).toBeGreaterThan(0);
    expect(hasSplitSurrogate(truncated)).toBe(false);
    expect(cl100k.countTokens(truncated)).toBeLessThanOrEqual(truncLimit);
    expect(spacedLong.startsWith(truncated)).toBe(true);
  });

  test("splitTextByEstimatedTokens and compute-lite chunkEntityContent respect estimate-only bounds", () => {
    const cjkLong = "离线优先知识内核需要稳定的分块边界与代理对安全切片𪚥🎉".repeat(120);
    const segments = splitTextByEstimatedTokens(cjkLong, 220, 32);
    expect(segments.length).toBeGreaterThan(3);
    for (const seg of segments) {
      expect(seg.length).toBeGreaterThan(0);
      expect(hasSplitSurrogate(seg)).toBe(false);
      expect(estimateTokensPractical(seg)).toBeLessThanOrEqual(220);
    }

    const drafts = chunkEntityContentComputeLite({
      entityType: "document",
      entityId: "doc_lite_1",
      title: "Lite Chunk",
      kind: "article",
      contentMarkdown: cjkLong,
    });
    expect(drafts.length).toBeGreaterThan(1);
    expect(drafts.every((d) => d.tokenCount === estimateTokensPractical(d.contentText))).toBe(true);

    expect(() =>
      chunkEntityContentComputeLite(
        {
          entityType: "document",
          entityId: "doc_lite_reject",
          title: "Reject BPE",
          kind: "article",
          contentMarkdown: "hello",
        },
        { tokenCounter: "bpe" },
      ),
    ).toThrow(/only supports tokenCounter "estimate"/);
  });

  test("splitTextByEstimatedTokens preserves every token when overlapTokens is 0", () => {
    const words = Array.from({ length: 3000 }, (_, i) => `w${i}`);
    const segments = splitTextByEstimatedTokens(words.join(" "), 520, 0);
    expect(segments.length).toBeGreaterThan(1);
    const rejoined = segments.join(" ").split(/\s+/).filter(Boolean);
    expect(rejoined).toEqual(words);
  });

  test("[P3c-L] loadDefaultBpeCodec resolves cl100k_base via packages/core/package.json anchors from isolated dist layouts", async () => {
    const tokenEntry = resolve(CORE_SRC_DIR, "token-counting.ts");
    const realTokenizerPkg = realpathSync(resolve(CORE_SRC_DIR, "../node_modules/gpt-tokenizer"));
    const tempRoot = mkdtempSync(join(tmpdir(), "inkade-bpe-dist-"));
    try {
      const distDir = join(tempRoot, "apps/server/dist");
      const serverDir = join(tempRoot, "apps/server");
      const coreDir = join(tempRoot, "packages/core");
      const emptyCacheDir = join(tempRoot, "empty-bun-cache");
      mkdirSync(distDir, { recursive: true });
      mkdirSync(join(coreDir, "node_modules"), { recursive: true });
      mkdirSync(emptyCacheDir, { recursive: true });
      writeFileSync(join(tempRoot, "package.json"), JSON.stringify({ name: "isolated-dist-test", private: true }), "utf8");
      writeFileSync(join(coreDir, "package.json"), JSON.stringify({ name: "@inkade/core", type: "module" }), "utf8");
      symlinkSync(realTokenizerPkg, join(coreDir, "node_modules/gpt-tokenizer"));

      const isolatedEnv = {
        ...process.env,
        HOME: emptyCacheDir,
        BUN_INSTALL: emptyCacheDir,
        BUN_INSTALL_CACHE_DIR: emptyCacheDir,
        NODE_ENV: "production",
      };
      const runIsolated = async (entry: string) => {
        const proc = Bun.spawn([process.execPath, "--no-install", entry], {
          cwd: tempRoot,
          env: isolatedEnv,
          stdout: "pipe",
          stderr: "pipe",
        });
        const [stdout, stderr, exitCode] = await Promise.all([
          Bun.readableStreamToText(proc.stdout),
          Bun.readableStreamToText(proc.stderr),
          proc.exited,
        ]);
        return { stdout, stderr, exitCode };
      };

      const buildRes = await Bun.build({
        entrypoints: [tokenEntry],
        outdir: distDir,
        target: "bun",
        format: "esm",
      });
      expect(buildRes.success).toBe(true);
      const bundledPath = join(distDir, "token-counting.js");

      // 3-level anchor: <root>/apps/server/dist/probe.mjs -> ../../../packages/core/package.json
      const distProbe = join(distDir, "probe.mjs");
      writeFileSync(
        distProbe,
        `import { configureTokenCountingMode, countBpeTokens } from "./token-counting.js";
const mode = configureTokenCountingMode("bpe");
process.stdout.write(JSON.stringify({ mode, count: countBpeTokens("hello world") }));\n`,
        "utf8",
      );
      const distRes = await runIsolated(distProbe);
      expect(distRes.exitCode).toBe(0);
      expect(distRes.stderr).toBe("");
      expect(JSON.parse(distRes.stdout)).toEqual({ mode: "bpe", count: 2 });

      // 2-level anchor: <root>/apps/server/probe.mjs -> ../../packages/core/package.json
      const serverBundlePath = join(serverDir, "token-counting.js");
      writeFileSync(serverBundlePath, await Bun.file(bundledPath).text(), "utf8");
      const serverProbe = join(serverDir, "probe.mjs");
      writeFileSync(
        serverProbe,
        `import { configureTokenCountingMode, countBpeTokens } from "./token-counting.js";
const mode = configureTokenCountingMode("bpe");
process.stdout.write(JSON.stringify({ mode, count: countBpeTokens("hello world") }));\n`,
        "utf8",
      );
      const serverRes = await runIsolated(serverProbe);
      expect(serverRes.exitCode).toBe(0);
      expect(serverRes.stderr).toBe("");
      expect(JSON.parse(serverRes.stdout)).toEqual({ mode: "bpe", count: 2 });

      // Fail-closed when no anchor can resolve gpt-tokenizer/encoding/cl100k_base.
      rmSync(coreDir, { recursive: true, force: true });
      const failProbe = join(distDir, "fail-probe.mjs");
      writeFileSync(
        failProbe,
        `import { configureTokenCountingMode } from "./token-counting.js";
try {
  configureTokenCountingMode("bpe");
  process.stdout.write(JSON.stringify({ threw: false }));
} catch (err) {
  process.stdout.write(JSON.stringify({
    threw: true,
    message: err instanceof Error ? err.message : String(err),
    hasCause: err instanceof Error && err.cause !== undefined,
  }));
}\n`,
        "utf8",
      );
      const failRes = await runIsolated(failProbe);
      expect(failRes.exitCode).toBe(0);
      expect(failRes.stderr).toBe("");
      const failParsed = JSON.parse(failRes.stdout) as { threw: boolean; message: string; hasCause: boolean };
      expect(failParsed.threw).toBe(true);
      expect(failParsed.message).toContain("gpt-tokenizer/encoding/cl100k_base");
      expect(failParsed.hasCause).toBe(true);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
