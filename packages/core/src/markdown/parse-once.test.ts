import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { toString as mdastToString } from "mdast-util-to-string";
import { parseAst } from "./ast.ts";
import { stripLeadingDuplicateExcerptTitle } from "./inline-tokenizer.ts";
import { buildSectionIndexFromTree } from "./sections.ts";
import {
  extractExcerpt,
  finalizeExcerptSegments,
  isPlainProseWithoutMarkdownSyntax,
  markdownToPlainText,
  parseDocumentOnce,
  splitLargeMarkdownAtTopLevelHeadings,
  splitOversizedMarkdownForParse,
} from "./parse-once.ts";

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

    // Reference link definitions and multi-line HTML blocks bail out to full parse.
    expect(splitOversizedMarkdownForParse(`${doc}\n\n[ref]: https://example.com\n`)).toBeNull();
    expect(splitOversizedMarkdownForParse(`${doc}\n\n<!-- multi\nline comment -->\n`)).toBeNull();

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

    // Blockquote-nested reference link definitions also bail out to full parse.
    expect(splitOversizedMarkdownForParse(`${doc}\n\n> [bq-ref]: https://example.com\n`)).toBeNull();
  });
});
