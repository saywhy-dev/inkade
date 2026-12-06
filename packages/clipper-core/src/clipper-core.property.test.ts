import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  absolutizeRelativeMarkdownUrls,
  buildExcerpt,
  collectImageUrlsFromMarkdown,
} from "./extractor-meta.ts";
import { pickBestSrcsetCandidate } from "./dom-utils.ts";
import { normalizeFilterSegmentForLiquid } from "./templates/filters.ts";

const FC_OPTS = { seed: 42, numRuns: 100 } as const;

const BASE_URLS = [
  "https://example.com/articles/2026/post.html",
  "https://docs.inkade.app/a/b/c",
  "http://blog.example.org/entry/",
] as const;

const baseUrlArb = fc.constantFrom(...BASE_URLS);
const slugSegArb = fc.stringMatching(/^[a-z0-9_-]{1,10}$/);
const extArb = fc.constantFrom("png", "jpg", "webp", "gif");

describe("@inkade/clipper-core algorithms (property-based)", () => {
  test("absolutizeRelativeMarkdownUrls is idempotent over arbitrary Markdown image links", () => {
    const imageUrlArb = fc.oneof(
      fc.tuple(slugSegArb, extArb).map(([s, e]) => `./${s}.${e}`),
      fc.tuple(slugSegArb, extArb).map(([s, e]) => `/${s}/pic.${e}`),
      fc.tuple(slugSegArb, extArb).map(([s, e]) => `../assets/${s}.${e}`),
      fc.tuple(slugSegArb, extArb).map(([s, e]) => `https://cdn.example.com/${s}.${e}`),
      fc.tuple(slugSegArb, extArb).map(([s, e]) => `http://img.example.org/${s}.${e}?v=1`),
      fc.constantFrom(
        "data:image/png;base64,iVBORw0KGgo=",
        "javascript:alert(1)",
        "mailto:test@example.com",
      ),
    );
    const altArb = fc.stringMatching(/^[a-zA-Z0-9 _-]{0,16}$/);
    const titleArb = fc.option(fc.stringMatching(/^[a-zA-Z0-9 _-]{1,12}$/), { nil: undefined });

    const blockArb = fc.oneof(
      fc.tuple(altArb, imageUrlArb, titleArb).map(([alt, url, title]) =>
        title ? `![${alt}](${url} "${title}")` : `![${alt}](${url})`,
      ),
      fc.stringMatching(/^[a-zA-Z0-9 .,-]{1,30}$/),
    );

    fc.assert(
      fc.property(
        fc.array(blockArb, { minLength: 0, maxLength: 10 }),
        baseUrlArb,
        (blocks, baseUrl) => {
          const md = blocks.join("\n\n");
          const once = absolutizeRelativeMarkdownUrls(md, baseUrl);
          const twice = absolutizeRelativeMarkdownUrls(once, baseUrl);
          expect(twice).toBe(once);
        },
      ),
      FC_OPTS,
    );
  });

  test("collectImageUrlsFromMarkdown outputs only deduplicated http(s) URLs capped at limit", () => {
    const candidateHrefArb = fc.oneof(
      fc.tuple(slugSegArb, extArb).map(([s, e]) => `/${s}.${e}`),
      fc.tuple(slugSegArb, extArb).map(([s, e]) => `./img/${s}.${e}`),
      fc.tuple(slugSegArb, extArb).map(([s, e]) => `https://cdn.example.com/${s}.${e}`),
      fc.tuple(slugSegArb, extArb).map(([s, e]) => `http://cdn.example.org/${s}.${e}`),
      fc.constantFrom(
        "data:image/png;base64,AAAA",
        "javascript:alert(1)",
        "file:///etc/passwd",
        "ftp://files.example.com/a.png",
        "blob:https://example.com/uuid",
      ),
    );

    fc.assert(
      fc.property(
        fc.array(candidateHrefArb, { minLength: 0, maxLength: 40 }),
        baseUrlArb,
        fc.integer({ min: 0, max: 25 }),
        (hrefs, baseUrl, limit) => {
          const md = hrefs.map((href, idx) => `![img-${idx}](${href})`).join("\n");
          const urls = collectImageUrlsFromMarkdown(md, baseUrl, limit);

          expect(urls.length).toBeLessThanOrEqual(limit);
          expect(new Set(urls).size).toBe(urls.length);
          for (const u of urls) {
            const parsed = new URL(u);
            expect(parsed.protocol === "http:" || parsed.protocol === "https:").toBe(true);
          }
        },
      ),
      FC_OPTS,
    );
  });

  test("buildExcerpt always returns length <= 220 across arbitrary Markdown and descriptions", () => {
    const longMdArb = fc.oneof(
      fc.string({ maxLength: 600 }),
      fc
        .array(
          fc.oneof(
            fc.stringMatching(/^#{1,4} [a-zA-Z0-9 ]{1,30}$/),
            fc.stringMatching(/^\[[a-zA-Z0-9 ]{1,20}\]\(https:\/\/example\.com\/[a-z]{1,10}\)$/),
            fc.constantFrom("知识库剪藏正文摘要测试", "`code` **bold** _italic_"),
            fc.string({ minLength: 10, maxLength: 120 }),
          ),
          { minLength: 0, maxLength: 12 },
        )
        .map((parts) => parts.join("\n")),
    );
    const descArb = fc.option(fc.string({ maxLength: 400 }), { nil: undefined });

    fc.assert(
      fc.property(longMdArb, descArb, (md, desc) => {
        const excerpt = buildExcerpt(md, desc);
        expect(excerpt.length).toBeLessThanOrEqual(220);
      }),
      FC_OPTS,
    );
  });

  test("pickBestSrcsetCandidate is permutation-invariant for distinct descriptor weights", () => {
    // Use strictly unique positive integer widths so the argmax is unique regardless of order.
    const candidatesArb = fc
      .uniqueArray(fc.integer({ min: 100, max: 4000 }), { minLength: 1, maxLength: 8 })
      .chain((widths) => {
        const items = widths.map((w, idx) => ({
          url: `https://cdn.example.com/img-${idx}-${w}.webp`,
          descriptor: `${w}w`,
          weight: w,
        }));
        return fc.tuple(
          fc.constant(items),
          fc.shuffledSubarray(items, { minLength: items.length, maxLength: items.length }),
        );
      });

    fc.assert(
      fc.property(candidatesArb, ([original, shuffled]) => {
        const srcsetA = original.map((c) => `${c.url} ${c.descriptor}`).join(", ");
        const srcsetB = shuffled.map((c) => `${c.url} ${c.descriptor}`).join(", ");
        const expectedBest = [...original].sort((a, b) => b.weight - a.weight)[0]!.url;

        expect(pickBestSrcsetCandidate(srcsetA)).toBe(expectedBest);
        expect(pickBestSrcsetCandidate(srcsetB)).toBe(expectedBest);
      }),
      FC_OPTS,
    );
  });

  test("normalizeFilterSegmentForLiquid preserves colons inside quoted literals and never throws", () => {
    // 1. Arbitrary strings never throw
    fc.assert(
      fc.property(fc.string({ maxLength: 120 }), (raw) => {
        const res = normalizeFilterSegmentForLiquid(raw);
        expect(typeof res).toBe("string");
      }),
      FC_OPTS,
    );

    // 2. Colons inside double- or single-quoted arguments are preserved verbatim while unquoted `:` become `, `
    const filterNameArb = fc.constantFrom("replace", "date", "default", "join", "split");
    const safeInnerArb = fc.stringMatching(/^[a-zA-Z0-9 _./-]{1,10}$/);
    const colonLiteralArb = fc
      .tuple(safeInnerArb, safeInnerArb, fc.option(safeInnerArb, { nil: undefined }))
      .map(([a, b, c]) => (c ? `${a}:${b}:${c}` : `${a}:${b}`));

    fc.assert(
      fc.property(
        filterNameArb,
        fc.constantFrom('"', "'"),
        colonLiteralArb,
        colonLiteralArb,
        (name, quote, arg1, arg2) => {
          const quoted1 = `${quote}${arg1}${quote}`;
          const quoted2 = `${quote}${arg2}${quote}`;
          const segment = `${name}:${quoted1}:${quoted2}`;
          const normalized = normalizeFilterSegmentForLiquid(segment);

          expect(normalized).toBe(`${name}: ${quoted1}, ${quoted2}`);
          expect(normalized).toContain(quoted1);
          expect(normalized).toContain(quoted2);
        },
      ),
      FC_OPTS,
    );
  });
});
