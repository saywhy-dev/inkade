import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  asContextPackId,
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  countBpeTokens,
  type ContextPack,
  type DocumentRecord,
  type PublicSiteDocSummary,
} from "@inkade/core";
import { assembleContextPack, type AssembleContextPackCandidate } from "./context-pack-assembler.ts";
import { resolveWordTargetPath } from "./docx/import-styles.ts";
import { computeRrfFusion, cosineSimilarity, type RrfEntry } from "./rag.ts";
import { parseObsidianWikiLinks, rewriteObsidianWikiLinks } from "./wikilink-ast.ts";
import { buildGardenFilenameMap } from "./garden-export/index.ts";

const FC_OPTS = { seed: 42, numRuns: 100 } as const;
const FC_BPE_OPTS = { seed: 42, numRuns: 80 } as const;

const RESERVED_GARDEN_FILES = new Set(["index.html", "styles.css", "feed.xml"]);

function makeTestDoc(params: {
  readonly id: string;
  readonly title: string;
  readonly tags: readonly string[];
  readonly pinned: boolean;
  readonly updatedAt: string;
}): DocumentRecord {
  return {
    id: asDocumentId(params.id),
    workspaceId: asWorkspaceId("ws_prop"),
    spaceId: asSpaceId("spc_prop"),
    kind: "article",
    visibility: "user",
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    title: params.title,
    icon: null,
    docStatus: null,
    slug: params.id,
    dailyDate: null,
    excerpt: "",
    contentMarkdown: "",
    contentText: "",
    tags: [...params.tags],
    sourceUrl: null,
    sourceMeta: null,
    properties: {},
    pinned: params.pinned,
    version: 1,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    createdAt: params.updatedAt,
    updatedAt: params.updatedAt,
    trashedAt: null,
    trashGeneration: null,
  };
}

describe("server domain algorithms (property-based)", () => {
  test("docx resolveWordTargetPath never escapes archive root on traversal, backslashes, or URL schemes", () => {
    const segArb = fc.stringMatching(/^[a-zA-Z0-9_.-]{1,10}$/);
    const sepArb = fc.constantFrom("/", "\\");
    const schemeArb = fc.constantFrom(
      "http:",
      "https:",
      "HTTP:",
      "HTTPS:",
      "mailto:",
      "tel:",
      "data:",
      "javascript:",
      "JavaScript:",
    );

    // 1. Arbitrary mixed paths with `..`, `.`, `/`, `\`
    const mixedPathArb = fc
      .tuple(
        fc.constantFrom("", "/", "\\", "word/", "../"),
        fc.array(fc.oneof(segArb, fc.constantFrom("..", ".", "")), { minLength: 1, maxLength: 8 }),
        sepArb,
      )
      .map(([prefix, segs, sep]) => `${prefix}${segs.join(sep)}`);

    fc.assert(
      fc.property(mixedPathArb, (raw) => {
        const resolved = resolveWordTargetPath(raw);
        if (resolved !== null) {
          expect(resolved.startsWith("/")).toBe(false);
          expect(resolved.includes("\\")).toBe(false);
          expect(/^(?:https?:|mailto:|tel:|data:|javascript:)/i.test(resolved)).toBe(false);
          if (resolved.length > 0) {
            const parts = resolved.split("/");
            for (const part of parts) {
              expect(part).not.toBe("");
              expect(part).not.toBe(".");
              expect(part).not.toBe("..");
            }
          }
        }
      }),
      FC_OPTS,
    );

    // 2. Guaranteed escaping paths (more `..` than starting depth) always return null
    const escapingPathArb = fc
      .tuple(
        fc.boolean(),
        fc.array(fc.stringMatching(/^[a-z0-9]{1,6}$/), { maxLength: 3 }),
        fc.integer({ min: 1, max: 5 }),
        sepArb,
      )
      .map(([leadingSlash, prefixSegs, extraUps, sep]) => {
        const baseDepth = (leadingSlash ? 0 : 1) + prefixSegs.length;
        const ups = Array.from({ length: baseDepth + extraUps }, () => "..");
        return (leadingSlash ? sep : "") + [...prefixSegs, ...ups, "etc", "passwd"].join(sep);
      });

    fc.assert(
      fc.property(escapingPathArb, (raw) => {
        expect(resolveWordTargetPath(raw)).toBeNull();
      }),
      FC_OPTS,
    );

    // 3. External URL schemes always return null
    fc.assert(
      fc.property(schemeArb, segArb, (scheme, tail) => {
        expect(resolveWordTargetPath(`${scheme}//${tail}.example/x`)).toBeNull();
        expect(resolveWordTargetPath(`${scheme}${tail}`)).toBeNull();
      }),
      FC_OPTS,
    );
  });

  test("garden-export buildGardenFilenameMap produces collision-free bijection without overwriting reserved files", () => {
    const slugArb = fc.oneof(
      fc.constantFrom(
        "index",
        "styles",
        "feed",
        "index.html",
        "styles.css",
        "feed.xml",
        "",
        "///",
        "---",
        "架构设计",
        "知识图谱/测试",
        "日本語ドキュメント",
        "한국어-노트",
        "dup-slug",
        "hello world!@#",
      ),
      fc.string({ maxLength: 24 }),
    );

    const docsArb = fc
      .array(slugArb, { minLength: 1, maxLength: 28 })
      .map((slugs): Pick<PublicSiteDocSummary, "id" | "slug">[] =>
        slugs.map((slug, idx) => ({
          id: asDocumentId(`doc_${idx}_${(idx * 2654435761) >>> 0}`),
          slug,
        })),
      );

    fc.assert(
      fc.property(docsArb, (docs) => {
        const map = buildGardenFilenameMap(docs);
        const mapAgain = buildGardenFilenameMap(docs);

        // Total mapping (bijection size check) & deterministic output
        expect(map.size).toBe(docs.length);
        expect([...map.entries()]).toEqual([...mapAgain.entries()]);

        const filenames = [...map.values()];
        // Strictly collision-free
        expect(new Set(filenames).size).toBe(docs.length);

        for (const doc of docs) {
          const filename = map.get(doc.id);
          expect(filename).toBeDefined();
          expect(RESERVED_GARDEN_FILES.has(filename!)).toBe(false);
          expect(/^[a-zA-Z0-9_-]+\.html$/.test(filename!)).toBe(true);
        }
      }),
      FC_OPTS,
    );
  });

  test("wikilink-ast: identity rewrite preserves exact source and code spans/fences are never rewritten", () => {
    const tokenArb = fc.stringMatching(/^[a-zA-Z0-9 _-]{1,12}$/).filter((s) => s.trim().length > 0);
    const proseLinkArb = fc
      .tuple(
        fc.boolean(),
        tokenArb,
        fc.option(tokenArb, { nil: undefined }),
        fc.option(tokenArb, { nil: undefined }),
      )
      .map(([embed, target, anchor, alias]) => {
        const a = anchor ? `#${anchor}` : "";
        const l = alias ? `|${alias}` : "";
        return `${embed ? "!" : ""}[[${target}${a}${l}]]`;
      });

    // 1. Identity rewrite (returning link.raw or null) keeps markdown byte-for-byte identical
    const docBlockArb = fc.oneof(
      proseLinkArb.map((link) => `Paragraph mentioning ${link} here.`),
      tokenArb.map((t) => `Inline \`[[${t}]]\` stays code.`),
      tokenArb.map((t) => `\`\`\`ts\nconst x = "[[${t}]]";\n\`\`\``),
      tokenArb.map((t) => `## Heading ${t}`),
    );

    fc.assert(
      fc.property(fc.array(docBlockArb, { minLength: 1, maxLength: 6 }), (blocks) => {
        const md = blocks.join("\n\n");
        const idRes = rewriteObsidianWikiLinks(md, (link) => link.raw);
        expect(idRes.markdown).toBe(md);
        expect(idRes.rewrittenCount).toBe(0);

        const nullRes = rewriteObsidianWikiLinks(md, () => null);
        expect(nullRes.markdown).toBe(md);
        expect(nullRes.rewrittenCount).toBe(0);
      }),
      FC_OPTS,
    );

    // 2. [[...]] inside fenced code and inline code are never parsed or rewritten
    const safeIdArb = fc.stringMatching(/^[a-zA-Z0-9][a-zA-Z0-9-]{2,11}$/);
    fc.assert(
      fc.property(safeIdArb, safeIdArb, safeIdArb, (proseTarget, inlineTarget, fencedTarget) => {
        const inlineSnippet = `\`[[${inlineTarget}]]\``;
        const fencedSnippet = `\`\`\`md\n[[${fencedTarget}]]\n![[${fencedTarget}.png]]\n\`\`\``;
        const md = [
          `Before [[${proseTarget}]] and ${inlineSnippet}.`,
          fencedSnippet,
          `After [[${proseTarget}#sec|Alias]].`,
        ].join("\n\n");

        const parsed = parseObsidianWikiLinks(md);
        expect(parsed.every((link) => link.target === proseTarget)).toBe(true);
        expect(parsed.length).toBe(2);

        const rewritten = rewriteObsidianWikiLinks(md, (link) => `[[REWRITTEN_${link.target}]]`);
        expect(rewritten.rewrittenCount).toBe(2);
        expect(rewritten.markdown).toContain(inlineSnippet);
        expect(rewritten.markdown).toContain(fencedSnippet);
        expect(rewritten.markdown).toContain(`[[REWRITTEN_${proseTarget}]]`);
        expect(rewritten.markdown).not.toContain(`[[REWRITTEN_${inlineTarget}]]`);
        expect(rewritten.markdown).not.toContain(`[[REWRITTEN_${fencedTarget}]]`);
      }),
      FC_OPTS,
    );
  });

  test("rag: cosineSimilarity satisfies symmetry, reflexivity, and [-1, 1] bounds; computeRrfFusion is monotonic and deduplicated", () => {
    const coordArb = fc.double({ min: -1e5, max: 1e5, noNaN: true, noDefaultInfinity: true });

    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 24 }).chain((dim) =>
          fc.tuple(
            fc.array(coordArb, { minLength: dim, maxLength: dim }),
            fc.array(coordArb, { minLength: dim, maxLength: dim }),
          ),
        ),
        ([a, b]) => {
          const ab = cosineSimilarity(a, b);
          const ba = cosineSimilarity(b, a);

          expect(Number.isNaN(ab)).toBe(false);
          expect(ab).toBeGreaterThanOrEqual(-1);
          expect(ab).toBeLessThanOrEqual(1);
          expect(Math.abs(ab - ba)).toBeLessThanOrEqual(1e-12);

          const normSqA = a.reduce((acc, v) => acc + v * v, 0);
          if (normSqA === 0) {
            expect(cosineSimilarity(a, a)).toBe(0);
          } else if (normSqA > 1e-300) {
            expect(Math.abs(cosineSimilarity(a, a) - 1)).toBeLessThanOrEqual(1e-12);
          } else {
            expect(cosineSimilarity(a, a)).toBeGreaterThanOrEqual(0);
            expect(cosineSimilarity(a, a)).toBeLessThanOrEqual(1);
          }
        },
      ),
      FC_OPTS,
    );

    const keyArb = fc.constantFrom("d1", "d2", "d3", "d4", "d5", "d6", "d7", "d8", "d9", "d10");
    const listArb = fc.array(
      keyArb.map((key): RrfEntry<string> => ({ key, item: key })),
      { minLength: 0, maxLength: 15 },
    );

    fc.assert(
      fc.property(
        fc.array(listArb, { minLength: 1, maxLength: 5 }),
        fc.integer({ min: 1, max: 200 }),
        fc.array(fc.double({ min: 0.01, max: 5, noNaN: true, noDefaultInfinity: true }), {
          minLength: 5,
          maxLength: 5,
        }),
        (lists, k, weights) => {
          const fused = computeRrfFusion(lists, { k, weights: weights.slice(0, lists.length) });
          const expectedKeys = new Set(lists.flatMap((l) => l.map((e) => e.key)));

          // Exact union of unique IDs with zero duplicates
          expect(fused.length).toBe(expectedKeys.size);
          expect(new Set(fused.map((item) => item.key)).size).toBe(fused.length);

          // Strictly monotonic non-increasing scores
          for (let i = 1; i < fused.length; i += 1) {
            expect(fused[i - 1]!.score).toBeGreaterThanOrEqual(fused[i]!.score);
          }
          for (const item of fused) {
            expect(item.ranks.length).toBe(lists.length);
            expect(item.score).toBeGreaterThan(0);
          }
        },
      ),
      FC_OPTS,
    );
  });

  test("context-pack-assembler: output strictly respects token budget across arbitrary document sets", () => {
    const wordPoolArb = fc.array(
      fc.constantFrom(
        "architecture",
        "token",
        "scope",
        "boundary",
        "context",
        "pipeline",
        "知识库",
        "检索",
        "段落",
        "markdown",
      ),
      { minLength: 1, maxLength: 120 },
    );

    const candidateSpecArb = fc.record({
      title: fc.stringMatching(/^[A-Za-z0-9 ]{3,20}$/),
      bodyWords: wordPoolArb,
      tags: fc.array(fc.stringMatching(/^[a-z]{2,8}$/), { maxLength: 3 }),
      pinned: fc.boolean(),
      explicitPinned: fc.boolean(),
      summaryOnly: fc.boolean(),
      excluded: fc.boolean(),
      dayOffset: fc.integer({ min: 1, max: 28 }),
    });

    fc.assert(
      fc.property(
        fc.integer({ min: 100, max: 1800 }),
        fc.array(candidateSpecArb, { minLength: 0, maxLength: 10 }),
        (budget, specs) => {
          const candidates: AssembleContextPackCandidate[] = specs.map((spec, idx) => {
            const doc = makeTestDoc({
              id: `doc_${idx}`,
              title: spec.title.trim() || `Doc ${idx}`,
              tags: spec.tags,
              pinned: spec.pinned,
              updatedAt: `2026-11-${String(spec.dayOffset).padStart(2, "0")}T12:00:00.000Z`,
            });
            return {
              target: { entityType: "document", entityId: doc.id },
              title: doc.title,
              kind: doc.kind,
              spaceId: doc.spaceId,
              updatedAt: doc.updatedAt,
              tags: doc.tags,
              pinned: doc.pinned,
              trustTier: "owner_authored",
              bodyText: spec.bodyWords.join(" "),
              hop: 0,
              explicitPinned: spec.explicitPinned,
              summaryOnly: spec.summaryOnly,
              excluded: spec.excluded,
            };
          });

          const pack: ContextPack = {
            id: asContextPackId("pack_prop"),
            workspaceId: asWorkspaceId("ws_prop"),
            slug: "prop-pack",
            name: "Property Pack",
            description: "Budget test",
            rules: {
              pinnedEntities: [],
              summaryOnlyEntities: [],
              excludedEntities: [],
              allowedTrustTiers: ["owner_authored", "agent_authored"],
              includeLinkHops: 0,
              includeOpenTasks: false,
              includeRecentComments: false,
              excludeSystem: true,
            },
            maxTokens: budget,
            createdAt: "2026-11-01T00:00:00.000Z",
            updatedAt: "2026-11-01T00:00:00.000Z",
          };

          const rendered = assembleContextPack({
            pack,
            candidates,
            maxTokensOverride: budget,
          });

          expect(rendered.budgetTokens).toBe(budget);
          expect(rendered.totalTokens).toBe(countBpeTokens(rendered.renderedMarkdown));
          expect(rendered.totalTokens).toBeLessThanOrEqual(rendered.budgetTokens);
          expect(rendered.breakdown.length).toBe(candidates.length);

          // Excluded docs never appear in rendered items
          const excludedIds = new Set(
            candidates.filter((c) => c.excluded).map((c) => c.target.entityId),
          );
          for (const item of rendered.items) {
            expect(excludedIds.has(item.target.entityId)).toBe(false);
          }
        },
      ),
      FC_BPE_OPTS,
    );
  });
});
