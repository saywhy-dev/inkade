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
import StarterKit from "@tiptap/starter-kit";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ARTICLE_MARKDOWN_EXTENSIONS } from "./extensions/article-markdown-extensions.ts";
import { computeMentionDateCandidates } from "../core/triggers/trigger-date-items.ts";
import { scoreSlashCommand } from "./markdown-utils.ts";
import { remarkInkadeHighlights } from "../core/markdown-pipeline.ts";
import { formatCommentsSourcedMarkdown } from "../core/marginalia-helpers.ts";
import {
  INKADE_RAGGED_TABLE_GUARD,
  INKADE_RAGGED_TABLE_MARKED_OPTIONS,
} from "../core/markdown/ragged-table-tokenizer.ts";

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
