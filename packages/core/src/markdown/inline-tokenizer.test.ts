import { describe, expect, it } from "bun:test";
import {
  isSafeInlineMarkdownHref,
  stripLeadingDuplicateExcerptTitle,
  tokenizeInlineMarkdown,
} from "./inline-tokenizer.ts";
import {
  parseBlockRefId,
  parseWikilinkInner,
  remarkInkadeHighlights,
  remarkInkadeWikilinks,
  type MdastRoot,
} from "./syntax-wikilink.ts";

describe("packages/core inline-tokenizer & syntax-wikilink", () => {
  it("tokenizes bold, italic, strike, highlight, inline code, wikilinks, blockrefs, tags, links, and citations", () => {
    const tokens = tokenizeInlineMarkdown(
      "Review **bold**, *em*, ~~old~~, ==key==, `fn_name`, [[Spec#Auth|Auth Doc]], ((nod_42)), [Site](https://inkade.app), #架构/移动端 [2]",
      { allowCitations: true },
    );

    expect(tokens).toContainEqual({ kind: "bold", inner: "bold" });
    expect(tokens).toContainEqual({ kind: "italic", inner: "em" });
    expect(tokens).toContainEqual({ kind: "strike", inner: "old" });
    expect(tokens).toContainEqual({ kind: "highlight", inner: "key" });
    expect(tokens).toContainEqual({ kind: "code", value: "fn_name" });
    expect(tokens).toContainEqual({
      kind: "wikilink",
      parsed: {
        raw: "[[Spec#Auth|Auth Doc]]",
        target: "Spec",
        heading: "Auth",
        alias: "Auth Doc",
        displayText: "Auth Doc",
        fullTarget: "Spec#Auth",
        isAdeThread: false,
      },
    });
    expect(tokens).toContainEqual({ kind: "blockref", refId: "nod_42" });
    expect(tokens).toContainEqual({
      kind: "link",
      label: "Site",
      url: "https://inkade.app",
      safe: true,
    });
    expect(tokens).toContainEqual({ kind: "tag", tag: "架构/移动端" });
    expect(tokens).toContainEqual({ kind: "citation", index: 2 });
  });

  it("round-trips Markdown-escaped block refs back to the exact node id", () => {
    expect(parseBlockRefId("blk\\_abc123")).toBe("blk_abc123");
    expect(parseBlockRefId("blk_abc123")).toBe("blk_abc123");
    expect(parseBlockRefId("blk\\_a(b")).toBeNull();
    expect(tokenizeInlineMarkdown("See ((blk\\_abc123)) now")).toContainEqual({
      kind: "blockref",
      refId: "blk_abc123",
    });
    expect(tokenizeInlineMarkdown("((blk_abc123))")).toContainEqual({
      kind: "blockref",
      refId: "blk_abc123",
    });
  });

  it("treats 3/6/8-digit CSS hex color literals as plain text instead of inline tags", () => {
    const tokens = tokenizeInlineMarkdown(
      "OLED #0B0C0E, card (#14161B), white #FFFFFF, short #fff, alpha #0B0C0EFF, real #design-system and #技术调研",
    );

    const tagTokens = tokens.filter((t) => t.kind === "tag");
    expect(tagTokens).toEqual([
      { kind: "tag", tag: "design-system" },
      { kind: "tag", tag: "技术调研" },
    ]);
    const cjkTags = tokenizeInlineMarkdown(
      "测试，#逗号、#顿号；#分号：#冒号！#感叹？#问号。#句号（#圆）【#方】「#直」『#双直』《#书名》 [#anchor](https://example.com) [[#section]] https://a.com/#frag foo#bar",
    ).filter((t) => t.kind === "tag");
    expect(cjkTags).toEqual([
      { kind: "tag", tag: "逗号" },
      { kind: "tag", tag: "顿号" },
      { kind: "tag", tag: "分号" },
      { kind: "tag", tag: "冒号" },
      { kind: "tag", tag: "感叹" },
      { kind: "tag", tag: "问号" },
      { kind: "tag", tag: "句号" },
      { kind: "tag", tag: "圆" },
      { kind: "tag", tag: "方" },
      { kind: "tag", tag: "直" },
      { kind: "tag", tag: "双直" },
      { kind: "tag", tag: "书名" },
    ]);
    const joinedText = tokens
      .filter((t) => t.kind === "text")
      .map((t) => t.value)
      .join("");
    expect(joinedText).toContain("#0B0C0E");
    expect(joinedText).toContain("#14161B");
    expect(joinedText).toContain("#FFFFFF");
    expect(joinedText).toContain("#fff");
    expect(joinedText).toContain("#0B0C0EFF");
  });

  it("never breaks snake_case identifiers into underscore emphasis", () => {
    const tokens = tokenizeInlineMarkdown("Check sync_engine_state and _italic_ and __bold__.");
    expect(tokens).toContainEqual({ kind: "text", value: "Check sync_engine_state and " });
    expect(tokens).toContainEqual({ kind: "italic", inner: "italic" });
    expect(tokens).toContainEqual({ kind: "bold", inner: "bold" });
  });

  it("keeps unclosed delimiter runs as plain text without quadratic rescans", () => {
    // Regression: a 64KB bullet of `**a ` used to rescan to end-of-line per opener (~10s freeze).
    const unclosedBold = "**a ".repeat(4_000);
    expect(tokenizeInlineMarkdown(unclosedBold)).toEqual([{ kind: "text", value: unclosedBold }]);
    expect(tokenizeInlineMarkdown("==a ".repeat(2_000))).toEqual([
      { kind: "text", value: "==a ".repeat(2_000) },
    ]);
    expect(tokenizeInlineMarkdown("[a ".repeat(2_000) + "]")).toEqual([
      { kind: "text", value: "[a ".repeat(2_000) + "]" },
    ]);
    expect(tokenizeInlineMarkdown("[a](b".repeat(2_000))).toEqual([
      { kind: "text", value: "[a](b".repeat(2_000) },
    ]);

    // Successful pairs after long runs of dead openers resolve exactly as they did before the rewrite
    // (first acceptable closer wins, no trimming or re-pairing).
    expect(tokenizeInlineMarkdown("**a **ok**")).toEqual([{ kind: "bold", inner: "a **ok" }]);
    expect(tokenizeInlineMarkdown("ok **bold** tail")).toContainEqual({ kind: "bold", inner: "bold" });
    expect(tokenizeInlineMarkdown("[a ".repeat(3) + "[b](https://x.y)")).toContainEqual({
      kind: "link",
      label: "b",
      url: "https://x.y",
      safe: true,
    });
  });

  it("blocks unsafe link href schemes while allowing safe external/internal targets", () => {
    expect(isSafeInlineMarkdownHref("https://inkade.app/docs")).toBe(true);
    expect(isSafeInlineMarkdownHref("mailto:team@inkade.app")).toBe(true);
    expect(isSafeInlineMarkdownHref("/docs/doc_1")).toBe(true);
    expect(isSafeInlineMarkdownHref("inkade://doc/doc_1")).toBe(true);

    expect(isSafeInlineMarkdownHref("javascript:alert(1)")).toBe(false);
    expect(isSafeInlineMarkdownHref("vbscript:msgbox(1)")).toBe(false);
    expect(isSafeInlineMarkdownHref("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isSafeInlineMarkdownHref("data:image/svg+xml,<svg/>")).toBe(false);
    expect(isSafeInlineMarkdownHref("//evil.example/payload")).toBe(false);
    expect(isSafeInlineMarkdownHref("wikilink:Foo")).toBe(false);

    const xssTokens = tokenizeInlineMarkdown("[click](javascript:alert(1))");
    expect(xssTokens).toEqual([
      { kind: "link", label: "click", url: "javascript:alert(1)", safe: false },
    ]);
  });

  it("parses ADE thread wikilinks and transforms MDAST wikilink/highlight nodes outside code", () => {
    expect(parseWikilinkInner("ade:bnd_99:codex|Fix Sync")).toEqual({
      raw: "[[ade:bnd_99:codex|Fix Sync]]",
      target: "ade:bnd_99:codex",
      heading: null,
      alias: "Fix Sync",
      displayText: "Fix Sync",
      fullTarget: "ade:bnd_99:codex",
      isAdeThread: true,
      adeBindingId: "bnd_99",
      adeKind: "codex",
    });
    expect(parseWikilinkInner("   ")).toBeNull();

    const tree: MdastRoot = {
      type: "root",
      children: [
        {
          type: "paragraph",
          children: [
            { type: "text", value: "See [[Roadmap#Q1]] and ==focus==" },
            { type: "inlineCode", value: "[[Ignored]] ==no==" },
          ],
        },
      ],
    };

    remarkInkadeWikilinks()(tree);
    remarkInkadeHighlights()(tree);

    const paraChildren = tree.children[0]?.children ?? [];
    expect(paraChildren.some((n) => n.type === "link" && n.url === "wikilink:Roadmap%23Q1")).toBe(true);
    expect(paraChildren.some((n) => n.data?.hName === "mark")).toBe(true);
    expect(paraChildren.find((n) => n.type === "inlineCode")?.value).toBe("[[Ignored]] ==no==");
  });

  it("strips leading duplicate titles from excerpts while preserving highlights, list markers, and word boundaries", () => {
    expect(
      stripLeadingDuplicateExcerptTitle(
        "Mobile Architecture This document explains local-first sync.",
        "Mobile Architecture",
      ),
    ).toBe("This document explains local-first sync.");

    expect(
      stripLeadingDuplicateExcerptTitle("架构设计方案 本文介绍移动端原生优先架构", "架构设计方案"),
    ).toBe("本文介绍移动端原生优先架构");

    expect(
      stripLeadingDuplicateExcerptTitle("# Field Notes\n\n- First bullet", "Field Notes"),
    ).toBe("- First bullet");

    expect(
      stripLeadingDuplicateExcerptTitle("## Field Notes — Observed today", "Field Notes"),
    ).toBe("Observed today");

    expect(
      stripLeadingDuplicateExcerptTitle(
        "==Offline== ==Sync== Engine: Local SQLite ==Sync== queue",
        "Offline Sync Engine",
      ),
    ).toBe("Local SQLite ==Sync== queue");

    expect(
      stripLeadingDuplicateExcerptTitle("==架构设计==：本文讨论 ==架构== 分层", "架构设计"),
    ).toBe("本文讨论 ==架构== 分层");

    expect(
      stripLeadingDuplicateExcerptTitle("==Mobile Plan: Overview==", "Mobile Plan"),
    ).toBe("==Overview==");

    expect(stripLeadingDuplicateExcerptTitle("==Mobile Plan==", "Mobile Plan")).toBe("");
    expect(stripLeadingDuplicateExcerptTitle("Mobile Plan", "Mobile Plan")).toBe("");

    // Word boundaries and non-matching excerpts stay untouched
    expect(
      stripLeadingDuplicateExcerptTitle("Reactive Streams Guide", "React"),
    ).toBe("Reactive Streams Guide");
    expect(stripLeadingDuplicateExcerptTitle("架构师团队指南", "架构")).toBe("架构师团队指南");
    expect(
      stripLeadingDuplicateExcerptTitle("Unrelated intro mentioning Mobile Plan", "Mobile Plan"),
    ).toBe("Unrelated intro mentioning Mobile Plan");
    expect(stripLeadingDuplicateExcerptTitle("Some excerpt", "   ")).toBe("Some excerpt");
    expect(stripLeadingDuplicateExcerptTitle("   ", "Title")).toBe("");
  });
});
