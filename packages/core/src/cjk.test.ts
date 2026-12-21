import { describe, expect, test } from "bun:test";
import {
  buildFtsMatchQuery,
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
