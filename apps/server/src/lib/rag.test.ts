import { describe, expect, test } from "bun:test";
import { DEFAULT_LOCAL_EMBEDDING_DIMENSIONS, fnv1a32, hashTextForEmbedding, tokenizeForSearch } from "@inkade/core";
import {
  computeLocalTextEmbedding,
  computeRrfFusion,
  cosineSimilarity,
} from "./rag.ts";

describe("apps/server rag utilities", () => {
  test("cosineSimilarity handles identical, orthogonal, mismatched, and zero vectors", () => {
    expect(cosineSimilarity([1, 0, 0], [1, 0, 0])).toBeCloseTo(1, 6);
    expect(cosineSimilarity([1, 0, 0], [0, 1, 0])).toBeCloseTo(0, 6);
    expect(cosineSimilarity([1, 0], [-1, 0])).toBeCloseTo(-1, 6);
    expect(cosineSimilarity([1, 2], [1, 2, 3])).toBe(0);
    expect(cosineSimilarity([], [])).toBe(0);
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
  });

  test("computeLocalTextEmbedding is deterministic, normalized, and captures CJK & Latin overlap", () => {
    const v1 = computeLocalTextEmbedding("Inkade 语义检索与向量融合 RRF", 128);
    const v1Repeat = computeLocalTextEmbedding("Inkade 语义检索与向量融合 RRF", 128);
    const vRelated = computeLocalTextEmbedding("语义检索 RRF 算法与 Inkade 文档", 128);
    const vUnrelated = computeLocalTextEmbedding("香蕉苹果橘子超市购物清单", 128);

    expect(v1).toHaveLength(128);
    expect(v1).toEqual(v1Repeat);

    const norm = Math.sqrt(v1.reduce((acc, x) => acc + x * x, 0));
    expect(norm).toBeCloseTo(1, 4);

    const simRelated = cosineSimilarity(v1, vRelated);
    const simUnrelated = cosineSimilarity(v1, vUnrelated);
    expect(simRelated).toBeGreaterThan(simUnrelated);
    expect(simRelated).toBeGreaterThan(0.3);

    expect(computeLocalTextEmbedding("   ", 64).every((n) => n === 0)).toBe(true);
    expect(hashTextForEmbedding("abc")).toBe(hashTextForEmbedding("abc"));
    expect(hashTextForEmbedding("abc")).not.toBe(hashTextForEmbedding("abd"));
  });

  test("computeLocalTextEmbedding stays bit-identical across ASCII, CJK, and emoji surrogate pairs", () => {
    const referenceEmbedding = (text: string, dimensions = DEFAULT_LOCAL_EMBEDDING_DIMENSIONS): number[] => {
      const dim = Math.max(1, Math.floor(dimensions));
      const vec = new Array<number>(dim).fill(0);
      const counts = new Map<string, number>();
      const tokenized = tokenizeForSearch(text.slice(0, 20_000));
      if (!tokenized) return vec;
      for (const token of tokenized.split(/\s+/).filter(Boolean)) {
        const weight = Array.from(token).length <= 1 ? 0.65 : 1.35;
        counts.set(`t:${token}`, (counts.get(`t:${token}`) ?? 0) + weight);
        if (/^[a-z0-9_]+$/.test(token) && token.length >= 4) {
          for (let i = 0; i <= token.length - 3; i += 1) {
            const trigram = token.slice(i, i + 3);
            counts.set(`g3:${trigram}`, (counts.get(`g3:${trigram}`) ?? 0) + 0.5);
          }
        }
      }
      for (const [feature, rawWeight] of counts) {
        const tfWeight = 1 + Math.log(Math.max(1, rawWeight));
        const bucket = fnv1a32(feature, 0x811c9dc5) % dim;
        const sign = (fnv1a32(feature, 0x9e3779b9) & 1) === 0 ? 1 : -1;
        vec[bucket] = (vec[bucket] ?? 0) + sign * tfWeight;
      }
      let normSq = 0;
      for (let i = 0; i < dim; i += 1) normSq += (vec[i] ?? 0) ** 2;
      if (normSq === 0) return vec;
      const norm = Math.sqrt(normSq);
      return vec.map((v) => Number((v / norm).toFixed(8)));
    };

    const samples = [
      "🚀 launch rocket 🚀🚀 alpha_beta123 xyz",
      "中文语义检索与 English mixed\t\n\u3000fullwidth   tokens",
      "a b c 🚀 🔥 🎯 single code points and longerword123",
      "   \t\r\n   ",
    ];
    for (const sample of samples) {
      expect(computeLocalTextEmbedding(sample, 128)).toEqual(referenceEmbedding(sample, 128));
    }
  });

  test("computeRrfFusion merges multiple ranked lists with k=60", () => {
    const ftsHits = [
      { key: "doc_a", item: { title: "Doc A" } },
      { key: "doc_b", item: { title: "Doc B" } },
      { key: "doc_c", item: { title: "Doc C" } },
    ];
    const vecHits = [
      { key: "doc_b", item: { title: "Doc B" } },
      { key: "doc_d", item: { title: "Doc D" } },
      { key: "doc_a", item: { title: "Doc A" } },
    ];

    const fused = computeRrfFusion([ftsHits, vecHits], { k: 60 });
    expect(fused.map((f) => f.key)).toEqual(["doc_b", "doc_a", "doc_d", "doc_c"]);

    const docB = fused.find((f) => f.key === "doc_b");
    expect(docB?.score).toBeCloseTo(1 / 62 + 1 / 61, 8);
    expect(docB?.ranks).toEqual([2, 1]);

    const docA = fused.find((f) => f.key === "doc_a");
    expect(docA?.score).toBeCloseTo(1 / 61 + 1 / 63, 8);
    expect(docA?.ranks).toEqual([1, 3]);
  });
});
