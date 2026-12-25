import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { toString as mdastToString } from "mdast-util-to-string";
import { parseAst, parseAstWithoutFrontmatter } from "./ast.ts";
import { stripLeadingDuplicateExcerptTitle } from "./inline-tokenizer.ts";
import { buildSectionIndexFromTree } from "./sections.ts";
import {
  assertBoundedMarkdownParseLimit,
  extractExcerpt,
  finalizeExcerptSegments,
  isPlainProseWithoutMarkdownSyntax,
  MarkdownBoundedParseLimitError,
  markdownToPlainText,
  parseDocumentOnce,
  splitLargeMarkdownAtTopLevelHeadings,
  splitOversizedMarkdownForParse,
} from "./parse-once.ts";
import { computeUtf8ByteLength } from "../utf8-pure.ts";
import { hasCandidateLinkRefDef, resolveBoundedMarkdownPlan } from "./split-ranges.ts";

function fullParseAstReference(markdown: string): ReturnType<typeof parseDocumentOnce> {
  const suffix = "\n\n[__force_full_parse__]:\n  https://example.com\n";
  const forced = parseDocumentOnce(`${markdown}${suffix}`);
  return {
    ...forced,
    sections: forced.sections.map((section) => ({
      ...section,
      endOffset: section.endOffset === markdown.length + suffix.length ? markdown.length : section.endOffset,
    })),
  };
}

function expectFullParseParity(markdown: string): ReturnType<typeof parseDocumentOnce> {
  const got = parseDocumentOnce(markdown);
  expect(got).toEqual(fullParseAstReference(markdown));
  return got;
}

const FIX_PREFIX = "Prefix paragraph filler text here.\n\n".repeat(1_900);
const FIX_SUFFIX = "Suffix paragraph filler text here.\n\n".repeat(1_900);

describe("markdown parse-once excerpt separator & FTS5 plainText parity", () => {
  test("joins heading and following paragraph with middle dot in excerpt while keeping plainText space-joined", () => {
    const md = [
      "## Designing for Clarity & Deference",
      "",
      "Great mobile interfaces stay calm and focused.",
    ].join("\n");

    const parsed = parseDocumentOnce(md);
    expect(parsed.excerpt).toBe(
      "Designing for Clarity & Deference · Great mobile interfaces stay calm and focused.",
    );
    expect(extractExcerpt(md)).toBe(parsed.excerpt);
    expect(parsed.plainText).toBe(
      "Designing for Clarity & Deference Great mobile interfaces stay calm and focused.",
    );
    expect(markdownToPlainText(md)).toBe(parsed.plainText);
  });

  test("preserves space joining when previous block ends with terminal or separator punctuation", () => {
    const english = "Sentence.\n\nNext.";
    expect(extractExcerpt(english)).toBe("Sentence. Next.");
    expect(parseDocumentOnce(english).excerpt).toBe("Sentence. Next.");
    expect(parseDocumentOnce(english).plainText).toBe("Sentence. Next.");

    const chinesePunct = [
      "## 架构原则：",
      "",
      "保持核心纯函数无副作用。",
      "",
      "下一段说明！",
      "",
      "还有疑问？",
      "",
      "继续补充。",
    ].join("\n");
    expect(extractExcerpt(chinesePunct)).toBe(
      "架构原则： 保持核心纯函数无副作用。 下一段说明！ 还有疑问？ 继续补充。",
    );

    const chineseHeading = "## 架构原则\n\n保持核心纯函数无副作用。";
    expect(extractExcerpt(chineseHeading)).toBe("架构原则 · 保持核心纯函数无副作用。");
    expect(parseDocumentOnce(chineseHeading).plainText).toBe("架构原则 保持核心纯函数无副作用。");
  });

  test("trims cleanly at maxLength without leaving a dangling middle dot separator", () => {
    const md = "## Heading\n\nBody text continues further.";
    // Full excerpt: "Heading · Body text continues further."
    // Lengths 9, 10, 11 land right on " ", " ·", and " · " boundaries.
    for (const budget of [9, 10, 11]) {
      const trimmed = extractExcerpt(md, budget);
      expect(trimmed).toBe("Heading…");
      expect(trimmed).not.toMatch(/·…$/);
      expect(parseDocumentOnce(md, { excerptMaxLength: budget }).excerpt).toBe(trimmed);
    }

    expect(extractExcerpt(md, 12)).toBe("Heading · B…");
    expect(finalizeExcerptSegments(["Alpha", "Beta"], 8)).toBe("Alpha…");
  });

  test("skips callout-only and raw internal URI segments without emitting leading or double separators", () => {
    const calloutTwoPara = "> [!NOTE]\n>\n> Inkade keeps core logic neutral.";
    expect(extractExcerpt(calloutTwoPara)).toBe("Inkade keeps core logic neutral.");
    expect(parseDocumentOnce(calloutTwoPara).excerpt).toBe("Inkade keeps core logic neutral.");

    const uriOnlyPara = "## Overview\n\n`inkade://doc/doc_123`\n\nSummary body.";
    expect(extractExcerpt(uriOnlyPara)).toBe("Overview · Summary body.");
    expect(parseDocumentOnce(uriOnlyPara).excerpt).toBe("Overview · Summary body.");
  });

  test("works seamlessly with stripLeadingDuplicateExcerptTitle for Inbox and Library previews", () => {
    const md = [
      "# Apple HIG",
      "",
      "## Designing for Clarity & Deference",
      "",
      "Great mobile interfaces stay calm and focused.",
    ].join("\n");

    const excerpt = parseDocumentOnce(md).excerpt;
    expect(excerpt).toBe(
      "Apple HIG · Designing for Clarity & Deference · Great mobile interfaces stay calm and focused.",
    );
    expect(stripLeadingDuplicateExcerptTitle(excerpt, "Apple HIG")).toBe(
      "Designing for Clarity & Deference · Great mobile interfaces stay calm and focused.",
    );
  });

  test("preserves comparison > operators (>= 85%, a -> b, x > y, < 2s) while still stripping blockquotes", () => {
    const tableMd = [
      "目标",
      "",
      "把“收集 → 理解 → 输出”收敛成一条路径。",
      "",
      "| 维度 | 现状 | 目标 |",
      "| --- | --- | --- |",
      "| 采集延迟 | 1.8s | < 2s |",
      "| 变异击杀率 | 72% | >= 85% |",
    ].join("\n");

    const parsedTable = parseDocumentOnce(tableMd);
    expect(parsedTable.excerpt).toContain("< 2s · 变异击杀率 · 72% · >= 85%");
    expect(extractExcerpt(tableMd)).toBe(parsedTable.excerpt);

    const inlineOps = "目标 >= 85%，路径 a -> b，比较 x > y，同时延迟 < 2s。";
    expect(extractExcerpt(inlineOps)).toBe(inlineOps);
    expect(parseDocumentOnce(inlineOps).excerpt).toBe(inlineOps);

    const lineStartComparison = ">= 85% coverage\n\n- >= 90% target";
    expect(extractExcerpt(lineStartComparison)).toBe(">= 85% coverage · >= 90% target");
    expect(parseDocumentOnce(lineStartComparison).excerpt).toBe(">= 85% coverage · >= 90% target");

    const realQuote = "> [!NOTE]\n> 引用正文保留 >= 85% 与 a -> b。";
    expect(extractExcerpt(realQuote)).toBe("引用正文保留 >= 85% 与 a -> b。");
  });

  test("[RC-5] isPlainProseWithoutMarkdownSyntax, heading-split chunking, and 2 MiB corpus stay 100% equivalent to full parseAst", () => {
    const plainLine = "Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu.";
    const plainEveryLine = Array.from({ length: 1_500 }, (_, i) => `Line ${i} ${plainLine}`).join("\n\n");
    expect(plainEveryLine.length).toBeGreaterThan(65_536);
    expect(isPlainProseWithoutMarkdownSyntax(plainEveryLine)).toBe(true);

    const noSpace2MiB = "p".repeat(2 * 1024 * 1024);
    expect(isPlainProseWithoutMarkdownSyntax(noSpace2MiB)).toBe(true);
    const parsedNoSpace = parseDocumentOnce(noSpace2MiB);
    expect(parsedNoSpace.plainText.length).toBe(noSpace2MiB.length);
    expect(parsedNoSpace.excerpt.length).toBeLessThanOrEqual(200);
    expect(parsedNoSpace.inlineTags).toEqual([]);
    expect(parsedNoSpace.wikilinks).toEqual([]);
    expect(parsedNoSpace.sections).toEqual([]);

    const tailOnly2MiB = `${"word ".repeat(400_000)}FINALMARKER`;
    expect(isPlainProseWithoutMarkdownSyntax(tailOnly2MiB)).toBe(true);
    expect(parseDocumentOnce(tailOnly2MiB).plainText.endsWith("FINALMARKER")).toBe(true);

    // Every syntax character or line-start construct MUST return false.
    const base = "plain text ".repeat(7_000);
    const forbiddenSamples = [
      `${base}#heading`,
      `${base}\`code\``,
      `${base}*em*`,
      `${base}_em_`,
      `${base}~strike~`,
      `${base}> quote`,
      `${base}[link]`,
      `${base}a\\b`,
      `${base}|col|`,
      `${base}&amp;`,
      `${base}!bang`,
      `${base}+plus`,
      `${base}=eq`,
      `${base}@user`,
      `${base}$math$`,
      `${base}http://example.com`,
      `${base}www.example.com`,
      `${base}mailto:a@b.com`,
      `${base}\r\nline`,
      `${base}\tindented`,
      `${base}\n- list item`,
      `${base}\n1. ordered`,
      `${base}\n    indented code`,
      `${base}hardbreak  \nnext`,
    ];
    for (const sample of forbiddenSamples) {
      expect(isPlainProseWithoutMarkdownSyntax(sample)).toBe(false);
    }

    // Compare plain-prose fast path against full parseAst on a ~70 KiB plain doc.
    const plain70k = Array.from({ length: 1_000 }, (_, i) => `Sentence ${i} stays plain prose.`).join("\n\n");
    const tree70k = parseAst(plain70k);
    const refPlain70k = tree70k.children.map((c) => mdastToString(c).trim()).filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
    const refExcerpt70k = finalizeExcerptSegments(
      tree70k.children.map((c) => mdastToString(c).trim()).filter(Boolean),
      200,
    );
    const got70k = parseDocumentOnce(plain70k);
    expect(got70k.plainText).toBe(refPlain70k);
    expect(got70k.excerpt).toBe(refExcerpt70k);
    expect(got70k.sections).toEqual([]);
    expect(got70k.wikilinks).toEqual([]);
    expect(got70k.inlineTags).toEqual([]);

    // Structured >128 KiB markdown with ATX headings, duplicate slugs, fences, lists, tables, and blockquotes.
    const structuredDoc = Array.from({ length: 30 }, (_, i) => [
      i % 2 === 0 ? "# Shared Heading" : "## Sub Heading",
      "",
      `Paragraph ${i} with **bold**, \`inline\`, #tag${i}, [[Doc ${i}|Alias ${i}]], and >= 85%.`,
      "",
      "```ts",
      "# Not a heading",
      "const x = 1;",
      "```",
      "",
      "| Col A | Col B |",
      "| --- | --- |",
      `| ${i} | val |`,
      "",
      "x".repeat(4_600),
    ].join("\n")).join("\n\n");
    expect(structuredDoc.length).toBeGreaterThan(128 * 1024);
    const splits = splitLargeMarkdownAtTopLevelHeadings(structuredDoc);
    expect(splits).not.toBeNull();
    expect((splits ?? []).length).toBeGreaterThan(1);

    const parsedStructured = parseDocumentOnce(structuredDoc);
    const refStructuredTree = parseAst(structuredDoc);
    const refSections = buildSectionIndexFromTree(refStructuredTree, structuredDoc.length).map(
      ({ depth, text, slug, path, startOffset, endOffset }) => ({
        depth,
        text,
        slug,
        path,
        startOffset,
        endOffset,
      }),
    );
    expect(parsedStructured.sections).toEqual(refSections);
    expect(parsedStructured.plainText).toBe(markdownToPlainText(structuredDoc));
    expect(parsedStructured.excerpt).toBe(extractExcerpt(structuredDoc));

    // Frontmatter and reference link definitions MUST bail out cleanly (return null).
    expect(splitLargeMarkdownAtTopLevelHeadings(`---\ntitle: Test\n---\n\n${structuredDoc}`)).toBeNull();
    expect(splitLargeMarkdownAtTopLevelHeadings(`${structuredDoc}\n\n[ref]: https://example.com\n`)).toBeNull();

    // Property test: random plain-prose multi-paragraph strings (> 64 KiB) match full parseAst.
    fc.assert(
      fc.property(
        fc.array(fc.stringMatching(/^[A-Za-z0-9 ,.:;?()'"\u4e00-\u9fa5]{1,36}$/), {
          minLength: 4,
          maxLength: 20,
        }),
        fc.integer({ min: 1, max: 3 }),
        (paras, nlCount) => {
          const sep = "\n".repeat(nlCount);
          const seed = paras.join(sep);
          const expanded = seed.repeat(Math.ceil(66_000 / Math.max(1, seed.length)));
          if (!isPlainProseWithoutMarkdownSyntax(expanded)) return;
          const got = parseDocumentOnce(expanded);
          const fullTree = parseAst(expanded);
          const fullSegs = fullTree.children.map((c) => mdastToString(c).trim()).filter(Boolean);
          expect(got.plainText).toBe(fullSegs.join(" ").replace(/\s+/g, " ").trim());
          expect(got.excerpt).toBe(finalizeExcerptSegments(fullSegs, 200));
          expect(got.sections).toEqual([]);
          expect(got.inlineTags).toEqual([]);
          expect(got.wikilinks).toEqual([]);
        },
      ),
      { seed: 7, numRuns: 15 },
    );
  });

  test("F-P1-19 parses oversized frontmatter docs without top-level headings in bounded chunks", () => {
    const body = Array.from(
      { length: 2_600 },
      (_, i) => `Line ${i}: note [ref-${i}] stays balanced across chunk splits.`,
    ).join("\n\n");
    const doc = `---\ntitle: Oversized Frontmatter\n---\n\n${body}\n\nFINAL_BRACKET_TAIL`;
    expect(doc.length).toBeGreaterThan(128 * 1024);

    const parsed = parseDocumentOnce(doc);
    expect(parsed.plainText).toContain("FINAL_BRACKET_TAIL");
    expect(parsed.plainText).not.toContain("Oversized Frontmatter");
    expect(parsed.excerpt.length).toBeGreaterThan(0);
    expect(parsed.excerpt.length).toBeLessThanOrEqual(200);
    expect(markdownToPlainText(doc)).toBe(parsed.plainText);
    expect(extractExcerpt(doc)).toBe(parsed.excerpt);
  });

  test("splitOversizedMarkdownForParse preserves fenced code blocks crossing 64 KiB and bails on ref defs / multiline HTML", () => {
    const fillerPara = "Plain balanced paragraph without top-level headings here.\n\n";
    const beforeFence = fillerPara.repeat(Math.ceil((60 * 1024) / fillerPara.length));
    const fenceLines = Array.from(
      { length: 400 },
      (_, i) => `const line${i} = "[[phantom-link-${i}]] #phantom-tag-${i}";`,
    ).join("\n");
    const fencedBlock = `\`\`\`ts\n${fenceLines}\n\`\`\`\n\n`;
    const afterFence = fillerPara.repeat(Math.ceil((60 * 1024) / fillerPara.length));
    const doc = `${beforeFence}${fencedBlock}${afterFence}REAL_TAIL_TOKEN [[real-link]] #real-tag`;
    expect(doc.length).toBeGreaterThan(128 * 1024);

    const splits = splitOversizedMarkdownForParse(doc);
    expect(splits).not.toBeNull();
    expect((splits ?? []).length).toBeGreaterThanOrEqual(2);
    const fenceStart = doc.indexOf("```ts");
    const fenceEnd = doc.indexOf("\n```\n", fenceStart) + 5;
    for (const range of splits ?? []) {
      // No split boundary may land inside the fenced code block.
      expect(range.end <= fenceStart || range.end >= fenceEnd).toBe(true);
    }

    const parsed = parseDocumentOnce(doc);
    expect(parsed.wikilinks.map((w) => w.targetSlugOrTitle)).toEqual(["real-link"]);
    expect(parsed.inlineTags).toEqual(["real-tag"]);
    expect(parsed.plainText).toContain("REAL_TAIL_TOKEN");

    // Reference link definitions still bail out of raw-range splitting (chunking.ts needs stubs),
    // while closed multi-line HTML comments do NOT disable splitting for the rest of the document.
    expect(splitOversizedMarkdownForParse(`${doc}\n\n[ref]: https://example.com\n`)).toBeNull();
    expect(splitOversizedMarkdownForParse(`${doc}\n\n<!-- multi\nline comment -->\n`)).not.toBeNull();

    // Blockquote-nested fenced code blocks crossing 64 KiB must not be split inside the fence,
    // even when they contain deeper `> > ``` ` lines inside the code block.
    const bqFenceLines = Array.from(
      { length: 400 },
      (_, i) =>
        i === 10
          ? "> > ```"
          : `> const bqLine${i} = "[[bq-phantom-${i}]] #bq-phantom-${i}";`,
    ).join("\n");
    const bqDoc = `${beforeFence}> \`\`\`ts\n${bqFenceLines}\n> \`\`\`\n\n${afterFence}BQ_REAL_TAIL [[bq-real-link]] #bq-real-tag`;
    const bqSplits = splitOversizedMarkdownForParse(bqDoc);
    expect(bqSplits).not.toBeNull();
    const bqStart = bqDoc.indexOf("> ```ts");
    const bqEnd = bqDoc.indexOf("\n> ```\n", bqStart) + 7;
    for (const range of bqSplits ?? []) {
      expect(range.end <= bqStart || range.end >= bqEnd).toBe(true);
    }
    const parsedBq = parseDocumentOnce(bqDoc);
    expect(parsedBq.wikilinks.map((w) => w.targetSlugOrTitle)).toEqual(["bq-real-link"]);
    expect(parsedBq.inlineTags).toEqual(["bq-real-tag"]);
    expect(parsedBq.plainText).toContain("BQ_REAL_TAIL");

    // Blockquote-nested reference link definitions also bail out of raw-range splitting.
    expect(splitOversizedMarkdownForParse(`${doc}\n\n> [bq-ref]: https://example.com\n`)).toBeNull();
  });

  test("[P3a-I] closed HTML blocks split cleanly while unclosed HTML blocks are never cut internally", () => {
    const fillerPara = "Structured line with [[RealLink]] and #realt.\n\n";
    const before = fillerPara.repeat(Math.ceil((60 * 1024) / fillerPara.length));
    const after = fillerPara.repeat(Math.ceil((100 * 1024) / fillerPara.length));

    // Leading closed HTML comment, CDATA, PI, and raw <pre>/<script>/<style>/<textarea> blocks.
    const closedOpeners = [
      "<!-- leading closed comment -->",
      "<!--\nclosed multi-line\ncomment\n-->",
      "<![CDATA[closed cdata]]>",
      "<?xml version=\"1.0\"?>",
      "<pre>closed pre</pre>",
      "<script>const a = 1;</script>",
      "<style>body { color: black; }</style>",
      "<textarea>closed</textarea>",
      "<!--> empty comment",
      "<!---> empty comment 2",
      "<!-- a --> <!-- b -->",
    ];
    for (const opener of closedOpeners) {
      const doc = `${opener}\n\n${before}${after}`;
      const splits = splitOversizedMarkdownForParse(doc);
      expect(splits).not.toBeNull();
      expect((splits ?? []).length).toBeGreaterThanOrEqual(2);
      for (const range of splits ?? []) {
        expect(range.end - range.start).toBeLessThanOrEqual(96 * 1024);
      }
    }

    // Unclosed multi-line HTML blocks spanning > 64 KiB must NEVER be split internally,
    // while content after the closing delimiter splits normally.
    const innerCommentLines = Array.from(
      { length: 2_000 },
      (_, i) => `hidden ${i} [[phantom-${i}]] #phantom-${i} padding padding padding`,
    ).join("\n");
    const cases: ReadonlyArray<{ open: string; close: string; mode: "closed" | "bail" }> = [
      { open: "<!--", close: "-->", mode: "closed" },
      { open: "<![CDATA[", close: "]]>", mode: "bail" },
      { open: "<?xml", close: "?>", mode: "bail" },
      { open: "<pre>", close: "</pre>", mode: "closed" },
      { open: "<script>", close: "</SCRIPT>", mode: "closed" },
      { open: "<style>", close: "</style>", mode: "closed" },
      { open: "<textarea>", close: "</textarea>", mode: "closed" },
    ];
    for (const { open, close, mode } of cases) {
      const block = `${open}\n${innerCommentLines}\n${close}\n\n`;
      const doc = `${before}${block}${after}`;
      const splits = splitOversizedMarkdownForParse(doc);
      const blockStart = doc.indexOf(open);
      const blockEnd = doc.indexOf(close, blockStart) + close.length;
      if (mode === "closed") {
        expect(splits).not.toBeNull();
        for (const range of splits ?? []) {
          expect(range.end <= blockStart || range.end >= blockEnd).toBe(true);
        }
      } else {
        // Rare multiline declarations still conservatively fall back to whole-document parsing.
        expect(splits).toBeNull();
        expect(resolveBoundedMarkdownPlan(doc)).toBeNull();
      }
      const parsed = parseDocumentOnce(doc);
      expect(parsed.plainText).toBe(markdownToPlainText(doc));
      expect(parsed.excerpt).toBe(extractExcerpt(doc));
      expect(parsed.inlineTags).toEqual(["realt"]);
      expect(parsed.wikilinks.every((w) => w.targetSlugOrTitle === "RealLink")).toBe(true);
    }

    // A comment that stays unclosed all the way to EOF never splits inside the comment.
    const unclosedToEof = `${before}<!-- never closed\n${innerCommentLines}`;
    const unclosedStart = unclosedToEof.indexOf("<!--");
    const unclosedSplits = splitOversizedMarkdownForParse(unclosedToEof);
    if (unclosedSplits) {
      for (const range of unclosedSplits) {
        expect(range.end <= unclosedStart || range.end === unclosedToEof.length).toBe(true);
      }
    }
    const parsedUnclosed = parseDocumentOnce(unclosedToEof);
    expect(parsedUnclosed.inlineTags).toEqual(["realt"]);
    expect(parsedUnclosed.wikilinks.every((w) => w.targetSlugOrTitle === "RealLink")).toBe(true);

    // An unclosed Type 1 raw HTML block running to EOF stays protected until the end.
    const unclosedPreDoc = `${before}<pre>\n${innerCommentLines}\n`;
    const unclosedPreStart = unclosedPreDoc.indexOf("<pre>");
    const unclosedPreSplits = splitOversizedMarkdownForParse(unclosedPreDoc);
    expect(unclosedPreSplits).not.toBeNull();
    for (const range of unclosedPreSplits ?? []) {
      expect(range.end <= unclosedPreStart || range.end === unclosedPreDoc.length).toBe(true);
    }
    const parsedUnclosedPre = parseDocumentOnce(unclosedPreDoc);
    expect(parsedUnclosedPre.inlineTags).toEqual(["realt"]);
    expect(parsedUnclosedPre.wikilinks.every((w) => w.targetSlugOrTitle === "RealLink")).toBe(true);

    // Inline code backticks containing `<!--` must NOT suppress subsequent splitting.
    const codeTickDoc = `Use \`<!--\` to start an HTML comment.\n\n${before}${after}`;
    expect(splitOversizedMarkdownForParse(codeTickDoc)).not.toBeNull();

    // Closed HTML comment inside heading-split structured markdown still splits at headings.
    const headingDoc = `<!-- leading comment -->\n\n${Array.from({ length: 24 }, (_, i) => [
      `## Section ${i}`,
      "",
      `Body ${i} with [[Doc ${i}]] and #tag${i}.`,
      "",
      "x".repeat(6_000),
    ].join("\n")).join("\n\n")}`;
    const headingSplits = splitLargeMarkdownAtTopLevelHeadings(headingDoc);
    expect(headingSplits).not.toBeNull();
    expect((headingSplits ?? []).length).toBeGreaterThanOrEqual(2);
    expect(parseDocumentOnce(headingDoc).sections).toHaveLength(24);
  });

  test("[P3a-I] 1.5 MiB htmlComment (36k+ wikilinks) splits into bounded chunks", () => {
    const wikiUnit = "Paragraph prose with [[Target|Alias]] and #t.\n\n";
    const commentHead = "<!-- leading closed comment -->\n\n";
    const commentDoc =
      commentHead + wikiUnit.repeat(Math.ceil((1.5 * 1024 * 1024 - commentHead.length) / wikiUnit.length));
    expect(commentDoc.length).toBeGreaterThan(1.5 * 1024 * 1024);

    const commentPlan = resolveBoundedMarkdownPlan(commentDoc);
    expect(commentPlan).not.toBeNull();
    expect(commentPlan?.ranges.length ?? 0).toBeGreaterThanOrEqual(20);
    for (const range of commentPlan?.ranges ?? []) {
      expect(range.end - range.start).toBeLessThanOrEqual(96 * 1024);
    }
    const parsedComment = parseDocumentOnce(commentDoc);
    expect(parsedComment.wikilinks.length).toBeGreaterThan(33_000);
    expect(parsedComment.inlineTags).toEqual(["t"]);
    expect(parsedComment.plainText.length).toBeGreaterThan(0);
    expect(parsedComment.excerpt.length).toBeLessThanOrEqual(200);
  });

  test("[P3a-I] 1.5 MiB linkRef splits into bounded chunks with cross-chunk semantic parity", () => {
    // Reference equivalence on a ~150 KiB document with cross-chunk link refs, multiline defs,
    // blockquote defs, list defs, fake paragraph-continuation defs, HTML comments, and headings.
    const parityBlocks: string[] = [
      "<!-- closed leading comment -->",
      "",
      "# Part One",
      "",
      "Cross-chunk ref [Read Guide][guide_end], shortcut [tail_ref], collapsed [mixed case][], image ![Diagram][img_end], and [[WikiA|AliasA]] #alpha.",
      "",
      "Fake def after paragraph line\n[not_a_def]: https://example.com/nope",
      "",
      "Later usage of [not_a_def] must remain literal brackets.",
      "",
    ];
    for (let i = 0; i < 650; i += 1) {
      parityBlocks.push(
        `## Item ${i}\n\nParagraph ${i} references [Ref ${i}][ref_${i}] and [[Link${i}]] #tag${i % 10}.\n\n` +
          "x".repeat(120) +
          "\n",
      );
    }
    parityBlocks.push("<!-- closed before defs -->\n[guide_end]: https://example.com/guide\n");
    parityBlocks.push("[tail_ref]:\n  https://example.com/tail\n  \"Tail Title\"\n");
    parityBlocks.push("[MIXED CASE]: https://example.com/mixed\n");
    parityBlocks.push("> [img_end]: https://example.com/img.png\n");
    parityBlocks.push("- [list_ref]: https://example.com/list\n");
    for (let i = 0; i < 650; i += 1) {
      parityBlocks.push(`[ref_${i}]: https://example.com/item/${i}\n`);
    }
    parityBlocks.push("\nFinal check [from list][list_ref].\n");
    const parityLinkRefDoc = parityBlocks.join("\n");
    expect(parityLinkRefDoc.length).toBeGreaterThan(128 * 1024);

    // Multiline/blockquote/list link-ref definitions conservatively fall back to full parseAst.
    const parityPlan = resolveBoundedMarkdownPlan(parityLinkRefDoc);
    expect(parityPlan).toBeNull();

    const got = parseDocumentOnce(parityLinkRefDoc);
    expect(got.plainText).toBe(markdownToPlainText(parityLinkRefDoc));
    expect(got.excerpt).toBe(extractExcerpt(parityLinkRefDoc));
    const fullTree = parseAst(parityLinkRefDoc);
    const refSections = buildSectionIndexFromTree(fullTree, parityLinkRefDoc.length).map(
      ({ depth, text, slug, path, startOffset, endOffset }) => ({
        depth,
        text,
        slug,
        path,
        startOffset,
        endOffset,
      }),
    );
    expect(got.sections).toEqual(refSections);
    expect(got.plainText).toContain("Read Guide");
    expect(got.plainText).not.toContain("[Read Guide][guide_end]");
    expect(got.plainText).toContain("tail_ref");
    expect(got.plainText).not.toContain("[tail_ref]");
    expect(got.plainText).toContain("Diagram");
    expect(got.plainText).not.toContain("![Diagram][img_end]");
    expect(got.plainText).toContain("[not_a_def]");
    expect(got.plainText).toContain("from list");
    expect(got.plainText).not.toContain("[from list][list_ref]");
    expect(got.plainText).not.toContain("Tail Title");
    expect(got.wikilinks.length).toBe(651);
    expect(got.inlineTags).toContain("alpha");
    expect(got.excerpt.length).toBeLessThanOrEqual(200);

    // 1.5 MiB linkRef document (trailing definitions) splits into <= ~64-96 KiB chunks.
    const bodyParts: string[] = [];
    const defParts: string[] = [];
    let totalLinkRefLen = 0;
    let linkRefCount = 0;
    while (totalLinkRefLen <= 1.5 * 1024 * 1024) {
      const b = `Paragraph ${linkRefCount} with [link ${linkRefCount}][ref_${linkRefCount}] and [[Note ${linkRefCount}]].\n\n`;
      const d = `[ref_${linkRefCount}]: https://example.com/item/${linkRefCount}\n`;
      bodyParts.push(b);
      defParts.push(d);
      totalLinkRefLen += b.length + d.length;
      linkRefCount += 1;
    }
    const linkRef15MiB = bodyParts.join("") + defParts.join("");
    expect(linkRef15MiB.length).toBeGreaterThan(1.5 * 1024 * 1024);

    const linkRefPlan = resolveBoundedMarkdownPlan(linkRef15MiB);
    expect(linkRefPlan).not.toBeNull();
    expect(linkRefPlan?.ranges.length ?? 0).toBeGreaterThanOrEqual(20);
    for (const range of linkRefPlan?.ranges ?? []) {
      expect(range.end - range.start).toBeLessThanOrEqual(96 * 1024);
    }
    const parsedLinkRef = parseDocumentOnce(linkRef15MiB);
    expect(parsedLinkRef.wikilinks.length).toBe(linkRefCount);
    expect(parsedLinkRef.plainText).not.toContain("[link 0][ref_0]");
    expect(parsedLinkRef.plainText).toContain("link 0");
    const lastIdx = linkRefCount - 1;
    expect(parsedLinkRef.plainText).not.toContain(`[link ${lastIdx}][ref_${lastIdx}]`);
    expect(parsedLinkRef.plainText).toContain(`link ${lastIdx}`);
  });

  test("[P3a-I] differential parity: chunked single-line link-ref parse matches full parseAst", () => {
    const blocks: string[] = ["# Differential Top", ""];
    for (let i = 0; i < 500; i += 1) {
      blocks.push(`## Section ${i}`, "");
      blocks.push(
        `Paragraph ${i} cites [Item ${i}][ref_${i}], collapsed [common][], image ![Fig ${i}][fig_${i}], and \`code_${i}\`.`,
      );
      blocks.push("", "Filler ".repeat(30).trim(), "");
    }
    blocks.push("[common]: https://example.com/common");
    for (let i = 0; i < 500; i += 1) {
      blocks.push(`[ref_${i}]: https://example.com/ref/${i}`);
      blocks.push(`[fig_${i}]: https://example.com/fig/${i}.png`);
    }
    const doc = blocks.join("\n");
    expect(doc.length).toBeGreaterThan(128 * 1024);
    const plan = resolveBoundedMarkdownPlan(doc);
    expect(plan).not.toBeNull();
    expect(plan?.linkRefs?.rawLabelById.has("COMMON")).toBe(true);
    expect(plan?.ranges.length ?? 0).toBeGreaterThanOrEqual(2);
    for (const range of plan?.ranges ?? []) {
      expect(range.end - range.start).toBeLessThanOrEqual(96 * 1024);
    }

    const fullTree = parseAst(doc);
    const got = parseDocumentOnce(doc);
    const refSections = buildSectionIndexFromTree(fullTree, doc.length).map(
      ({ depth, text, slug, path, startOffset, endOffset }) => ({
        depth,
        text,
        slug,
        path,
        startOffset,
        endOffset,
      }),
    );
    expect(got.sections).toEqual(refSections);

    const refBlocks: string[] = [];
    for (const child of fullTree.children) {
      if (child.type === "heading" || child.type === "paragraph") {
        const text = mdastToString(child).trim();
        if (text) refBlocks.push(text);
      }
    }
    expect(got.plainText).toBe(refBlocks.join(" ").replace(/\s+/g, " ").trim());
    expect(got.excerpt).toBe(finalizeExcerptSegments(refBlocks, 200));
    expect(got.plainText).toContain("Item 0");
    expect(got.plainText).not.toContain("[Item 0][ref_0]");
    expect(got.plainText).not.toContain("![Fig 0][fig_0]");
  });

  test("[P3a-I] GFM footnote definitions bail out safely without injecting stub '#', and cross-chunk plainText matches full parseAst", () => {
    const pad = "Paragraph body with normal text and [[W]] #ok.\n\n";
    const footnoteDoc =
      `${pad.repeat(Math.ceil((140 * 1024) / pad.length))}` +
      "See note[^1].\n\n[^1]: Footnote body text.\n";
    expect(resolveBoundedMarkdownPlan(footnoteDoc)).toBeNull();
    const parsedFootnote = parseDocumentOnce(footnoteDoc);
    expect(parsedFootnote.plainText).toContain("Footnote body text.");

    // Exact cross-chunk link reference equivalence (plainText, excerpt, wikilinks, inlineTags, sections).
    const parts: string[] = [
      "# Top",
      "",
      "Check [Alpha][a], [Beta][b], [same], [Missing][m], and [Paren][p].",
      "",
    ];
    for (let i = 0; i < 400; i += 1) {
      parts.push(`Line ${i}: content filler padding with [Alpha][a] and [[Note${i % 5}]] #tg${i % 3}.\n\n${"z".repeat(300)}\n`);
    }
    parts.push("[a]: https://example.com/a\n");
    parts.push("[b]:\n  <https://example.com/b>\n  'quoted title'\n");
    parts.push("[SAME]: https://example.com/same\n");
    parts.push("[p]: https://en.wikipedia.org/wiki/Foo_(bar)\n");
    const doc = parts.join("\n");
    expect(doc.length).toBeGreaterThan(128 * 1024);

    const got = parseDocumentOnce(doc);
    expect(got.plainText).toBe(markdownToPlainText(doc));
    expect(got.excerpt).toBe(extractExcerpt(doc));
    expect(got.plainText).toContain("Alpha");
    expect(got.plainText).not.toContain("[Alpha][a]");
    expect(got.plainText).toContain("Beta");
    expect(got.plainText).not.toContain("quoted title");
    expect(got.plainText).toContain("[Missing][m]");
    expect(got.plainText).toContain("Paren");
    expect(got.plainText).not.toContain("[Paren][p]");
  });

  test("[P3c-L] hasCandidateLinkRefDef stays strictly O(N) on adversarial bracket inputs and matches CommonMark rules", () => {
    const sample1 = "[a\n".repeat(15_000) + "x".repeat(100_000);
    const sample2 = "[a\n".repeat(45_000);
    const sample1WithColon = `${sample1}:`;
    const sample2WithColon = `${sample2}tail:1`;

    const t0 = performance.now();
    const p1 = resolveBoundedMarkdownPlan(sample1);
    const p2 = resolveBoundedMarkdownPlan(sample2);
    const d1 = performance.now() - t0;

    const t1 = performance.now();
    expect(hasCandidateLinkRefDef(sample1WithColon)).toBe(false);
    expect(hasCandidateLinkRefDef(sample2WithColon)).toBe(false);
    const d2 = performance.now() - t1;

    const t2 = performance.now();
    parseDocumentOnce(sample1);
    parseDocumentOnce(sample2);
    const d3 = performance.now() - t2;

    expect(p1).toBeNull();
    expect(p2).toBeNull();
    expect(d1).toBeLessThan(100);
    expect(d2).toBeLessThan(100);
    expect(d3).toBeLessThan(1_000);

    expect(hasCandidateLinkRefDef("[foo\nbar]: https://example.com")).toBe(true);
    expect(hasCandidateLinkRefDef("> [foo\n> bar]: https://example.com")).toBe(true);
    expect(hasCandidateLinkRefDef(">\t[ref]: https://example.com")).toBe(true);
    expect(hasCandidateLinkRefDef("[foo\n\nbar]: https://example.com")).toBe(false);
    expect(hasCandidateLinkRefDef(`[${"a".repeat(1_000)}]: https://example.com`)).toBe(false);
  });

  test("[P3c-L] chunk 2+ starting with --- preserves body instead of swallowing it as YAML frontmatter", () => {
    const pad = "word\n\n".repeat(10_922);
    const doc = `${pad}---\nkey: value\n---\n\n${"more ".repeat(14_000)}`;
    expect(doc.length).toBeGreaterThan(128 * 1024);

    const withoutFm = parseAstWithoutFrontmatter("---\nkey: value\n---\n\nbody");
    expect(withoutFm.children.some((n) => n.type === "yaml")).toBe(false);
    expect(parseAst("---\nkey: value\n---\n\nbody").children.some((n) => n.type === "yaml")).toBe(true);

    const plan = resolveBoundedMarkdownPlan(doc);
    expect(plan).not.toBeNull();
    expect(plan?.ranges.length ?? 0).toBeGreaterThanOrEqual(2);
    const secondRange = plan?.ranges[1];
    expect(secondRange?.start ?? 0).toBeGreaterThan(0);
    expect(doc.slice(secondRange?.start ?? 0).startsWith("---\nkey: value\n---")).toBe(true);

    const parsed = parseDocumentOnce(doc);
    const fullTree = parseAst(doc);
    const fullPlainSegs: string[] = [];
    for (const child of fullTree.children) {
      if (child.type === "heading" || child.type === "paragraph") {
        const text = mdastToString(child).trim();
        if (text) fullPlainSegs.push(text);
      }
    }
    expect(parsed.plainText).toContain("key: value");
    expect(parsed.plainText).toBe(fullPlainSegs.join(" ").replace(/\s+/g, " ").trim());
  });

  test("[P3c-L] GFM footnote definition interrupting a paragraph forces full-document parse fallback", () => {
    const doc =
      "[a]: https://example.com\n\n" +
      "hello world\n".repeat(11_500) +
      "paragraph line\n[^1]: footnote body\n\nref [^1] and [link][a].\n";
    expect(doc.length).toBeGreaterThan(128 * 1024);
    expect(resolveBoundedMarkdownPlan(doc)).toBeNull();
    expect(parseDocumentOnce(doc).plainText).toContain("footnote body");
  });

  test("[P3c-L] blockquote/multiline link refs conservatively fall back and blockquote fences stay protected (T11/T3/T24b)", () => {
    const filler = "Plain paragraph text across chunks without headings.\n\n".repeat(1_300);

    // T11: >\t[ref]: https://example.com — nested blockquote definition -> full-document fallback.
    const t11DefLine = ">\t[ref]: https://example.com";
    const t11Doc = `Intro [click][ref].\n\n${filler}${t11DefLine}\n\n${filler}`;
    expect(resolveBoundedMarkdownPlan(t11Doc)).toBeNull();
    const t11Parsed = parseDocumentOnce(t11Doc);
    expect(t11Parsed.plainText).toContain("click");
    expect(t11Parsed.plainText).not.toContain("[click][ref]");
    expect(t11Parsed.plainText).toBe(markdownToPlainText(t11Doc));
    expect(t11Parsed.excerpt).toBe(extractExcerpt(t11Doc));

    // T3: > [foo\n> bar]: https://example.com — multiline + blockquote -> full-document fallback.
    const t3Doc = `Intro [link][foo bar].\n\n${filler}> [foo\n> bar]: https://example.com\n\n${filler}`;
    expect(resolveBoundedMarkdownPlan(t3Doc)).toBeNull();
    const t3Parsed = parseDocumentOnce(t3Doc);
    expect(t3Parsed.plainText).toContain("link");
    expect(t3Parsed.plainText).not.toContain("[link][foo bar]");
    expect(t3Parsed.plainText).toBe(markdownToPlainText(t3Doc));
    expect(t3Parsed.excerpt).toBe(extractExcerpt(t3Doc));

    // T24b: >\t```\n>\thello\n>\t```
    const beforeFence = "Paragraph line with [[RealLink]] #realt.\n\n".repeat(1_550);
    const fenceBody = Array.from(
      { length: 400 },
      (_, i) => `>\thello ${i} [[phantom-${i}]] #phantom-${i}`,
    ).join("\n");
    const t24bDoc = `${beforeFence}>\t\`\`\`\n${fenceBody}\n>\t\`\`\`\n\n${beforeFence}`;
    const t24bSplits = splitOversizedMarkdownForParse(t24bDoc);
    expect(t24bSplits).not.toBeNull();
    const fenceStart = t24bDoc.indexOf(">\t```");
    const fenceEnd = t24bDoc.indexOf("\n>\t```\n", fenceStart) + 7;
    for (const range of t24bSplits ?? []) {
      expect(range.end <= fenceStart || range.end >= fenceEnd).toBe(true);
    }
    const t24bParsed = parseDocumentOnce(t24bDoc);
    expect(t24bParsed.inlineTags).toEqual(["realt"]);
    expect(t24bParsed.wikilinks.every((w) => w.targetSlugOrTitle === "RealLink")).toBe(true);
  });

  test("[P3c-L] 64 KiB boundary preserves Setext headings and avoids cutting GFM tables unnecessarily", () => {
    const pad = "x\n".repeat(32_762);
    const setextDoc = `${pad}SetextTitle\n====\n${"body\n".repeat(15_000)}`;
    expect(setextDoc.length).toBeGreaterThan(128 * 1024);

    const setextPlan = resolveBoundedMarkdownPlan(setextDoc);
    expect(setextPlan).toBeNull();
    const parsedSetext = expectFullParseParity(setextDoc);
    expect(parsedSetext.sections.some((s) => s.depth === 1 && s.text.endsWith("SetextTitle"))).toBe(true);

    // GFM table crossing 64 KiB stays intact in one chunk when a prior break exists.
    const tablePrefix = `${"Plain filler line before the table.\n\n".repeat(1_715)}`;
    const tableHeader = "| Col A | Col B |\n";
    const tableDelim = "| --- | --- |\n";
    const tableRows = Array.from({ length: 120 }, (_, i) => `| row-${i} | val-${i} |\n`).join("");
    const tableDoc = `${tablePrefix}${tableHeader}${tableDelim}${tableRows}\n\n${"Trailing line.\n\n".repeat(4_500)}`;
    const tableStart = tableDoc.indexOf(tableHeader);
    const tableEnd = tableStart + tableHeader.length + tableDelim.length + tableRows.length;
    expect(tableStart).toBeLessThan(64 * 1024);
    expect(tableEnd).toBeGreaterThan(64 * 1024);

    const tablePlan = resolveBoundedMarkdownPlan(tableDoc);
    expect(tablePlan).not.toBeNull();
    for (const range of tablePlan?.ranges ?? []) {
      expect(range.end <= tableStart || range.end >= tableEnd).toBe(true);
    }

    // Oversized GFM table (> 64 KiB) with no prior break still stays bounded and keeps header+delim together.
    const hugeHeader = "| Key | Value |\n";
    const hugeDelim = "| --- | --- |\n";
    const hugeRows = Array.from({ length: 3_000 }, (_, i) => `| k_${String(i).padStart(4, "0")} | ${"v".repeat(40)} |\n`).join("");
    const hugeTableDoc = `${hugeHeader}${hugeDelim}${hugeRows}`;
    expect(hugeTableDoc.length).toBeGreaterThan(128 * 1024);
    const hugePlan = resolveBoundedMarkdownPlan(hugeTableDoc);
    expect(hugePlan).toBeNull();
    const parsedHugeTable = expectFullParseParity(hugeTableDoc);
    expect(parsedHugeTable.plainText).not.toContain("|");
  });

  test("[Fix 1-1] P1 differential parity: paragraph boundaries, raw HTML type 6, oversized GFM tables", () => {
    // P1-1: cross-line inline syntax must never be split at ordinary paragraph line boundaries.
    const crossLineCases = [
      "begin **bold spans\nacross the chunk boundary** end",
      "begin `code spans\nacross the chunk boundary` end",
      "begin [link spans\nacross the chunk boundary](https://example.com) end",
      "begin ![alt spans\nacross the chunk boundary](https://example.com/x.png) end",
      "begin hard break line  \nnext line end",
      "begin [[Wiki\nTarget]] end",
    ];
    for (const syntax of crossLineCases) {
      const doc = `${FIX_PREFIX}${syntax}\n\n${FIX_SUFFIX}`;
      const plan = resolveBoundedMarkdownPlan(doc);
      expect(plan).not.toBeNull();
      const syntaxStart = doc.indexOf(syntax);
      const syntaxEnd = syntaxStart + syntax.length;
      for (const range of plan?.ranges ?? []) {
        expect(range.end <= syntaxStart || range.end >= syntaxEnd).toBe(true);
      }
      expectFullParseParity(doc);
    }

    // P1-2: Type 6 raw HTML blocks stay protected until the next blank line (never same-line safe).
    const htmlCases = [
      "<div>closed</div>",
      "</div>",
      "<table><tr><td>x</td></tr></table>",
      "<ul><li>x</li></ul>",
      "<h1>Title</h1>",
      "<div/>",
    ];
    for (const html of htmlCases) {
      const doc = `${FIX_PREFIX}${html}\n# Heading after html no blank\nraw paragraph [[Wiki]] #tag\n\n${FIX_SUFFIX}`;
      const plan = resolveBoundedMarkdownPlan(doc);
      expect(plan).not.toBeNull();
      const htmlStart = FIX_PREFIX.length;
      const htmlBlockEnd = doc.indexOf("\n\n", htmlStart);
      for (const range of plan?.ranges ?? []) {
        expect(range.end <= htmlStart || range.end >= htmlBlockEnd).toBe(true);
      }
      const parsed = expectFullParseParity(doc);
      expect(parsed.inlineTags).not.toContain("tag");
      expect(parsed.wikilinks).toEqual([]);
      expect(parsed.sections.some((section) => section.text.includes("Heading after html"))).toBe(false);
    }
    const divDefDoc = `${FIX_PREFIX}<div>closed</div>\n[later]: https://example.com\n\nUse [click][later].\n\n${FIX_SUFFIX}`;
    const divDefPlan = resolveBoundedMarkdownPlan(divDefDoc);
    expect(divDefPlan).not.toBeNull();
    expect(divDefPlan?.linkRefs).toBeNull();
    expect(expectFullParseParity(divDefDoc).plainText).toContain("[click][later]");

    // P1-3: oversized GFM table without safe blank boundaries falls back whole-document.
    const hugeTable = `| Key | Value |\n| --- | --- |\n${Array.from({ length: 3_000 }, (_, i) => `| k_${String(i).padStart(4, "0")} | ${"v".repeat(40)} |\n`).join("")}`;
    expect(resolveBoundedMarkdownPlan(hugeTable)).toBeNull();
    const parsedHugeTable = expectFullParseParity(hugeTable);
    expect(parsedHugeTable.plainText).not.toContain("|");
  });

  test("[Fix 1-1] P2 differential parity: Setext headings, escaped link-ref labels, destination validation", () => {
    // P2-1: Setext headings crossing 64 KiB stay intact or fall back whole-document.
    const setextDoc = `${"x\n".repeat(32_762)}SetextTitle\n====\n${"body\n".repeat(15_000)}`;
    expect(resolveBoundedMarkdownPlan(setextDoc)).toBeNull();
    expectFullParseParity(setextDoc);
    const smallSetextDoc = `${"x".repeat(65_530)}\nSmallTitle\n---\n\n${FIX_SUFFIX}`;
    expect(resolveBoundedMarkdownPlan(smallSetextDoc)).not.toBeNull();
    expectFullParseParity(smallSetextDoc);
    const crlfSetextDoc = `${"x\r\n".repeat(32_762)}SetextTitle\r\n====\r\n${"body\r\n".repeat(15_000)}`;
    expect(resolveBoundedMarkdownPlan(crlfSetextDoc)).toBeNull();
    expectFullParseParity(crlfSetextDoc);

    // P2-2: escaped link-ref label candidate detection + conservative fallback parity.
    expect(hasCandidateLinkRefDef("[a\\]b]: https://example.com")).toBe(true);
    const escapedLabelDoc = `Use [click][a\\]b] here near start.\n\n${FIX_PREFIX}${FIX_SUFFIX}\n[a\\]b]: https://example.com/x\n`;
    expect(resolveBoundedMarkdownPlan(escapedLabelDoc)).toBeNull();
    const parsedEscaped = expectFullParseParity(escapedLabelDoc);
    expect(parsedEscaped.plainText).toContain("Use click here near start.");
    expect(parsedEscaped.plainText).not.toContain("[click][a\\]b]");

    // P2-3: invalid destinations bail to full parse; valid balanced destination/title still chunks.
    const invalidDefs = [
      "[bad]: https://example.com/(",
      "[bad]: <",
      "[bad]: https://example.com/)",
      "[bad]: <https://example.com/<x>",
      "[bad]: https://example.com/ \"unclosed",
    ];
    for (const def of invalidDefs) {
      const doc = `Use [click][bad] near start.\n\n${FIX_PREFIX}${FIX_SUFFIX}\n${def}\n`;
      expect(resolveBoundedMarkdownPlan(doc)).toBeNull();
      const parsed = expectFullParseParity(doc);
      expect(parsed.plainText).toContain("[click][bad]");
    }
    const validDefDoc = `Use [click][good] near start.\n\n${FIX_PREFIX}${FIX_SUFFIX}\n[good]: https://en.wikipedia.org/wiki/Foo_(bar) "Title"\n`;
    expect(resolveBoundedMarkdownPlan(validDefDoc)).not.toBeNull();
    const parsedValidDef = expectFullParseParity(validDefDoc);
    expect(parsedValidDef.plainText).toContain("Use click near start.");
    expect(parsedValidDef.plainText).not.toContain("Title");
  });

  test("[Fix 1-1] P2-4 differential parity: inline cross-line HTML comments bail without leaking signals", () => {
    const inlineCommentDoc = `${FIX_PREFIX}text before <!-- comment opening\ninside comment [[Wiki]] #tag end\ncomment closes --> after text\n\n${FIX_SUFFIX}`;
    expect(resolveBoundedMarkdownPlan(inlineCommentDoc)).toBeNull();
    const parsedInlineComment = expectFullParseParity(inlineCommentDoc);
    expect(parsedInlineComment.inlineTags).not.toContain("tag");
    expect(parsedInlineComment.wikilinks).toEqual([]);
    const closedInlineCommentDoc = `${FIX_PREFIX}text before <!-- closed --> after text\n\n${FIX_SUFFIX}`;
    expect(resolveBoundedMarkdownPlan(closedInlineCommentDoc)).not.toBeNull();
    expectFullParseParity(closedInlineCommentDoc);
  });

  test("[B1 v5.2] closed multiline <pre> prefix keeps bounded chunking and full-field parity", () => {
    const preHead = "<pre>\nconst alpha = 1;\nconst beta = 2;\n</pre>\n\n";
    const unit = "Paragraph with [[Wiki Target]] and [ref][r1] and #tag1 prose content.\n\n";
    const doc =
      preHead + unit.repeat(Math.ceil((136 * 1024 - preHead.length) / unit.length)) +
      "[r1]: https://example.com/ref1\n";
    expect(doc.length).toBeGreaterThan(128 * 1024);

    const plan = resolveBoundedMarkdownPlan(doc);
    expect(plan).not.toBeNull();
    expect(plan?.ranges.length ?? 0).toBeGreaterThanOrEqual(2);
    const preEnd = doc.indexOf("</pre>") + "</pre>".length;
    for (const range of plan?.ranges ?? []) {
      expect(range.end).toBeGreaterThanOrEqual(preEnd);
    }

    const parsed = parseDocumentOnce(doc);
    expect(parsed).toEqual(fullParseAstReference(doc));
    expect(parsed.plainText).toBe(markdownToPlainText(doc));
    expect(parsed.excerpt).toBe(extractExcerpt(doc));
    expect(parsed.wikilinks.length).toBeGreaterThan(0);
    expect(parsed.inlineTags).toContain("tag1");
  });

  test("[B1 v5.2] closed multiline <div> prefix chunks safely; no-blank type6 never leaks signals", () => {
    const divHead = "<div>\nclosed block\n</div>\n\n";
    const unit = "Paragraph with [[Wiki Target]] and [ref][r1] and #tag1 prose content.\n\n";
    const doc =
      divHead + unit.repeat(Math.ceil((136 * 1024 - divHead.length) / unit.length)) +
      "[r1]: https://example.com/ref1\n";
    expect(doc.length).toBeGreaterThan(128 * 1024);

    const plan = resolveBoundedMarkdownPlan(doc);
    expect(plan).not.toBeNull();
    expect(plan?.ranges.length ?? 0).toBeGreaterThanOrEqual(2);
    const divEnd = doc.indexOf("</div>") + "</div>".length;
    for (const range of plan?.ranges ?? []) {
      expect(range.end).toBeGreaterThanOrEqual(divEnd);
    }

    const parsed = parseDocumentOnce(doc);
    expect(parsed).toEqual(fullParseAstReference(doc));
    expect(parsed.plainText).toBe(markdownToPlainText(doc));
    expect(parsed.excerpt).toBe(extractExcerpt(doc));
    expect(parsed.wikilinks.length).toBeGreaterThan(0);
    expect(parsed.inlineTags).toContain("tag1");

    const noBlankDoc =
      "Filler paragraph text.\n\n".repeat(3_000) +
      "<div>closed</div>\n# Heading no blank\nraw paragraph [[Leak]] #leak\n\n" +
      "Tail paragraph text.\n\n".repeat(3_000);
    expect(noBlankDoc.length).toBeGreaterThan(128 * 1024);
    expect(resolveBoundedMarkdownPlan(noBlankDoc)).not.toBeNull();
    const parsedNoBlank = expectFullParseParity(noBlankDoc);
    expect(parsedNoBlank.inlineTags).not.toContain("leak");
    expect(parsedNoBlank.wikilinks).toEqual([]);
    expect(parsedNoBlank.sections.some((section) => section.text.includes("Heading no blank"))).toBe(false);
  });

  test("[B1 v5.2] unsegmentable markdown exceeding maxUnboundedBytes throws MarkdownBoundedParseLimitError", () => {
    const maxUnboundedBytes = 64 * 1024;
    const unclosedPre = `<pre>\n${"hidden prose line\n".repeat(Math.ceil((200 * 1024) / 18))}`;
    expect(resolveBoundedMarkdownPlan(unclosedPre)).toBeNull();
    const utf8Bytes = computeUtf8ByteLength(unclosedPre);
    expect(utf8Bytes).toBeGreaterThan(maxUnboundedBytes);

    let thrown: unknown;
    try {
      parseDocumentOnce(unclosedPre, { maxUnboundedBytes });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(MarkdownBoundedParseLimitError);
    const limitErr = thrown as MarkdownBoundedParseLimitError;
    expect(limitErr.utf8Bytes).toBe(utf8Bytes);
    expect(limitErr.maxUnboundedBytes).toBe(maxUnboundedBytes);
    expect(limitErr.reason.length).toBeGreaterThan(0);

    const hugeNoBlankBlock = `<div>${"x".repeat(200 * 1024)}`;
    expect(resolveBoundedMarkdownPlan(hugeNoBlankBlock)).toBeNull();
    expect(() => parseDocumentOnce(hugeNoBlankBlock, { maxUnboundedBytes })).toThrow(MarkdownBoundedParseLimitError);
  });

  test("[P1-2 v5.2] oversized single closed chunk is rejected by maxUnboundedBytes and assertBoundedMarkdownParseLimit", () => {
    const maxUnboundedBytes = 512 * 1024;
    const pad64k = "Paragraph filler text for safe split boundary.\n\n".repeat(1_400);
    const closedPre600k = `<pre>\n${"pre line content\n".repeat(Math.ceil((600 * 1024) / 17))}</pre>\n\n`;
    const closedDiv600k = `<div>\n${"div line content\n".repeat(Math.ceil((600 * 1024) / 17))}</div>\n\n`;
    const cases: ReadonlyArray<{ label: string; doc: string }> = [
      { label: "closed <pre> flanked by 64KiB", doc: `${pad64k}${closedPre600k}${pad64k}` },
      { label: "closed <div> flanked by 64KiB", doc: `${pad64k}${closedDiv600k}${pad64k}` },
      { label: "single heading + closed <pre>", doc: `# Heading\n\n${closedPre600k}` },
    ];
    for (const { doc } of cases) {
      const plan = resolveBoundedMarkdownPlan(doc);
      expect(plan).not.toBeNull();
      let parseErr: unknown;
      try { parseDocumentOnce(doc, { maxUnboundedBytes }); } catch (err) { parseErr = err; }
      expect(parseErr).toBeInstanceOf(MarkdownBoundedParseLimitError);
      expect((parseErr as MarkdownBoundedParseLimitError).reason).toBe("chunk-exceeds-unbounded-limit");
      expect((parseErr as MarkdownBoundedParseLimitError).utf8Bytes).toBeGreaterThan(maxUnboundedBytes);

      let guardErr: unknown;
      try { assertBoundedMarkdownParseLimit(doc, maxUnboundedBytes); } catch (err) { guardErr = err; }
      expect(guardErr).toBeInstanceOf(MarkdownBoundedParseLimitError);
      expect((guardErr as MarkdownBoundedParseLimitError).reason).toBe("chunk-exceeds-unbounded-limit");
    }

    const segmentableLarge = `${pad64k}`.repeat(10);
    expect(computeUtf8ByteLength(segmentableLarge)).toBeGreaterThan(maxUnboundedBytes);
    expect(() => assertBoundedMarkdownParseLimit(segmentableLarge, maxUnboundedBytes)).not.toThrow();

    const unclosedPre630k = `<pre>\n${"unclosed pre line\n".repeat(Math.ceil((630 * 1024) / 18))}`;
    expect(computeUtf8ByteLength(unclosedPre630k)).toBeGreaterThan(620 * 1024);
    expect(resolveBoundedMarkdownPlan(unclosedPre630k)).toBeNull();
    expect(() => parseDocumentOnce(unclosedPre630k, { maxUnboundedBytes })).toThrow(MarkdownBoundedParseLimitError);
    expect(() => assertBoundedMarkdownParseLimit(unclosedPre630k, maxUnboundedBytes)).toThrow(MarkdownBoundedParseLimitError);

    const headingPlain1500k = `## Body\n\n${"b".repeat(1_500_000)}`;
    const headingPlainPlan = resolveBoundedMarkdownPlan(headingPlain1500k);
    expect(headingPlainPlan).not.toBeNull();
    expect(isPlainProseWithoutMarkdownSyntax(headingPlain1500k.slice(headingPlainPlan?.ranges[1]?.start ?? 0))).toBe(true);
    expect(() => assertBoundedMarkdownParseLimit(headingPlain1500k, maxUnboundedBytes)).not.toThrow();
    const parsedHeadingPlain = parseDocumentOnce(headingPlain1500k, { maxUnboundedBytes });
    expect(parsedHeadingPlain.plainText).toBe(`Body ${"b".repeat(1_500_000)}`);
    expect(parsedHeadingPlain.excerpt).toBe(`Body · ${"b".repeat(192)}…`);
    expect(parsedHeadingPlain.sections).toEqual([
      {
        depth: 2,
        text: "Body",
        slug: "body",
        path: ["Body"],
        startOffset: 0,
        endOffset: headingPlain1500k.length,
      },
    ]);
    expect(parsedHeadingPlain.inlineTags).toEqual([]);
    expect(parsedHeadingPlain.wikilinks).toEqual([]);
    expect(markdownToPlainText(headingPlain1500k)).toBe(parsedHeadingPlain.plainText);
    expect(extractExcerpt(headingPlain1500k)).toBe(parsedHeadingPlain.excerpt);

    const multiParaPlainChunk = Array.from({ length: 1_200 }, (_, i) => `Paragraph ${i} ${"x".repeat(520)}`).join("\n\n");
    const headingMultiPara = `## Body\n\n${multiParaPlainChunk}`;
    expect(computeUtf8ByteLength(multiParaPlainChunk)).toBeGreaterThan(maxUnboundedBytes);
    expect(() => assertBoundedMarkdownParseLimit(headingMultiPara, maxUnboundedBytes)).not.toThrow();
    const parsedMultiPara = parseDocumentOnce(headingMultiPara, { maxUnboundedBytes });
    expect(parsedMultiPara.excerpt).toBe(finalizeExcerptSegments(["Body", "Paragraph 0 " + "x".repeat(520)], 200));
    expect(extractExcerpt(headingMultiPara)).toBe(parsedMultiPara.excerpt);
    expect(markdownToPlainText(headingMultiPara)).toBe(parsedMultiPara.plainText);

    const mixedPlainAndSyntax = `## Body\n\n${"b".repeat(600 * 1024)}\n\n${closedPre600k}`;
    expect(() => assertBoundedMarkdownParseLimit(mixedPlainAndSyntax, maxUnboundedBytes)).toThrow(MarkdownBoundedParseLimitError);
    expect(() => parseDocumentOnce(mixedPlainAndSyntax, { maxUnboundedBytes })).toThrow(MarkdownBoundedParseLimitError);
  });

  test("[P2-1 v5.2] safe single-line inline/Type-7 HTML tags preserve full parseAst parity without global bail", () => {
    const inlineAndType7Cases = [
      "<span>text</span>",
      "<em>text</em>",
      '<a href="https://example.com">link</a>',
      "<code>snippet</code>",
      "<strong>bold</strong>",
      '<a title="a>b">quoted gt</a>',
      "<br>",
      "<br/>",
      "<br />",
      "<custom-tag>",
      "<br> trailing text",
      "<span>open\n</span>",
    ];
    for (const snippet of inlineAndType7Cases) {
      const withBlank = `${FIX_PREFIX}${snippet}\n\n${FIX_SUFFIX}`;
      expect(resolveBoundedMarkdownPlan(withBlank)).not.toBeNull();
      expectFullParseParity(withBlank);
      const noBlankHeading = `${FIX_PREFIX}${snippet}\n# Heading no blank\n\n${FIX_SUFFIX}`;
      expect(resolveBoundedMarkdownPlan(noBlankHeading)).not.toBeNull();
      expectFullParseParity(noBlankHeading);
    }

    const bailCases = [
      '<a\nhref="https://example.com">multiline open</a>',
      "<span>text</span> <!-- unclosed comment\nstill hidden\n-->",
    ];
    for (const snippet of bailCases) {
      const doc = `${FIX_PREFIX}${snippet}\n\n${FIX_SUFFIX}`;
      expect(resolveBoundedMarkdownPlan(doc)).toBeNull();
      expectFullParseParity(doc);
    }

    const para = "Normal paragraph prose with [[Wiki]] and #tag words.\n\n";
    const bigWithInline = `${"<span>intro</span>\n\n"}${para.repeat(Math.ceil((600 * 1024) / para.length))}`;
    const bigWithBr = `${"<br>\n\n"}${para.repeat(Math.ceil((600 * 1024) / para.length))}`;
    for (const doc of [bigWithInline, bigWithBr]) {
      expect(computeUtf8ByteLength(doc)).toBeGreaterThan(512 * 1024);
      expect(resolveBoundedMarkdownPlan(doc)).not.toBeNull();
      expect(() => assertBoundedMarkdownParseLimit(doc, 512 * 1024)).not.toThrow();
    }
  }, 15_000);

  test("[F4 v5.2] >64 KiB plain prose containing U+0000 rejects fast path and matches parseAst U+FFFD replacement", () => {
    const nulProse = `Hello\u0000World\n\n${"Plain prose sentence without syntax.\n\n".repeat(1_800)}Tail\u0000End`;
    expect(nulProse.length).toBeGreaterThan(65_536);
    expect(isPlainProseWithoutMarkdownSyntax(nulProse)).toBe(false);

    const parsed = expectFullParseParity(nulProse);
    expect(parsed.plainText).toContain("Hello\uFFFDWorld");
    expect(parsed.plainText).toContain("Tail\uFFFDEnd");
    expect(parsed.plainText).not.toContain("\u0000");
    expect(parsed.excerpt).toContain("Hello\uFFFDWorld");
    expect(parsed.excerpt).not.toContain("\u0000");
    expect(markdownToPlainText(nulProse)).toBe(parsed.plainText);
    expect(extractExcerpt(nulProse)).toBe(parsed.excerpt);
  });

  test("[R6 v5.2] preserves prior safe break before huge line so 2 MiB plain append passes while 600 KiB syntax block fails closed", () => {
    const maxUnboundedBytes = 512 * 1024;
    const body1500k = "b".repeat(1_500_000);
    const tail597k = "a".repeat(597_141);
    const plain2MiB = `## Body\n\n${body1500k}\n\n${tail597k}`;
    expect(computeUtf8ByteLength(plain2MiB)).toBe(2 * 1024 * 1024);

    const plainPlan = resolveBoundedMarkdownPlan(plain2MiB);
    expect(plainPlan).not.toBeNull();
    expect(plainPlan?.ranges[0]).toEqual({ start: 0, end: 9 });
    expect(plain2MiB.slice(plainPlan?.ranges[0]?.start ?? 0, plainPlan?.ranges[0]?.end ?? 0)).toBe("## Body\n\n");
    for (const range of (plainPlan?.ranges ?? []).slice(1)) {
      expect(isPlainProseWithoutMarkdownSyntax(plain2MiB.slice(range.start, range.end))).toBe(true);
    }

    expect(() => assertBoundedMarkdownParseLimit(plain2MiB, maxUnboundedBytes)).not.toThrow();
    const parsedPlain = parseDocumentOnce(plain2MiB, { maxUnboundedBytes });
    const fullTree = parseAst(plain2MiB);
    const fullSections = buildSectionIndexFromTree(fullTree, plain2MiB.length).map(
      ({ depth, text, slug, path, startOffset, endOffset }) => ({
        depth,
        text,
        slug,
        path,
        startOffset,
        endOffset,
      }),
    );
    const fullSegs: string[] = [];
    for (const child of fullTree.children) {
      if (child.type === "heading" || child.type === "paragraph") {
        const text = mdastToString(child).trim();
        if (text) fullSegs.push(text);
      }
    }
    expect(parsedPlain).toEqual({
      plainText: fullSegs.join(" ").replace(/\s+/g, " ").trim(),
      excerpt: finalizeExcerptSegments(fullSegs, 200),
      inlineTags: [],
      wikilinks: [],
      sections: fullSections,
    });

    const closedPre600k = `<pre>\n${"pre line content\n".repeat(Math.ceil((600 * 1024) / 17))}</pre>`;
    const closedPreDoc = `## Body\n\n${closedPre600k}\n\n${"a".repeat(100_000)}`;
    const closedPrePlan = resolveBoundedMarkdownPlan(closedPreDoc);
    expect(closedPrePlan).not.toBeNull();
    expect(closedPrePlan?.ranges[0]).toEqual({ start: 0, end: 9 });
    for (const doc of [
      closedPreDoc,
      `## Body\n\n<div>\n${"div line content\n".repeat(Math.ceil((600 * 1024) / 17))}</div>\n\n${"a".repeat(100_000)}`,
    ]) {
      let guardErr: unknown;
      try { assertBoundedMarkdownParseLimit(doc, maxUnboundedBytes); } catch (err) { guardErr = err; }
      expect(guardErr).toBeInstanceOf(MarkdownBoundedParseLimitError);
      expect((guardErr as MarkdownBoundedParseLimitError).reason).toBe("chunk-exceeds-unbounded-limit");

      let parseErr: unknown;
      try { parseDocumentOnce(doc, { maxUnboundedBytes }); } catch (err) { parseErr = err; }
      expect(parseErr).toBeInstanceOf(MarkdownBoundedParseLimitError);
      expect((parseErr as MarkdownBoundedParseLimitError).reason).toBe("chunk-exceeds-unbounded-limit");
    }
  });
});
