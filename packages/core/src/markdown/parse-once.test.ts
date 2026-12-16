import { describe, expect, test } from "bun:test";
import { stripLeadingDuplicateExcerptTitle } from "./inline-tokenizer.ts";
import {
  extractExcerpt,
  finalizeExcerptSegments,
  markdownToPlainText,
  parseDocumentOnce,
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
});
