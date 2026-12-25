import { describe, expect, it } from "bun:test";
import {
  asEntityCommentId,
  asSpaceId,
  asWorkspaceId,
  parseBlockRefId,
  tokenizeInlineMarkdown,
  sanitizeSerializedMarkdown,
  splitMarkdownIntoSlides,
  stripLeadingDuplicateTitle,
} from "@inkade/core";
import { TableKit } from "@tiptap/extension-table";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import { MarkdownManager } from "@tiptap/markdown";
import { Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ARTICLE_MARKDOWN_EXTENSIONS } from "./extensions/article-markdown-extensions.ts";
import { createArticleEditorExtensions } from "./extensions/create-extensions.ts";
import { computeMentionDateCandidates } from "../core/triggers/trigger-date-items.ts";
import { scoreSlashCommand } from "./markdown-utils.ts";
import {
  createInkadeMarkdownHtmlProcessor,
  remarkInkadeHighlights,
} from "../core/markdown-pipeline.ts";
import { sanitizeMarkdownRawHtml } from "../core/html-sanitize.ts";
import { formatCommentsSourcedMarkdown } from "../core/marginalia-helpers.ts";
import {
  INKADE_RAGGED_TABLE_GUARD,
  INKADE_RAGGED_TABLE_MARKED_OPTIONS,
} from "../core/markdown/ragged-table-tokenizer.ts";
import { MemoizedMarkdownProse } from "../reader/article-reader/MarkdownComponents.tsx";
import { InkadeI18nProvider } from "@inkade/i18n";
import { installEditorDomEnv } from "../test-utils/dom-env.ts";

function createRoundtripManager(): MarkdownManager {
  return new MarkdownManager({
    markedOptions: INKADE_RAGGED_TABLE_MARKED_OPTIONS,
    extensions: [
      StarterKit.configure({ codeBlock: false }),
      TaskList,
      TaskItem.configure({ nested: true }),
      TableKit,
      INKADE_RAGGED_TABLE_GUARD,
      ...ARTICLE_MARKDOWN_EXTENSIONS,
    ],
  });
}

function createProductionRoundtripManager(): MarkdownManager {
  return new MarkdownManager({
    markedOptions: INKADE_RAGGED_TABLE_MARKED_OPTIONS,
    extensions: createArticleEditorExtensions({
      emptyDocPlaceholder: "",
      focusedLinePlaceholder: "",
      getBindingById: () => undefined,
    }),
  });
}

describe("ArticleEditor Markdown roundtrip extensions", () => {
  it("every declared markdownTokenName has render + parse (or parent tokenizer) support", () => {
    for (const extension of ARTICLE_MARKDOWN_EXTENSIONS) {
      const config = extension.config as unknown as Record<string, unknown>;
      const tokenName = config.markdownTokenName;
      if (typeof tokenName !== "string") continue;
      expect(typeof config.renderMarkdown).toBe("function");
      const selfParsed =
        typeof config.parseMarkdown === "function" || Boolean(config.markdownTokenizer);
      const parentParsed = ARTICLE_MARKDOWN_EXTENSIONS.some((other) => {
        const otherConfig = other.config as unknown as Record<string, unknown>;
        return (
          typeof otherConfig.content === "string" &&
          otherConfig.content.includes(extension.name) &&
          typeof otherConfig.parseMarkdown === "function"
        );
      });
      expect(selfParsed || parentParsed, `${extension.name} must parse Markdown`).toBe(true);
    }
  });

  it("roundtrips the full shared extension set without legacy emoji/sourceEngine markers", () => {
    const manager = createRoundtripManager();
    const input = [
      "<!-- inkade:columns -->",
      "",
      "Left ==highlight== with [[Design Doc]] and ((blk_abc123)).",
      "",
      "<!-- inkade:col -->",
      "",
      "> [!IMPORTANT] Preserve **stable** nodeId.",
      "",
      "<!-- /inkade:columns -->",
      "",
      "<details>",
      "<summary>Notes</summary>",
      "",
      "Inline $BM25_{zh}$ and `code`. <mark data-inkade-mark=\"true\">marked</mark>.",
      "",
      "</details>",
      "",
      "```inkade-task",
      "id: tsk_example",
      "```",
      "",
      "<!-- notes: keep this speaker note -->",
    ].join("\n");
    const first = sanitizeSerializedMarkdown(manager.serialize(manager.parse(input)));
    const second = sanitizeSerializedMarkdown(manager.serialize(manager.parse(first)));
    expect(second).toBe(first);
    expect(first).not.toMatch(/📅|⏳|🔁|⏰/);
    expect(first).not.toContain("sourceEngine");
    expect(first).not.toContain("tasks_inbox");
    expect(first).toContain("<!-- inkade:columns -->");
    expect(first).toContain("[[Design Doc]]");
    expect(first).toContain("<!-- notes: keep this speaker note -->");
  });

  it("degrades a ragged table with a # cell to one intact verbatim block and saves it verbatim", () => {
    const manager = createRoundtripManager();
    const input = "| # | Alpha | Bravo |\n| --- | --- | --- | --- |\n| 1 | a | b |";

    const parsed = manager.parse(input);
    expect(parsed.content?.map((node) => node.type)).toEqual(["inkadeRaggedTable"]);
    expect(JSON.stringify(parsed)).not.toContain('"heading"');
    expect(parsed.content?.[0]?.content?.map((node) => node.text)).toEqual([input]);

    const saved = manager.serialize(parsed);
    expect(saved).toBe(input);
    expect(saved).not.toMatch(/(^|\n)# \| Alpha/);
  });

  it("degrades a ragged table with a plain header without per-character line splits", () => {
    const manager = createRoundtripManager();
    const input = "| Row | Alpha | Bravo |\n| --- | --- | --- | --- |\n| 1 | a | b |";

    const parsed = manager.parse(input);
    expect(parsed.content?.map((node) => node.type)).toEqual(["inkadeRaggedTable"]);
    expect(parsed.content?.[0]?.content?.map((node) => node.text)).toEqual([input]);

    const saved = manager.serialize(parsed);
    expect(saved).toBe(input);
    expect(saved).not.toMatch(/\|\s*R\s+o\s+w/);
  });

  it("degrades a 2-column header with a 1-column delimiter instead of mangling it", () => {
    const manager = createRoundtripManager();
    const input = "| Row | Alpha |\n| --- |\n| 1 | a |";

    const parsed = manager.parse(input);
    expect(parsed.content?.map((node) => node.type)).toEqual(["inkadeRaggedTable"]);
    expect(parsed.content?.[0]?.content?.map((node) => node.text)).toEqual([input]);
    expect(manager.serialize(parsed)).toBe(input);
  });

  it("keeps escaped pipes and HTML entities inside a ragged table verbatim on save", () => {
    const manager = createRoundtripManager();
    const input = [
      "| a\\|b | c &amp; d |",
      "| --- |",
      "| R&amp;D [x] | snake_case |",
    ].join("\n");

    const parsed = manager.parse(input);
    expect(parsed.content?.map((node) => node.type)).toEqual(["inkadeRaggedTable"]);
    // The escaped pipe and the entity stay literal: no inline Markdown pipeline may decode them.
    expect(parsed.content?.[0]?.content?.map((node) => node.text)).toEqual([input]);

    const saved = manager.serialize(parsed);
    expect(saved).toBe(input);
    expect(saved).toContain("a\\|b");
    expect(saved).toContain("&amp;");
  });

  it("keeps a ragged table byte-identical through the serializer sanitiser", () => {
    const manager = createRoundtripManager();
    const input = [
      "| Q&amp;A | c |",
      "| --- |",
      "| a\\|b | 2 |",
      "",
      "Prose Q&amp;A unescapes.",
    ].join("\n");

    const roundtripped = sanitizeSerializedMarkdown(manager.serialize(manager.parse(input)));
    expect(roundtripped).toContain("| Q&amp;A | c |");
    expect(roundtripped).toContain("| a\\|b | 2 |");
    expect(roundtripped).toContain("Prose Q&A unescapes.");
  });

  it("still renders a well-formed GFM table as a real ProseMirror table", () => {
    const manager = createRoundtripManager();
    const input = "| Row | Alpha | Bravo |\n| --- | --- | --- |\n| 1 | a | b |";

    const parsed = manager.parse(input);
    expect(parsed.content?.map((node) => node.type)).toEqual(["table"]);
    const table = parsed.content?.[0];
    expect(table?.content?.map((row) => row.type)).toEqual(["tableRow", "tableRow"]);
    expect(JSON.stringify(table)).toContain('"text":"Alpha"');

    const serialized = manager.serialize(parsed);
    expect(serialized).toMatch(/\|\s*Row\s*\|\s*Alpha\s*\|\s*Bravo\s*\|/);
    expect(serialized).toMatch(/\|\s*---\s*\|/);
  });

  it("roundtrips sourced highlight quotes with blockquote backlinks losslessly", () => {
    const now = "2026-12-10T00:00:00.000Z";
    const markdown = formatCommentsSourcedMarkdown({
      items: [
        {
          targetTitle: "Architecture Spec",
          comment: {
            id: asEntityCommentId("cmt_roundtrip_1"),
            workspaceId: asWorkspaceId("ws_default"),
            spaceId: asSpaceId("spc_research"),
            targetType: "document",
            targetId: "doc_arch",
            parentId: null,
            anchorKind: "text_quote",
            color: "amber",
            anchor: {
              quote: "Keep the rollout boring",
              headingSlug: "rollout",
              anchorStatus: "anchored",
            },
            bodyMarkdown: "Personal note stays separate",
            status: "open",
            trustTier: "owner_authored",
            authorType: "human",
            authorId: null,
            authorName: "Owner",
            bindingId: null,
            wakeEventId: null,
            sentToAgentAt: null,
            resolvedAt: null,
            resolvedByType: null,
            version: 1,
            createdAt: now,
            updatedAt: now,
            deletedAt: null,
          },
        },
      ],
    });
    expect(markdown).toContain("> Keep the rollout boring ([[Architecture Spec#rollout]])");
    expect(markdown).toContain("Personal note stays separate");

    const manager = createRoundtripManager();
    const first = sanitizeSerializedMarkdown(manager.serialize(manager.parse(markdown)));
    const second = sanitizeSerializedMarkdown(manager.serialize(manager.parse(first)));
    expect(second).toBe(first);
    expect(first).toContain("[[Architecture Spec#rollout]]");
    expect(first).toContain("Keep the rollout boring");
    expect(first).toContain("Personal note stays separate");
  });

  it("formats multiline sourced quotes line-by-line and escapes unsafe titles/untitled slug fallbacks", () => {
    const now = "2026-12-10T00:00:00.000Z";
    const base = {
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: asSpaceId("spc_research"),
      targetType: "document" as const,
      parentId: null,
      anchorKind: "text_quote" as const,
      color: "amber" as const,
      status: "open" as const,
      trustTier: "owner_authored" as const,
      authorType: "human" as const,
      authorId: null,
      authorName: "Owner",
      bindingId: null,
      wakeEventId: null,
      sentToAgentAt: null,
      resolvedAt: null,
      resolvedByType: null,
      version: 1,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    const markdown = formatCommentsSourcedMarkdown({
      items: [
        {
          targetTitle: "Spec #1 | A ]] B\nNext",
          comment: {
            ...base,
            id: asEntityCommentId("cmt_unsafe_title"),
            targetId: "doc_unsafe_1",
            anchor: { quote: "Line one\n\nLine three", headingSlug: "sec#1" },
            bodyMarkdown: "Note line",
          },
        },
        {
          targetTitle: "",
          comment: {
            ...base,
            id: asEntityCommentId("cmt_untitled"),
            targetId: "doc_draft_slug",
            anchor: { quote: "Untitled quote" },
            bodyMarkdown: "",
          },
        },
      ],
    });
    expect(markdown).toContain(
      "> Line one\n>\n> Line three ([[doc_unsafe_1#sec-1|Spec #1 | A ] ] B Next]])",
    );
    expect(markdown).toMatch(/\(\[\[doc_draft_slug\|[^\]]+\]\]\)/);
    const manager = createRoundtripManager();
    const first = sanitizeSerializedMarkdown(manager.serialize(manager.parse(markdown)));
    const second = sanitizeSerializedMarkdown(manager.serialize(manager.parse(first)));
    expect(second).toBe(first);
  });

  it("preserves GFM callouts, display math, inline math, and wikilinks without spurious backslash escaping", () => {
    const manager = createRoundtripManager();

    const input = [
      "# Inkade Dual Engine",
      "",
      "> [!IMPORTANT]",
      "> Preserve **stable** `nodeId` integrity.",
      "",
      "Hybrid RRF formula:",
      "",
      "$$",
      "RRF(d) = \\sum_{r \\in R} \\frac{1}{60 + r(d)}",
      "$$",
      "",
      "Inline metric is $BM25_{zh} + \\cos(\\theta)$ and links to [[Welcome to Inkade]].",
    ].join("\n");

    const json = manager.parse(input);
    const roundtripped = manager.serialize(json);

    expect(roundtripped).toContain("> [!IMPORTANT]");
    expect(roundtripped).not.toContain("\\[!IMPORTANT\\]");
    expect(roundtripped).toContain("RRF(d) = \\sum_{r \\in R} \\frac{1}{60 + r(d)}");
    expect(roundtripped).not.toContain("\\\\sum");
    expect(roundtripped).not.toContain("\\_{r");
    expect(roundtripped).toContain("$BM25_{zh} + \\cos(\\theta)$");
    expect(roundtripped).toContain("[[Welcome to Inkade]]");
    expect(roundtripped).not.toContain("\\[\\[Welcome to Inkade\\]\\]");
  });

  it("preserves ((blk_...)) block references through MarkdownManager + sanitize roundtrip", () => {
    const manager = createRoundtripManager();
    const input = "Reference ((blk_abc123)) twice: ((blk_abc123)).\n";
    const roundtripped = sanitizeSerializedMarkdown(manager.serialize(manager.parse(input)));

    expect(roundtripped).toContain("((blk_abc123))");
    expect(roundtripped).not.toContain("\\_abc123");
    for (const token of tokenizeInlineMarkdown(roundtripped)) {
      if (token.kind === "blockref") {
        expect(parseBlockRefId(token.refId)).toBe("blk_abc123");
      }
    }
  });

  it("roundtrips intraword underscores idempotently without emitting escaped \\_ in prose", () => {
    const manager = createRoundtripManager();
    const input = [
      "Identifiers: FOO_BAR_BAZ, a_b_c_d, snake_case_token.",
      "",
      "Inline code keeps `foo\\_bar` and math keeps $x_{i}$ verbatim.",
      "",
      "```ts",
      "const literal = 'foo\\_bar';",
      "```",
    ].join("\n");
    const first = sanitizeSerializedMarkdown(manager.serialize(manager.parse(input)));
    const second = sanitizeSerializedMarkdown(manager.serialize(manager.parse(first)));
    expect(first).toContain("FOO_BAR_BAZ");
    expect(first).toContain("a_b_c_d");
    expect(first).toContain("snake_case_token");
    expect(first).not.toContain("FOO\\_BAR\\_BAZ");
    expect(first).toContain("`foo\\_bar`");
    expect(first).toContain("$x_{i}$");
    expect(first).toContain("const literal = 'foo\\_bar';");
    expect(second).toBe(first);
  });

  it("preserves Toggle <details>, 2-Columns, Highlights, AdeThreadChip, Images, Code/Mermaid, and Tables losslessly", () => {
    const manager = createRoundtripManager();

    const input = [
      "<details>",
      "<summary>Architecture Notes</summary>",
      "",
      "Collapsed body with ==amber highlight== and <mark data-inkade-mark=\"true\" data-color=\"emerald\">emerald highlight</mark>.",
      "",
      "</details>",
      "",
      "<!-- inkade:columns -->",
      "",
      "Left column summary",
      "",
      "<!-- inkade:col -->",
      "",
      "Right column metrics",
      "",
      "<!-- /inkade:columns -->",
      "",
      "Track progress via [[ade:bind_42:bb|Refactor Editor]] and [[Design Doc]].",
      "",
      "![Architecture Diagram](https://example.com/arch.png)",
      "",
      "```mermaid",
      "flowchart LR",
      "  A[Input] --> B[Output]",
      "```",
      "",
      "| Engine | License |",
      "| --- | --- |",
      "| Tiptap v3 | MIT |",
    ].join("\n");

    const parsed1 = manager.parse(input);
    const out1 = manager.serialize(parsed1);

    // Ensure semantic node types actually parsed (not degraded to plain paragraphs)
    const serializedJson = JSON.stringify(parsed1);
    expect(serializedJson).toContain('"type":"inkadeToggle"');
    expect(serializedJson).toContain('"type":"inkadeColumns"');
    expect(serializedJson).toContain('"type":"adeThreadChip"');
    expect(serializedJson).toContain('"type":"inkadeWikilink"');
    expect(serializedJson).toContain('"type":"inkadeHighlight"');
    expect(serializedJson).toContain('"type":"image"');
    expect(serializedJson).toContain('"type":"codeBlock"');
    expect(serializedJson).toContain('"type":"table"');

    // Second pass stability (idempotent roundtrip)
    const parsed2 = manager.parse(out1);
    const out2 = manager.serialize(parsed2);

    expect(out1).toContain("<summary>Architecture Notes</summary>");
    expect(out1).toContain("==amber highlight==");
    expect(out1).toContain('<mark data-inkade-mark="true" data-color="emerald">emerald highlight</mark>');
    expect(out1).toContain("<!-- inkade:columns -->");
    expect(out1).toContain("<!-- inkade:col -->");
    expect(out1).toContain("[[ade:bind_42:bb|Refactor Editor]]");
    expect(out1).toContain("[[Design Doc]]");
    expect(out1).toContain("![Architecture Diagram](https://example.com/arch.png)");
    expect(out1).toContain("```mermaid");
    expect(out1).toMatch(/\|\s*Engine\s*\|\s*License\s*\|/);
    expect(out2).toBe(out1);
  });

  it("strips matching leading duplicate H1 title while preserving non-matching headings", () => {
    expect(stripLeadingDuplicateTitle("# Hello World\n\nBody text", "Hello World")).toBe("Body text");
    expect(stripLeadingDuplicateTitle("\n\n# hello world \n\nBody text", "Hello World")).toBe(
      "Body text",
    );
    expect(stripLeadingDuplicateTitle("# Different Heading\n\nBody text", "Hello World")).toBe(
      "# Different Heading\n\nBody text",
    );
  });

  it("parses :::columns fenced syntax alias into canonical two-column Markdown", () => {
    const manager = createRoundtripManager();
    const fenced = [
      ":::columns",
      ":::column",
      "Left pane content.",
      ":::",
      ":::column",
      "Right pane content.",
      ":::",
      ":::",
      "",
    ].join("\n");
    const serialized = manager.serialize(manager.parse(fenced));
    expect(serialized).toContain("<!-- inkade:columns -->");
    expect(serialized).toContain("Left pane content.");
    expect(serialized).toContain("<!-- inkade:col -->");
    expect(serialized).toContain("Right pane content.");
    expect(serialized).toContain("<!-- /inkade:columns -->");
  });

  it("preserves custom callout titles, multi-paragraph containers, and nested <details> toggles", () => {
    const manager = createRoundtripManager();
    const input = [
      "> [!TIP] Performance Tuning",
      "> First callout paragraph.",
      ">",
      "> Second callout paragraph.",
      "",
      "<details open>",
      "<summary>Outer Section</summary>",
      "",
      "Outer paragraph.",
      "",
      "<details>",
      "<summary>Inner Nested Details</summary>",
      "",
      "Inner body content.",
      "",
      "</details>",
      "",
      "</details>",
    ].join("\n");

    const parsed1 = manager.parse(input);
    const out1 = manager.serialize(parsed1);
    expect(out1).toContain("> [!TIP] Performance Tuning");
    expect(out1).toContain("First callout paragraph.");
    expect(out1).toContain("Second callout paragraph.");
    expect(out1).toContain("<summary>Outer Section</summary>");
    expect(out1).toContain("<summary>Inner Nested Details</summary>");
    expect(out1).toContain("Inner body content.");

    const out2 = manager.serialize(manager.parse(out1));
    expect(out2).toBe(out1);
  });

  it("preserves custom image widthPreset/align, escaped alt brackets, currency non-math, highlight bounds, and wikilink aliases", () => {
    const manager = createRoundtripManager();
    const input = [
      "<!-- inkade:image width=md align=left -->",
      "![Diagram [v2]](https://example.com/arch-v2.png)",
      "",
      "The license costs $5 to $10 per seat while inline math is $x^2 + y^2$.",
      "",
      "Keep == spaced == untouched, highlight ==focused phrase== cleanly, and link [[Target Doc|Display Alias]].",
    ].join("\n");

    const parsed = manager.parse(input);
    const jsonStr = JSON.stringify(parsed);
    const out = manager.serialize(parsed);

    expect(jsonStr).toContain('"widthPreset":"md"');
    expect(jsonStr).toContain('"align":"left"');
    expect(jsonStr).toContain('"alt":"Diagram [v2]"');
    expect(out).toContain("<!-- inkade:image width=md align=left -->");
    expect(out).toContain("![Diagram \\[v2\\]](https://example.com/arch-v2.png)");
    expect(out).toContain("$5 to $10");
    expect(out).toContain("$x^2 + y^2$");
    expect(out).not.toContain('"latex":"5 to "');
    expect(jsonStr).not.toContain('"marks":[{"type":"inkadeHighlight"}],"text":" spaced "');
    expect(out).toContain("== spaced ==");
    expect(out).toContain("==focused phrase==");
    expect(out).toContain("[[Target Doc|Display Alias]]");
    expect(manager.serialize(manager.parse(out))).toBe(out);
  });

  it("renders ==highlight== syntax cleanly via remarkInkadeHighlights while keeping spaced delimiters untouched", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        Markdown,
        { remarkPlugins: [remarkGfm, remarkInkadeHighlights] },
        "这是 ==源码高亮语法== 示例，保留 == spaced == 原样。",
      ),
    );
    expect(html).toContain('<mark data-inkade-mark="true" data-color="amber">源码高亮语法</mark>');
    expect(html).toContain("== spaced ==");
  });

  it("unescapes &amp; in serialized headings/prose/links without corrupting code blocks or inline code", () => {
    const manager = createRoundtripManager();
    const rawInput = [
      "# R&D Architecture",
      "",
      "Support Q&A in prose and [docs](https://example.com/?a=1&b=2).",
      "",
      "Inline code keeps `x &amp; y` verbatim.",
      "",
      "```ts",
      "const raw = \"a &amp; b\";",
      "```",
    ].join("\n");

    const serialized = sanitizeSerializedMarkdown(manager.serialize(manager.parse(rawInput)));
    expect(serialized).toContain("# R&D Architecture");
    expect(serialized).toContain("Support Q&A in prose");
    expect(serialized).toContain("`x &amp; y`");
    expect(serialized).toContain('const raw = "a &amp; b";');
    expect(serialized).not.toContain("# R&amp;D");
    expect(serialized).not.toContain("Support Q&amp;A");
  });

  it("ranks slash commands so /col resolves Multi-Column ahead of Toggle collapse keyword", () => {
    const toggleCandidate = {
      id: "toggle",
      label: "Toggle 折叠块",
      description: "可展开/收起的折叠内容块",
      keywords: "toggle collapse details fold accordion",
    };
    const columnsCandidate = {
      id: "columns",
      label: "Multi-Column 双栏布局",
      description: "并排两栏内容排版",
      keywords: "columns layout grid split 2col",
    };
    expect(scoreSlashCommand(columnsCandidate, "col")).toBeGreaterThan(
      scoreSlashCommand(toggleCandidate, "col"),
    );
  });

  it("generates dynamic today, tomorrow, and next-Monday date candidates", () => {
    const friday = new Date(2026, 10, 27); // 2026-11-27 (Friday)
    const dates = computeMentionDateCandidates(friday);
    expect(dates.map((d) => [d.id, d.isoDate])).toEqual([
      ["date-today", "2026-11-27"],
      ["date-tomorrow", "2026-11-28"],
      ["date-next-monday", "2026-11-30"],
    ]);
  });

  it("preserves single-line and multi-line <!-- notes: ... --> speaker notes across TipTap parse/serialize roundtrips", () => {
    const manager = createRoundtripManager();
    const deck = [
      "# Executive Report",
      "",
      "Cover lead paragraph.",
      "",
      "<!-- notes: Open with key metrics and benchmark latency. -->",
      "",
      "---",
      "",
      "## Architecture Deep Dive",
      "",
      "Detail body.",
      "",
      "<!-- notes:",
      "Walk through dual-origin sandbox isolation.",
      "Emphasize zero cookie forwarding.",
      "-->",
      "",
      "```markdown",
      "<!-- notes: inside code fence should stay prose/code -->",
      "```",
    ].join("\n");

    const parsed = manager.parse(deck);
    const roundtripped = manager.serialize(parsed);

    expect(roundtripped).toContain("<!-- notes: Open with key metrics and benchmark latency. -->");
    expect(roundtripped).toContain("Walk through dual-origin sandbox isolation.");
    expect(roundtripped).toContain("Emphasize zero cookie forwarding.");
    expect(roundtripped).toContain("<!-- notes: inside code fence should stay prose/code -->");

    const slides = splitMarkdownIntoSlides(roundtripped, "Executive Report");
    expect(slides.slides).toHaveLength(2);
    expect(slides.slides[0]?.speakerNotes).toBe("Open with key metrics and benchmark latency.");
    expect(slides.slides[1]?.speakerNotes).toContain("Walk through dual-origin sandbox isolation.");
    expect(slides.slides[1]?.speakerNotes).not.toContain("inside code fence");
  });

  it("preserves longer backtick fences when serializing nested ``` code block examples", () => {
    const manager = createRoundtripManager();
    const docMd = [
      "Nested fence example:",
      "",
      "````markdown",
      "```inkade-pending",
      "id: nested_pending",
      "```",
      "",
      "```inkade-artifact",
      "id: nested_art",
      "title: Nested Demo",
      "```",
      "````",
    ].join("\n");

    const parsed = manager.parse(docMd);
    const serialized = manager.serialize(parsed);
    expect(serialized).toContain("````markdown");
    expect(serialized.trimEnd().endsWith("````")).toBe(true);

    const reparsed = manager.parse(`${serialized}\n`);
    const codeBlocks = (reparsed.content ?? []).filter((n) => n.type === "codeBlock");
    expect(codeBlocks).toHaveLength(1);
    expect(codeBlocks[0]?.attrs?.language).toBe("markdown");
  });

  it("never truncates <details> toggles when </details> appears inside fenced, blockquote-fenced, 4-marker, or inline code", () => {
    const manager = createRoundtripManager();
    const md = [
      "<details>",
      "<summary>Toggle With Code Samples</summary>",
      "",
      "Inline examples `</details>` and `` `<details>` `` stay inside.",
      "",
      "```html",
      "<details>",
      "</details>",
      "```",
      "",
      "~~~html",
      "</details>",
      "~~~",
      "",
      "````markdown",
      "```html",
      "</details>",
      "```",
      "````",
      "",
      "> ```html",
      "> </details>",
      "> ```",
      "",
      "Final paragraph after all code blocks.",
      "",
      "</details>",
      "",
      "Outside paragraph.",
    ].join("\n");

    const parsed = manager.parse(md);
    const rootNodes = parsed.content ?? [];
    expect(rootNodes.map((n) => n.type)).toEqual(["inkadeToggle", "paragraph"]);
    const toggleJson = JSON.stringify(rootNodes[0]);
    expect(toggleJson).toContain("Final paragraph after all code blocks.");

    const roundtripped = sanitizeSerializedMarkdown(manager.serialize(parsed));
    expect(roundtripped).toContain("Final paragraph after all code blocks.");
    expect(roundtripped).toContain("Outside paragraph.");
    expect(roundtripped).toContain("`</details>`");
  });

  it("preserves &amp; inside blockquote-prefixed fences, blockquote math blocks, and indented code blocks while unescaping prose", () => {
    const input = [
      "# R&amp;D Overview",
      "",
      "> Prose Q&amp;A inside blockquote.",
      ">",
      "> ```html",
      '> <div data-val="a &amp; b"></div>',
      "> ```",
      ">",
      "> $$",
      "> f(x) = a &amp; b",
      "> $$",
      "",
      "Paragraph before indented code.",
      "",
      '    const indented = "x &amp; y";',
      '    const second = "m &amp; n";',
      "",
      "\tconst tabbed = \"t &amp; u\";",
      "",
      "- List item A&amp;B",
      "  - Nested item C&amp;D",
      "    - Deep nested item E&amp;F",
      "",
      "Inline multi-backtick ``x ` &amp; y`` stays literal while Q&amp;A unescapes.",
    ].join("\n");

    const out = sanitizeSerializedMarkdown(input);
    expect(out).toContain("# R&D Overview");
    expect(out).toContain("> Prose Q&A inside blockquote.");
    expect(out).toContain('> <div data-val="a &amp; b"></div>');
    expect(out).toContain("> f(x) = a &amp; b");
    expect(out).toContain('    const indented = "x &amp; y";');
    expect(out).toContain('    const second = "m &amp; n";');
    expect(out).toContain('\tconst tabbed = "t &amp; u";');
    expect(out).toContain("- List item A&B");
    expect(out).toContain("  - Nested item C&D");
    expect(out).toContain("    - Deep nested item E&F");
    expect(out).toContain("``x ` &amp; y``");
    expect(out).toContain("while Q&A unescapes.");
  });
});

describe("R11 GFM table fidelity & idempotence on production createArticleEditorExtensions()", () => {
  const runRoundtrip = (manager: MarkdownManager, input: string) => {
    const p1 = manager.parse(input);
    const e1 = sanitizeSerializedMarkdown(manager.serialize(p1));
    const p2 = manager.parse(e1);
    const e2 = sanitizeSerializedMarkdown(manager.serialize(p2));
    return { p1, e1, p2, e2 };
  };

  it("satisfies 2-save fixed point and semantics for <, &, pipes, and <br> in well-formed tables", () => {
    const env = installEditorDomEnv({ locale: "en-US" });
    try {
      const manager = createProductionRoundtripManager();
      const matrix = [
        {
          name: "lt-compare",
          input: "| Expr | Out |\n| --- | --- |\n| a < b | c > d |",
          assert: (e1: string, p1Json: string) => {
            expect(p1Json).toContain('"text":"a < b"');
            expect(p1Json).toContain('"text":"c > d"');
            expect(e1).toContain("a < b");
            expect(e1).toContain("c > d");
            expect(e1).not.toContain("&amp;lt;");
          },
        },
        {
          name: "lt-generic",
          input: "| Type | Desc |\n| --- | --- |\n| <T> | generic |",
          assert: (e1: string, p1Json: string) => {
            expect(p1Json).toContain('"text":"<T>"');
            expect(e1).toContain("&lt;T&gt;");
            expect(e1).not.toContain("&amp;lt;");
          },
        },
        {
          name: "lt-script",
          input: "| XSS | Desc |\n| --- | --- |\n| <script>alert(1)</script> | danger |",
          assert: (e1: string, p1Json: string) => {
            expect(p1Json).toContain('"text":"<script>alert(1)</script>"');
            expect(e1).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
            expect(e1).not.toContain("<script>");
            expect(e1).not.toContain("&amp;lt;");
          },
        },
        {
          name: "lt-img-onerror",
          input: "| XSS | Desc |\n| --- | --- |\n| <img src=x onerror=alert(1)> | danger |",
          assert: (e1: string, p1Json: string) => {
            expect(p1Json).toContain('"text":"<img src=x onerror=alert(1)>"');
            expect(e1).toContain("&lt;img src=x onerror=alert(1)&gt;");
            expect(e1).not.toContain("<img");
          },
        },
        {
          name: "lt-tight-brackets",
          input: "| Cond | Val |\n| --- | --- |\n| a<b and c>d | ok |",
          assert: (e1: string, p1Json: string) => {
            expect(p1Json).toContain('"text":"a<b and c>d"');
            expect(e1).toContain("a&lt;b and c&gt;d");
          },
        },
        {
          name: "lt-complex",
          input: "| Cond | Val |\n| --- | --- |\n| a <= b && c >= d | ok |",
          assert: (e1: string, p1Json: string) => {
            expect(p1Json).toContain('"text":"a <= b && c >= d"');
            expect(e1).toContain("a <= b && c >= d");
          },
        },
        {
          name: "amp-normalize-and-code-preserve",
          input: "| Name | Entity | Code |\n| --- | --- | --- |\n| R&D / Q&A | a &amp; b | `x &amp; y` |",
          assert: (e1: string, p1Json: string) => {
            expect(p1Json).toContain('"text":"R&D / Q&A"');
            expect(p1Json).toContain('"text":"a & b"');
            expect(p1Json).toContain('"text":"x &amp; y"');
            expect(e1).toContain("R&D / Q&A");
            expect(e1).toContain("a & b");
            expect(e1).toContain("`x &amp; y`");
          },
        },
        {
          name: "pipe-parity-and-code",
          input: [
            "| Escaped | Even | Code | Trailing |",
            "| --- | --- | --- | --- |",
            "| a\\|b | c\\\\ | `a || b` | foo\\ |",
          ].join("\n"),
          assert: (e1: string, p1Json: string) => {
            expect(p1Json).toContain('"text":"a|b"');
            expect(p1Json).toContain('"text":"c\\\\"');
            expect(p1Json).toContain('"text":"a || b"');
            expect(p1Json).toContain('"text":"foo\\\\"');
            expect(e1).toContain("a\\|b");
            expect(e1).toContain("`a \\|\\| b`");
          },
        },
        {
          name: "br-variants-and-align",
          input: "| Left | Center |\n| :--- | :---: |\n| 1<br>2<br/>3<BR>4<br />5 | ok |",
          assert: (e1: string, p1Json: string) => {
            expect(p1Json).toContain('"type":"hardBreak"');
            expect(p1Json).toContain('"align":"left"');
            expect(p1Json).toContain('"align":"center"');
            expect(e1).toContain("1<br>2<br>3<br>4<br>5");
            expect(e1).not.toMatch(/<BR>|<br\s*\/>/);
          },
        },
        {
          name: "no-outer-pipe-and-single-dash",
          input: "a | b\n- | -\n1 | 2",
          assert: (e1: string, p1Json: string) => {
            expect(p1Json).toContain('"type":"table"');
            expect(e1).toContain("a");
            expect(e1).toContain("2");
          },
        },
        {
          name: "even-backslash-delimiter",
          input: "| A | B |\n| --- | --- |\n| a\\\\|b |",
          assert: (e1: string, p1Json: string) => {
            expect(p1Json).toContain('"type":"table"');
            expect(p1Json).toContain('"text":"a\\\\"');
            expect(p1Json).toContain('"text":"b"');
            expect(e1).toContain("a\\\\");
          },
        },
      ];

      for (const tc of matrix) {
        const { p1, e1, p2, e2 } = runRoundtrip(manager, tc.input);
        expect(p1.content?.map((n) => n.type), tc.name).toEqual(["table"]);
        expect(p2.content?.map((n) => n.type), tc.name).toEqual(["table"]);
        tc.assert(e1, JSON.stringify(p1));
        expect(e2, `${tc.name} must satisfy E(E(S)) === E(S)`).toBe(e1);
        expect(JSON.stringify(p2), `${tc.name} AST must match after re-parse`).toBe(JSON.stringify(p1));
      }
    } finally {
      env.cleanup();
    }
  });

  it("preserves every malformed or ragged table byte-for-byte with E(S) === S and E(E(S)) === S", () => {
    const env = installEditorDomEnv({ locale: "en-US" });
    try {
      const manager = createProductionRoundtripManager();
      const raggedCases = [
        "| # | Alpha | Bravo |\n| --- | --- | --- | --- |\n| 1 | a | b |",
        "| Row | Alpha |\n| --- |\n| 1 | a |",
        "| A |\n| --- | --- |\n| 1 | 2 |",
        "| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 |",
        "| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 | 5 |",
        "| A | B | C |\n| --- | --- | --- |\n| 1 | 2 |\n| 4 | 5 | 6 |",
        "| A | B |\n| --- | --- |\n| 1 | 2 |\n| x\\|y |",
        "| A | B |\n| --- | --- |\n| 1 | 2 |\n| a\\\\\\|b |",
        "| Q&amp;A | # heading |\n| --- |\n| <script>alert(1)</script> | 1<BR>2 |",
      ];

      for (const input of raggedCases) {
        const { p1, e1, e2 } = runRoundtrip(manager, input);
        expect(p1.content?.map((n) => n.type), input).toEqual(["inkadeRaggedTable"]);
        expect(JSON.stringify(p1), input).not.toContain('"heading"');
        expect(e1, `lossless E(S) === S for ${input}`).toBe(input);
        expect(e2, `idempotent E(E(S)) === S for ${input}`).toBe(input);
      }
    } finally {
      env.cleanup();
    }
  });

  it("keeps ragged table edits verbatim without double-escaping when still ragged and upgrades when fixed", () => {
    const env = installEditorDomEnv({ locale: "en-US" });
    try {
      const element = document.createElement("div");
      document.body.appendChild(element);
      const initial = "| a\\|b | c &amp; d |\n| --- |\n| 1 | 2 |";
      const editor = new Editor({
        element,
        extensions: createArticleEditorExtensions({
          emptyDocPlaceholder: "",
          focusedLinePlaceholder: "",
          getBindingById: () => undefined,
        }),
        content: initial,
        contentType: "markdown",
      });
      try {
        const editedRagged = "| a\\|b | c &amp; d |\n| --- |\n| Q&amp;A [x] | snake_case |";
        editor.view.dispatch(
          editor.state.tr.replaceWith(
            1,
            editor.state.doc.child(0).content.size + 1,
            editor.state.schema.text(editedRagged),
          ),
        );
        const saved1 = sanitizeSerializedMarkdown(editor.getMarkdown());
        expect(saved1.trimEnd()).toBe(editedRagged);
        editor.commands.setContent(saved1, { contentType: "markdown", emitUpdate: false });
        const saved2 = sanitizeSerializedMarkdown(editor.getMarkdown());
        expect(saved2).toBe(saved1);

        // Fixing the column mismatch allows re-parse to upgrade into a real table node.
        const fixedTable = "| a | b |\n| --- | --- |\n| 1 | 2 |";
        editor.view.dispatch(
          editor.state.tr.replaceWith(
            1,
            editor.state.doc.child(0).content.size + 1,
            editor.state.schema.text(fixedTable),
          ),
        );
        const savedFixed = sanitizeSerializedMarkdown(editor.getMarkdown());
        editor.commands.setContent(savedFixed, { contentType: "markdown", emitUpdate: false });
        expect(editor.getJSON().content?.[0]?.type).toBe("table");
      } finally {
        editor.destroy();
      }
    } finally {
      env.cleanup();
    }
  });

  it("renders table <br> cleanly and protects ragged tables with zero XSS in ArticleReader and HTML export", () => {
    const markdown = [
      "| Expr | Lines | Bad |",
      "| --- | --- | --- |",
      "| a < b & c | line1<BR>line2<br/>line3 | <script>alert(1)</script> |",
      "",
      "| # | Alpha |",
      "| --- | --- | --- |",
      "| 1 | <script>evil()</script> |",
      "",
      "| A | B |",
      "| --- | --- |",
      "| 1 | 2 |",
      "| 3 | 4 | 5 |",
    ].join("\n");

    const readerHtml = renderToStaticMarkup(
      React.createElement(InkadeI18nProvider, {
        locale: "en-US",
        children: React.createElement(MemoizedMarkdownProse, {
          renderedMarkdown: markdown,
          theme: "light",
          docsByKey: new Map(),
          spaceById: new Map(),
        }),
      }),
    );
    expect(readerHtml).toContain("<table");
    expect(readerHtml).toMatch(/line1<br\/>\s*line2<br\/>\s*line3/);
    expect(readerHtml).not.toContain("<script>");
    expect(readerHtml).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(readerHtml).toContain('data-type="inkadeRaggedTable"');
    expect(readerHtml).not.toContain("<h1");
    expect(readerHtml).toContain("| 3 | 4 | 5 |");

    const exportedHtml = String(createInkadeMarkdownHtmlProcessor().processSync(markdown));
    expect(exportedHtml).toMatch(/line1<br>\s*line2<br>\s*line3/);
    expect(exportedHtml).not.toContain("<script>");
    expect(exportedHtml).toContain('data-type="inkadeRaggedTable"');
    expect(exportedHtml).not.toContain("<h1");
    expect(exportedHtml).toContain("| 3 | 4 | 5 |");
  });

  it("renders 4-space indented pipe tables as code blocks rather than inkadeRaggedTable across Editor, ArticleReader, and HTML export", () => {
    const indentedMd = "    | A | B |\n    | --- |\n    | 1 | 2 |";
    const afterBlankMd = `Intro paragraph.\n\n${indentedMd}`;
    const env = installEditorDomEnv({ locale: "en-US" });
    try {
      const element = document.createElement("div");
      document.body.appendChild(element);
      const editor = new Editor({
        element,
        content: afterBlankMd,
        contentType: "markdown",
        extensions: createArticleEditorExtensions({
          emptyDocPlaceholder: "",
          focusedLinePlaceholder: "",
          getBindingById: () => undefined,
        }),
      });
      try {
        const json = editor.getJSON();
        const codeNode = json.content?.find((node) => node.type === "codeBlock");
        expect(codeNode).toBeDefined();
        expect(json.content?.some((node) => node.type === "inkadeRaggedTable")).toBe(false);
      } finally {
        editor.destroy();
      }
    } finally {
      env.cleanup();
    }

    for (const md of [indentedMd, afterBlankMd]) {
      const readerHtml = renderToStaticMarkup(
        React.createElement(InkadeI18nProvider, {
          locale: "en-US",
          children: React.createElement(MemoizedMarkdownProse, {
            renderedMarkdown: md,
            theme: "light",
            docsByKey: new Map(),
            spaceById: new Map(),
          }),
        }),
      );
      expect(readerHtml).toContain("<pre");
      expect(readerHtml).toContain("<code");
      expect(readerHtml).not.toContain('data-type="inkadeRaggedTable"');

      const exportedHtml = String(createInkadeMarkdownHtmlProcessor().processSync(md));
      expect(exportedHtml).toContain("<pre");
      expect(exportedHtml).toContain("<code");
      expect(exportedHtml).not.toContain('data-type="inkadeRaggedTable"');
    }
  });

  it("sanitizes raw HTML and javascript image URLs in template/init Markdown while preserving GFM table escaping (F-P2-04)", () => {
    const env = installEditorDomEnv({ locale: "en-US" });
    try {
      const dangerousTemplate = [
        "# Template",
        "",
        '<img src=x onerror="window.__xss=9">',
        "",
        "![bad](javascript:window.__xss=4)",
        "",
        "| XSS | Desc |",
        "| --- | --- |",
        "| <img src=x onerror=alert(1)> | literal |",
        "",
        "<!-- inkade:image width=md align=left -->",
        "![ok](https://example.com/pic.png)",
      ].join("\n");

      const sanitized = sanitizeMarkdownRawHtml(dangerousTemplate);
      expect(sanitized).toContain("| <img src=x onerror=alert(1)> | literal |");
      expect(sanitized).toContain("<!-- inkade:image width=md align=left -->");
      expect(sanitized).not.toContain('onerror="window.__xss=9"');

      const element = document.createElement("div");
      document.body.appendChild(element);
      const editor = new Editor({
        element,
        content: sanitized,
        contentType: "markdown",
        extensions: createArticleEditorExtensions({
          emptyDocPlaceholder: "",
          focusedLinePlaceholder: "",
          getBindingById: () => undefined,
        }),
      });
      try {
        const html = editor.getHTML();
        expect(html).not.toContain("window.__xss");
        expect(html).not.toContain("javascript:");
        expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
        expect(html).toContain("https://example.com/pic.png");
      } finally {
        editor.destroy();
      }
    } finally {
      env.cleanup();
    }
  });

  it("sanitizes multiline raw HTML tags across newlines while preserving code, tables, and comments", () => {
    const input = [
      "<!-- notes: keep this speaker note -->",
      "",
      "<img",
      'src="https://example.com/a.png"',
      'onerror="alert(1)">',
      "",
      "<img",
      'src="javascript:alert(2)"',
      'onerror="alert(3)">',
      "",
      "<details",
      "open",
      'ontoggle="alert(4)">',
      "<summary>Safe</summary>",
      "</details>",
      "",
      "<a",
      'href="javascript:alert(5)">x</a>',
      "",
      "<script",
      ">",
      "alert(6)",
      "</script>",
      "",
      "Inline `<img onerror=keep>` stays verbatim.",
      "",
      "`",
      "<img",
      'src="x"',
      'onerror="alert(12)">',
      "`",
      "",
      "```html",
      "<img",
      'src="x"',
      'onerror="alert(7)">',
      "```",
      "",
      "| XSS | Desc |",
      "| --- | --- |",
      "| <script>alert(8)</script> | literal |",
      "| <img src=x onerror=alert(9)> | literal |",
    ].join("\n");

    const sanitized = sanitizeMarkdownRawHtml(input);
    expect(sanitized).toContain("<!-- notes: keep this speaker note -->");
    expect(sanitized).toContain('<img src="https://example.com/a.png">');
    expect(sanitized).not.toContain('onerror="alert(1)"');
    expect(sanitized).not.toContain("javascript:alert(2)");
    expect(sanitized).not.toContain('onerror="alert(3)"');
    expect(sanitized).toContain("<details open>");
    expect(sanitized).not.toContain('ontoggle="alert(4)"');
    expect(sanitized).toContain("<a>x</a>");
    expect(sanitized).not.toContain("javascript:alert(5)");
    expect(sanitized).not.toContain("alert(6)");
    expect(sanitized).toContain("Inline `<img onerror=keep>` stays verbatim.");
    // Fail-closed: cross-line unmatched backticks must not mask multiline raw HTML XSS.
    expect(sanitized).not.toContain('onerror="alert(12)"');
    expect(sanitized).toContain('onerror="alert(7)"');
    expect(sanitized).toContain("| <script>alert(8)</script> | literal |");
    expect(sanitized).toContain("| <img src=x onerror=alert(9)> | literal |");

    const singleLine = [
      "Inline `<img onerror=keep>` stays literal.",
      "<script\n>alert(10)</script>",
      "```html",
      '<details\nopen\nontoggle="alert(11)">',
      "```",
    ].join("\n");
    const sanitizedSingle = sanitizeMarkdownRawHtml(singleLine);
    expect(sanitizedSingle).toContain("`<img onerror=keep>`");
    expect(sanitizedSingle).not.toContain("alert(10)");
    expect(sanitizedSingle).toContain('ontoggle="alert(11)"');

    // Backticks inside quoted HTML attributes must not mask event handlers or dangerous tags.
    const backtickAttrBypass = [
      "<img",
      '  src="https://example.com/a.png"',
      '  data-a="`" onerror="alert(13)" data-b="`"',
      ">",
      '<script data-a="`" src="https://evil.example/x.js" data-b="`"></script>',
      '<a href="javascript:alert(14)" data-a="`" data-b="`">x</a>',
    ].join("\n");
    const sanitizedBypass = sanitizeMarkdownRawHtml(backtickAttrBypass);
    expect(sanitizedBypass).toContain('src="https://example.com/a.png"');
    expect(sanitizedBypass).not.toContain("onerror");
    expect(sanitizedBypass).not.toContain("<script");
    expect(sanitizedBypass).not.toContain("evil.example");
    expect(sanitizedBypass).not.toContain("javascript:");

    // Escaped backticks and abrupt/bang HTML comments (`<!-->`, `<!--->`, `--!>`) must not mask raw HTML.
    const escapedAndAbrupt = [
      "\\`<img src=\"https://example.com/b.png\" onerror=\"alert(15)\">\\`",
      "<!--><img src=\"https://example.com/c.png\" onerror=\"alert(16)\"><!-- ok -->",
      "<!---><script>alert(17)</script><!-- ok2 -->",
      "<!-- x --!><img src=\"https://example.com/d.png\" onerror=\"alert(18)\"><!-- ok3 -->",
    ].join("\n");
    const sanitizedEscaped = sanitizeMarkdownRawHtml(escapedAndAbrupt);
    expect(sanitizedEscaped).toContain('src="https://example.com/b.png"');
    expect(sanitizedEscaped).toContain('src="https://example.com/c.png"');
    expect(sanitizedEscaped).toContain('src="https://example.com/d.png"');
    expect(sanitizedEscaped).not.toContain("alert(15)");
    expect(sanitizedEscaped).not.toContain("alert(16)");
    expect(sanitizedEscaped).not.toContain("alert(17)");
    expect(sanitizedEscaped).not.toContain("alert(18)");
    expect(sanitizedEscaped).not.toContain("<script");
  });
});
