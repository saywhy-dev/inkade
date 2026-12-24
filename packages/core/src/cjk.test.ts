import { describe, expect, test } from "bun:test";
import {
  buildFtsMatchQuery,
  buildFtsQueryPlan,
  encodeEmojiToken,
  extractFtsSearchTerms,
  rewriteWikilinksTitle,
  tokenizeForFtsIndex,
  tokenizeForSearch,
} from "./index.ts";

describe("CJK search tokenization and query builder", () => {
  test("indexes Chinese unigrams, bigrams, and segmented words alongside Latin words", () => {
    const tokens = tokenizeForSearch("知识库架构设计 RAG Pipeline v2");
    expect(tokens).toContain("知");
    expect(tokens).toContain("识");
    expect(tokens).toContain("知识");
    expect(tokens).toContain("识库");
    expect(tokens).toContain("架构");
    expect(tokens).toContain("rag");
    expect(tokens).toContain("pipeline");
    expect(tokens).toContain("v2");
  });

  test("builds FTS5 MATCH queries for 1/2/3+ char CJK, mixed CJK+Latin, and English prefixes", () => {
    expect(buildFtsMatchQuery("知")).toBe('"知"');
    expect(buildFtsMatchQuery("知识")).toBe('"知识"');
    expect(buildFtsMatchQuery("知识库")).toBe('"知识" "识库"');
    expect(buildFtsMatchQuery("知识库检索")).toBe('"知识" "识库" "库检" "检索"');
    expect(buildFtsMatchQuery("RAG检索")).toBe('"rag"* "检索"');
    expect(buildFtsMatchQuery('C++ "foo-bar"')).toBe('"c"* "foo" "bar"*');
    expect(buildFtsMatchQuery("_")).toBe('"_"*');
    expect(buildFtsMatchQuery("   ")).toBeNull();
  });

  test("splits camelCase and snake_case identifiers in canonical FTS tokenizer and query builder", () => {
    const tokens = tokenizeForFtsIndex("useSyncEngine_v3");
    expect(tokens).toContain("use");
    expect(tokens).toContain("sync");
    expect(tokens).toContain("engine");
    expect(tokens).toContain("v");
    expect(tokens).toContain("3");
    expect(tokens).toContain("usesyncenginev3");
    expect(tokens).toContain("usesyncengine_v3");
    expect(buildFtsMatchQuery("useSyncEngine_v3")).toBe('"use" "sync" "engine" "v" "3"');
    expect(buildFtsMatchQuery("rperf1normalhit")).toBe('"rperf" "1" "normalhit"*');
    expect(buildFtsMatchQuery("http2")).toBe('"http" "2"');
    expect(buildFtsMatchQuery("useSyncEng")).toBe('"use" "sync" "eng"*');
    expect(buildFtsMatchQuery("sync")).toBe('"sync"*');

    const hugeToken = `alpha_${"x".repeat(100_000)}`;
    expect(tokenizeForFtsIndex(hugeToken, { preserveOversizedTokens: true }).length).toBeLessThanOrEqual(
      hugeToken.length + 128,
    );
    expect(tokenizeForFtsIndex(hugeToken)).toBe("");
  });

  test("bounds oversized queries and keeps tail CJK tokens searchable on 2 MiB documents", () => {
    const hugeNoSpace = buildFtsMatchQuery("a".repeat(2_097_152));
    expect(hugeNoSpace).not.toBeNull();
    expect((hugeNoSpace ?? "").length).toBeLessThanOrEqual(512);
    expect(hugeNoSpace).toMatch(/^"a+"\*/);

    const manyDistinct = buildFtsMatchQuery(
      Array.from({ length: 2_000 }, (_, i) => `tok${i}`).join(" "),
    );
    expect(manyDistinct).not.toBeNull();
    const clauses = (manyDistinct ?? "").split(" ");
    expect(clauses.length).toBeLessThanOrEqual(32);
    expect((manyDistinct ?? "").length).toBeLessThanOrEqual(512);

    const cjkTailDoc = `${"甲乙丙丁戊己庚辛\n".repeat(80_000)}末行独有中文词组标记`;
    const tokens = tokenizeForSearch(cjkTailDoc);
    expect(tokens).toContain("末行");
    expect(tokens).toContain("独有");
    expect(tokens).toContain("标记");

    // 2 MiB single contiguous CJK run preserves head + tail recall under bounded maxTokens
    const headRun = Array.from({ length: 4_000 }, (_, i) => String.fromCharCode(0x4e00 + (i % 2_000))).join("");
    const middlePad = "一".repeat(1_900_000);
    const tailRun = "末尾独有锚点词组";
    const hugeSingleCjk = `${headRun}${middlePad}${tailRun}`;
    const ftsTokens = tokenizeForFtsIndex(hugeSingleCjk);
    expect(ftsTokens).toContain("末尾");
    expect(ftsTokens).toContain("锚点");
    expect(ftsTokens).toContain(headRun.slice(0, 2));
  });

  test("F-P2-16 indexes and queries emoji clusters while keeping raw emoji in search tokens and terms", () => {
    expect(encodeEmojiToken("🚀")).toBe("emoji1f680");
    expect(encodeEmojiToken("❤️")).toBe("emoji2764");
    expect(encodeEmojiToken("👨‍💻")).toBe("emoji1f468x200dx1f4bb");

    const ftsIndex = tokenizeForFtsIndex("部署 🚀🔥 和 ❤️ 完成");
    expect(ftsIndex).toContain("emoji1f680");
    expect(ftsIndex).toContain("emoji1f525");
    expect(ftsIndex).toContain("emoji2764");

    expect(buildFtsMatchQuery("🚀")).toBe('"emoji1f680"');
    expect(buildFtsMatchQuery("部署 🚀🔥")).toBe('"部署" "emoji1f680" "emoji1f525"');
    const plan = buildFtsQueryPlan("部署 🚀");
    expect(plan?.matchExpr).toBe('"部署" "emoji1f680"');
    expect(plan?.terms).toContain("🚀");

    expect(tokenizeForSearch("发布 🚀 进展")).toContain("🚀");
    expect(extractFtsSearchTerms("发布 🚀 进展")).toContain("🚀");
  });

  test("rewriteWikilinksTitle updates prose wikilinks while ignoring code blocks", () => {
    const input = [
      "# Notes",
      "",
      "Check [[Old Title]] and [[Old Title#overview|Overview Alias]] and [[old-title]].",
      "",
      "```md",
      "Keep [[Old Title]] inside code untouched.",
      "```",
      "",
      "Inline `[[Old Title]]` stays untouched.",
    ].join("\n");

    const res = rewriteWikilinksTitle(input, "Old Title", "old-title", "New Title");
    expect(res.changed).toBe(true);
    expect(res.markdown).toContain("Check [[New Title]] and [[New Title#overview|Overview Alias]] and [[New Title]].");
    expect(res.markdown).toContain("Keep [[Old Title]] inside code untouched.");
    expect(res.markdown).toContain("Inline `[[Old Title]]` stays untouched.");
  });
});
