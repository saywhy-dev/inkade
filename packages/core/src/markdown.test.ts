import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { resolveDocumentDisplayTitle } from "./document-text.ts";
import { InkadeError } from "./errors.ts";
import { isValidDailyDate } from "./ids.ts";
import { slugifyTitle } from "./markdown/ast.ts";
import { classifyInkadeFenceLang, INKADE_FENCE_LANGS } from "./markdown/fence.ts";
import {
  extractInlineTags,
  extractWikilinks,
  formatDocumentWikilinkTarget,
  rewriteWikilinksTitle,
} from "./markdown/links.ts";
import { buildOutlineBatchOpsFromMarkdown } from "./markdown/outline-parse.ts";
import {
  extractExcerpt,
  markdownToPlainText,
  parseDocumentOnce,
  parseDocumentOnceCached,
} from "./markdown/parse-once.ts";
import {
  buildScaffoldMarkdown,
  extractPendingBlocks,
  parseInkadePendingPayload,
  replacePendingBlock,
} from "./markdown/pending.ts";
import { extractToc, patchMarkdownSection } from "./markdown/sections.ts";
import { splitMarkdownIntoSlides, stripMarkdownSpeakerNotes } from "./markdown/slides.ts";
import {
  INKADE_TASK_FENCE_LANG,
  TASK_EMBED_DISPLAY_MODES,
  extractTaskEmbedBlocks,
  formatInkadeTaskFence,
  parseInkadeTaskPayload,
  replaceInkadeTaskFencesWithFallback,
  serializeInkadeTaskPayload,
} from "./markdown/task-fence.ts";
import { createDocumentInputSchema, savedViewFilterSchema } from "./types/index.ts";
import {
  getSavedViewTarget,
  isDocumentSavedView,
  isOpenObjectSavedView,
  isTaskSavedView,
} from "./view-query.ts";

const SAMPLE_DOC = `# Inkade Research Report

Introductory paragraph with [[Core Architecture|core doc]] and #research/agents.

\`\`\`markdown
# Fake Heading Inside Code Block
This [[IgnoredLink]] and #ignored-tag should never be parsed.
\`\`\`

## Findings

Initial finding body with \`[[InlineCodeIgnored]]\`.

### Benchmarks

| Engine | License |
| --- | --- |
| Hono | MIT |

## Conclusion

Final notes referencing [[BB Plugin#Thread Sync]].
`;

describe("markdown AST utilities", () => {
  test("extractToc ignores fenced code headings and tracks hierarchical paths", () => {
    const toc = extractToc(SAMPLE_DOC);
    expect(toc.map((t) => ({ depth: t.depth, text: t.text, path: t.path }))).toEqual([
      { depth: 1, text: "Inkade Research Report", path: ["Inkade Research Report"] },
      { depth: 2, text: "Findings", path: ["Inkade Research Report", "Findings"] },
      {
        depth: 3,
        text: "Benchmarks",
        path: ["Inkade Research Report", "Findings", "Benchmarks"],
      },
      { depth: 2, text: "Conclusion", path: ["Inkade Research Report", "Conclusion"] },
    ]);
  });

  test("patchMarkdownSection surgically updates target section while keeping other sections untouched", () => {
    const replaced = patchMarkdownSection(
      SAMPLE_DOC,
      "Findings > Benchmarks",
      "replace",
      "Updated benchmark result: **1.2ms** latency.",
    );

    expect(replaced).toContain("### Benchmarks\n\nUpdated benchmark result: **1.2ms** latency.");
    expect(replaced).toContain("# Fake Heading Inside Code Block");
    expect(replaced).toContain("## Conclusion\n\nFinal notes referencing [[BB Plugin#Thread Sync]].");
    expect(replaced).not.toContain("| Hono | MIT |");

    const appended = patchMarkdownSection(
      SAMPLE_DOC,
      "Conclusion",
      "append",
      "Appended follow-up note.",
    );
    expect(appended).toContain(
      "Final notes referencing [[BB Plugin#Thread Sync]].\n\nAppended follow-up note.",
    );

    const prepended = patchMarkdownSection(
      SAMPLE_DOC,
      "Conclusion",
      "prepend",
      "TL;DR first.",
    );
    expect(prepended).toContain(
      "## Conclusion\n\nTL;DR first.\n\nFinal notes referencing [[BB Plugin#Thread Sync]].",
    );
  });

  test("patchMarkdownSection supports createIfMissing and throws SECTION_NOT_FOUND otherwise", () => {
    expect(() =>
      patchMarkdownSection(SAMPLE_DOC, "Nonexistent", "replace", "hello"),
    ).toThrow(InkadeError);

    const created = patchMarkdownSection(
      SAMPLE_DOC,
      ["Findings", "Next Steps"],
      "replace",
      "- Ship Phase 1",
      { createIfMissing: true },
    );
    expect(created).toContain("### Next Steps\n\n- Ship Phase 1");
    expect(created).toContain("## Conclusion");
  });

  test("extractWikilinks and extractInlineTags ignore code blocks and inline code", () => {
    const links = extractWikilinks(SAMPLE_DOC);
    expect(links.map((l) => ({ target: l.targetSlugOrTitle, anchor: l.anchorText, alias: l.alias }))).toEqual([
      { target: "Core Architecture", anchor: null, alias: "core doc" },
      { target: "BB Plugin", anchor: "Thread Sync", alias: null },
    ]);

    const tags = extractInlineTags(
      "Read https://example.com#section and #project/inkade plus #技术调研 inside prose.\n\n`#code-tag`",
    );
    expect(tags).toEqual(["project/inkade", "技术调研"]);
  });

  test("markdownToPlainText, extractExcerpt, slugifyTitle, and isValidDailyDate", () => {
    const plain = markdownToPlainText(
      "# Title\n\nSee [[Target Note|Alias]] and **bold**.\n\n- Item A\n- Item B\n\n| Col1 | Col2 |\n| --- | --- |\n| V1 | V2 |",
    );
    expect(plain).toBe("Title See Alias and bold. Item A Item B Col1 Col2 V1 V2");
    expect(extractExcerpt("Word ".repeat(80), 40).endsWith("…")).toBe(true);

    const viewMd = [
      "# Release Tracking",
      "",
      "```inkade-view",
      "mode: table",
      "spaceId: spc_research",
      "```",
      "",
      "Real prose referencing [[Orama Search Architecture]] and `inkade://pdf/doc_1#page=2&rect=1,2,3,4`.",
    ].join("\n");
    const viewExcerpt = extractExcerpt(viewMd, 95);
    expect(viewExcerpt).not.toContain("mode: table");
    expect(viewExcerpt).not.toContain("inkade://pdf");
    expect(viewExcerpt).not.toMatch(/\[\[[^\]]*$/);

    const calloutExcerpt = extractExcerpt("> [!NOTE]\n> Inkade keeps core logic neutral.", 80);
    expect(calloutExcerpt).toBe("Inkade keeps core logic neutral.");

    expect(slugifyTitle("Inkade Architecture v1")).toBe("inkade-architecture-v1");

    expect(isValidDailyDate("2026-11-24")).toBe(true);
    expect(isValidDailyDate("2026-02-30")).toBe(false);
    expect(isValidDailyDate("2026-13-01")).toBe(false);
    expect(isValidDailyDate("not-a-date")).toBe(false);
  });

  test("splitMarkdownIntoSlides splits by thematicBreak, ignores code blocks & frontmatter, and extracts speaker notes", () => {
    const mdWithBreaks = [
      "---",
      "title: Ignored Frontmatter Title",
      "tags: [research]",
      "---",
      "# Opening Slide",
      "",
      "Overview of the architecture.",
      "",
      "<!-- notes: Welcome everyone to the briefing. -->",
      "",
      "---",
      "",
      "## Code Sample Slide",
      "",
      "```yaml",
      "---",
      "<!-- notes: Fake note inside code fence must remain visible -->",
      "key: value",
      "```",
      "",
      "<!-- notes:",
      "  Line 1 of multiline note",
      "  Line 2 of multiline note",
      "-->",
      "",
      "---",
      "",
      "## Closing",
      "",
      "Thank you!",
    ].join("\n");

    const result = splitMarkdownIntoSlides(mdWithBreaks, "Deck Title");
    expect(result.slides).toHaveLength(3);

    expect(result.slides[0]).toMatchObject({
      index: 0,
      title: "Opening Slide",
      speakerNotes: "Welcome everyone to the briefing.",
    });
    expect(result.slides[0]?.markdown).toContain("# Opening Slide");
    expect(result.slides[0]?.markdown).not.toContain("Welcome everyone");
    expect(result.slides[0]?.markdown).not.toContain("Ignored Frontmatter Title");

    expect(result.slides[1]).toMatchObject({
      index: 1,
      title: "Code Sample Slide",
      speakerNotes: "Line 1 of multiline note\nLine 2 of multiline note",
    });
    expect(result.slides[1]?.markdown).toContain("---\n<!-- notes: Fake note inside code fence must remain visible -->");

    expect(result.slides[2]).toMatchObject({
      index: 2,
      title: "Closing",
      speakerNotes: "",
    });
  });

  test("splitMarkdownIntoSlides falls back to ## headings with a cover slide when no --- exists", () => {
    const mdWithH2 = [
      "Executive intro paragraph.",
      "",
      "<!-- notes: Cover presenter talking point -->",
      "",
      "## Market Analysis",
      "",
      "TAM expanded 3x.",
      "",
      "## Next Steps",
      "",
      "Ship Phase 54.",
    ].join("\n");

    const result = splitMarkdownIntoSlides(mdWithH2, "2026 Strategy Review");
    expect(result.slides).toHaveLength(3);
    expect(result.slides[0]?.title).toBe("2026 Strategy Review");
    expect(result.slides[0]?.markdown).toContain("# 2026 Strategy Review");
    expect(result.slides[0]?.markdown).toContain("Executive intro paragraph.");
    expect(result.slides[0]?.speakerNotes).toBe("Cover presenter talking point");
    expect(result.slides[1]?.title).toBe("Market Analysis");
    expect(result.slides[1]?.markdown).toContain("## Market Analysis");
    expect(result.slides[2]?.title).toBe("Next Steps");
  });

  test("stripMarkdownSpeakerNotes removes HTML note comments while preserving code blocks", () => {
    const raw = [
      "# Public Heading",
      "",
      "<!-- notes: Secret speaker comment -->",
      "",
      "Visible paragraph.",
      "",
      "```html",
      "<!-- notes: Keep inside code block -->",
      "```",
    ].join("\n");

    const stripped = stripMarkdownSpeakerNotes(raw);
    expect(stripped).toContain("# Public Heading");
    expect(stripped).toContain("Visible paragraph.");
    expect(stripped).toContain("<!-- notes: Keep inside code block -->");
    expect(stripped).not.toContain("Secret speaker comment");
  });

  test("Phase 50: buildScaffoldMarkdown, extractPendingBlocks, and replacePendingBlock preserve AST integrity and reject deleted blocks", () => {
    const scaffold = buildScaffoldMarkdown({
      title: "Phase 50 Architecture Report",
      introMarkdown: "Initial framing summary.",
      bindingId: "bnd_01JXYZ99ABCD",
      sections: [
        {
          heading: "Executive Summary",
          initialMarkdown: "Already written upfront.",
        },
        {
          heading: "1. System Architecture",
          pendingId: "sec_arch_flow",
          pendingLabel: "Analyzing 10-port layering & SSE bus...",
        },
        {
          heading: "2. Benchmarks",
          level: 3,
          pendingLabel: "Step 2: Measure throughput & latency",
        },
        {
          heading: "2. Benchmarks",
          level: 3,
        },
      ],
    });

    expect(scaffold).toContain("# Phase 50 Architecture Report");
    expect(scaffold).toContain("Initial framing summary.");
    expect(scaffold).toContain("## Executive Summary\n\nAlready written upfront.");
    expect(scaffold).toContain("### 2. Benchmarks");

    const extracted = extractPendingBlocks(scaffold);
    expect(extracted).toHaveLength(3);
    expect(extracted[0]).toMatchObject({
      id: "sec_arch_flow",
      label: "Analyzing 10-port layering & SSE bus...",
      bindingId: "bnd_01JXYZ99ABCD",
      status: "generating",
    });
    expect(extracted[1]?.id).toBe("sec_2_benchmarks");
    expect(extracted[1]?.label).toBe("Step 2: Measure throughput & latency");
    expect(extracted[2]?.id).toBe("sec_2_benchmarks_2");

    // Extract ignores fake inkade-pending fences nested inside an outer code block
    const withFakeNestedFence = [
      scaffold,
      "",
      "````markdown",
      "```inkade-pending",
      "id: sec_fake_nested",
      "label: Should never be extracted or replaced",
      "status: generating",
      "```",
      "````",
      "",
    ].join("\n");

    const blocksWithNested = extractPendingBlocks(withFakeNestedFence);
    expect(blocksWithNested.map((b) => b.id)).toEqual([
      "sec_arch_flow",
      "sec_2_benchmarks",
      "sec_2_benchmarks_2",
    ]);

    // Replacing fake nested block ID must fail with PENDING_BLOCK_NOT_FOUND
    expect(replacePendingBlock(withFakeNestedFence, "sec_fake_nested", "Hacked")).toEqual({
      ok: false,
      reason: "PENDING_BLOCK_NOT_FOUND",
    });

    // Replace real pending block byte-for-byte cleanly while leaving fake nested fence untouched
    const replaced = replacePendingBlock(
      withFakeNestedFence,
      "sec_arch_flow",
      "Inkade maintains 10 narrow DB ports with SQL-level Scope Pushdown.",
    );
    expect(replaced.ok).toBe(true);
    if (replaced.ok) {
      expect(replaced.markdown).toContain(
        "## 1. System Architecture\n\nInkade maintains 10 narrow DB ports with SQL-level Scope Pushdown.",
      );
      expect(replaced.markdown).toContain("id: sec_fake_nested");
      expect(replaced.markdown).toContain("id: sec_2_benchmarks");
      expect(extractPendingBlocks(replaced.markdown).map((b) => b.id)).toEqual([
        "sec_2_benchmarks",
        "sec_2_benchmarks_2",
      ]);

      // Second attempt on already-replaced / human-deleted pending block returns PENDING_BLOCK_NOT_FOUND
      expect(replacePendingBlock(replaced.markdown, "sec_arch_flow", "Overwrite attempt")).toEqual({
        ok: false,
        reason: "PENDING_BLOCK_NOT_FOUND",
      });
    }

    // Empty replacement removes block cleanly without leaving excessive blank lines
    const removed = replacePendingBlock(scaffold, "sec_arch_flow", "");
    expect(removed.ok).toBe(true);
    if (removed.ok) {
      expect(removed.markdown).not.toContain("sec_arch_flow");
      expect(removed.markdown).not.toContain("\n\n\n");
    }

    // Fallback parsing handles unquoted colon-space in label gracefully
    const fallbackParsed = parseInkadePendingPayload(
      "id: sec_colons\nlabel: Phase 1: Deep Dive: Core AST\nstatus: queued",
    );
    expect(fallbackParsed).toEqual({
      id: "sec_colons",
      label: "Phase 1: Deep Dive: Core AST",
      status: "queued",
    });
  });

  test("parseDocumentOnce matches legacy independent helpers byte-for-byte across diverse Markdown", () => {
    const complexDoc = [
      "---",
      "title: Complex Knowledge Document",
      "tags: [alpha, beta]",
      "---",
      "",
      "# Top Level Title",
      "",
      "Intro with [[Alpha Note|alpha]] and [[Beta Note#Deep Section|beta]] and #topic/ai #研究.",
      "Inline URL https://example.com/path#fragment must not become a tag, nor `#code-tag`.",
      "",
      "> [!NOTE]",
      "> Callout block with inline math $E = mc^2$ and [[Callout Link]].",
      "",
      "$$",
      "\\sum_{i=1}^n x_i = 0",
      "$$",
      "",
      "```ts",
      "# Fake Heading in Code",
      "const fake = '[[NotALink]] #not-a-tag';",
      "```",
      "",
      "```inkade-view",
      "mode: table",
      "```",
      "",
      "```inkade-artifact",
      "id: art_123",
      "title: Architecture Diagram",
      "```",
      "",
      "## Section A",
      "",
      "### Sub A1",
      "",
      "#### Leaf A1a",
      "",
      "| Metric | Value |",
      "| --- | --- |",
      "| Latency | `1.2ms` |",
      "",
      "## Section B",
      "",
      "Final paragraph referencing [[Gamma#Anchor]] and `inkade://doc/doc_1`.",
    ].join("\n");

    const parsed = parseDocumentOnce(complexDoc);
    expect(parsed.plainText).toBe(markdownToPlainText(complexDoc));
    expect(parsed.excerpt).toBe(extractExcerpt(complexDoc));
    expect(parsed.inlineTags).toEqual(extractInlineTags(complexDoc));
    expect(parsed.wikilinks).toEqual(extractWikilinks(complexDoc));
    expect(parsed.sections).toEqual(extractToc(complexDoc));

    // Also verify empty / whitespace-only and nested heading stack edge cases
    expect(parseDocumentOnce("   \n\t  ")).toEqual({
      plainText: "",
      excerpt: "",
      inlineTags: [],
      wikilinks: [],
      sections: [],
    });

    const nestedHeadings = [
      "### Skipped Level Start",
      "Body 1",
      "# Root H1",
      "Body 2",
      "#### Deep Jump",
      "Body 3",
      "## Sibling H2",
      "Body 4",
    ].join("\n");
    const parsedNested = parseDocumentOnce(nestedHeadings);
    expect(parsedNested.sections).toEqual(extractToc(nestedHeadings));
    expect(parsedNested.plainText).toBe(markdownToPlainText(nestedHeadings));
    expect(parsedNested.excerpt).toBe(extractExcerpt(nestedHeadings));
  });

  test("supports empty-title lazy drafts, display title fallback, wikilink targets, outline batch builder, and SavedView targets", () => {
    const parsedCreate = createDocumentInputSchema.parse({
      spaceId: "spc_inbox",
      kind: "article",
      contentMarkdown: "# First body heading",
    });
    expect(parsedCreate.title).toBe("");

    expect(
      resolveDocumentDisplayTitle({ title: "", excerpt: "- [ ] Buy milk\nSecond line" }, "未命名"),
    ).toBe("Buy milk");
    expect(resolveDocumentDisplayTitle({ title: "  ", excerpt: "" }, "未命名")).toBe("未命名");

    expect(
      formatDocumentWikilinkTarget({ title: "Architecture", slug: "architecture" }),
    ).toBe("[[Architecture]]");
    expect(
      formatDocumentWikilinkTarget({
        title: "",
        slug: "draft-12ab34cd",
        excerpt: "Meeting notes with Alice",
      }),
    ).toBe("[[draft-12ab34cd|Meeting notes with Alice]]");

    const ops = buildOutlineBatchOpsFromMarkdown(
      "- Parent\n  - [ ] Child task\n- Second root",
      { tempIdPrefix: "t_" },
    );
    expect(ops).toEqual([
      { op: "create", tempId: "t_0", parentNodeId: null, contentMarkdown: "Parent" },
      { op: "create", tempId: "t_1", parentNodeId: "t_0", contentMarkdown: "Child task", checked: false },
      { op: "create", tempId: "t_2", parentNodeId: null, afterNodeId: "t_0", contentMarkdown: "Second root" },
    ]);

    const taskFilterParsed = savedViewFilterSchema.parse({
      target: "tasks",
      taskFilter: { viewMode: "board", boardGroup: "priority", group: "today", priority: "p1" },
    });
    expect(getSavedViewTarget({ filter: taskFilterParsed })).toBe("tasks");
    expect(isTaskSavedView({ filter: taskFilterParsed })).toBe(true);
    expect(isDocumentSavedView({ filter: taskFilterParsed })).toBe(false);
    expect(isDocumentSavedView({ filter: {} })).toBe(true);
    expect(isDocumentSavedView({ targetEntityType: "custom:experiment", filter: {} })).toBe(false);
    expect(isOpenObjectSavedView({ targetEntityType: "custom:experiment", filter: {} })).toBe(true);
  });

  test("handles duplicate heading slugs, empty headingPath errors, missing-parent creation, wikilink rewrites, slide edge cases, and LRU cache eviction", () => {
    const dupDoc = [
      "# Overview",
      "",
      "## Notes",
      "",
      "First notes body.",
      "",
      "## Notes",
      "",
      "Second notes body.",
    ].join("\n");

    const toc = extractToc(dupDoc);
    expect(toc.map((entry) => entry.slug)).toEqual(["overview", "notes", "notes-1"]);

    // Target second duplicate heading explicitly via its GithubSlugger suffix slug
    const patchedSecond = patchMarkdownSection(dupDoc, "notes-1", "replace", "Updated second.");
    expect(patchedSecond).toContain("## Notes\n\nFirst notes body.");
    expect(patchedSecond).toContain("## Notes\n\nUpdated second.");

    // Empty headingPath must throw VALIDATION_ERROR
    try {
      patchMarkdownSection(dupDoc, "  >  ", "replace", "nope");
      expect.unreachable("Expected empty headingPath to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(InkadeError);
      expect((err as InkadeError).code).toBe("VALIDATION_ERROR");
    }

    // createIfMissing when parent heading does not exist falls back to appending at depth = segments.length
    const missingParent = patchMarkdownSection(
      dupDoc,
      ["Unknown Parent", "Child Section"],
      "replace",
      "Created leaf body.",
      { createIfMissing: true },
    );
    expect(missingParent).toContain("## Child Section\n\nCreated leaf body.");

    // rewriteWikilinksTitle preserves #anchor and |alias while ignoring code blocks
    const linkDoc = [
      "See [[Old Spec#Design|Spec Doc]] and [[old-spec#API]] and `[[Old Spec]]`.",
      "",
      "```md",
      "[[Old Spec|Inside Fence]]",
      "```",
    ].join("\n");
    const rewritten = rewriteWikilinksTitle(linkDoc, "Old Spec", "old-spec", "New Spec");
    expect(rewritten.changed).toBe(true);
    expect(rewritten.markdown).toContain("[[New Spec#Design|Spec Doc]]");
    expect(rewritten.markdown).toContain("[[New Spec#API]]");
    expect(rewritten.markdown).toContain("`[[Old Spec]]`");
    expect(rewritten.markdown).toContain("[[Old Spec|Inside Fence]]");

    // formatDocumentWikilinkTarget escapes `|` and `]]` safely
    expect(
      formatDocumentWikilinkTarget({
        title: "Plan A | B ]]",
        slug: "plan-a-b",
      }),
    ).toBe("[[plan-a-b|Plan A | B ] ]]]");

    // splitMarkdownIntoSlides handles empty body + title, malformed YAML, and multiple notes in one HTML block
    expect(splitMarkdownIntoSlides("", "Empty Deck Title").slides).toEqual([
      {
        index: 0,
        title: "Empty Deck Title",
        markdown: "# Empty Deck Title",
        speakerNotes: "",
      },
    ]);
    const badYamlSlides = splitMarkdownIntoSlides(
      "---\ntitle: [unclosed\n---\n\nSlide body\n\n<!-- notes: First note --><!-- notes: Second note -->",
      "Fallback Deck",
    );
    expect(badYamlSlides.slides).toHaveLength(1);
    expect(badYamlSlides.slides[0]?.title).toBe("Fallback Deck");
    expect(badYamlSlides.slides[0]?.speakerNotes).toBe("First note\n\nSecond note");
    expect(badYamlSlides.slides[0]?.markdown).not.toContain("First note");

    // parseDocumentOnceCached evicts oldest entry beyond 4-entry LRU bound without cross-talk
    const docs = ["# Doc 1", "# Doc 2", "# Doc 3", "# Doc 4", "# Doc 5"];
    const firstParsed = parseDocumentOnceCached(docs[0]!);
    expect(parseDocumentOnceCached(docs[0]!)).toBe(firstParsed);
    for (const d of docs.slice(1)) {
      const res = parseDocumentOnceCached(d);
      expect(res.sections[0]?.text).toBe(d.slice(2));
    }
    const reparsedFirst = parseDocumentOnceCached(docs[0]!);
    expect(reparsedFirst).not.toBe(firstParsed);
    expect(reparsedFirst.sections[0]?.text).toBe("Doc 1");
  });

  test("inkade-task fence classification, parsing, fallback replacement, and fast-check AST roundtrips", () => {
    expect(INKADE_TASK_FENCE_LANG).toBe("inkade-task");
    expect(INKADE_FENCE_LANGS.task).toBe("inkade-task");
    expect(classifyInkadeFenceLang("inkade-task")).toBe("task");
    expect(classifyInkadeFenceLang("INKADE_TASK")).toBe("task");

    const parsed = parseInkadeTaskPayload("id: tsk_ship_1\ntitle: \"Ship V2 Kernel\"\ndisplay: compact");
    expect(parsed).toEqual({
      id: "tsk_ship_1",
      title: "Ship V2 Kernel",
      display: "compact",
    });

    // Supports YAML and key/value fallback + invalid display omission
    const kvParsed = parseInkadeTaskPayload("taskId: tsk_kv_2\ndisplay: bogus");
    expect(kvParsed).toEqual({ id: "tsk_kv_2" });

    const serialized = serializeInkadeTaskPayload({
      id: "  tsk_serial  ",
      title: "  Review PR  ",
      display: "card",
    });
    expect(parseInkadeTaskPayload(serialized)).toEqual({
      id: "tsk_serial",
      title: "Review PR",
      display: "card",
    });

    const mdWithFakeAndReal = [
      "# Project Spec",
      "",
      "````markdown",
      "```inkade-task",
      "id: tsk_fake_nested",
      "title: Ignored Example",
      "```",
      "````",
      "",
      formatInkadeTaskFence({
        id: "tsk_real_1",
        title: "Implement ```task-fence``` support",
        display: "inline",
      }),
      "",
      formatInkadeTaskFence({ id: "tsk_real_2" }),
    ].join("\n");

    const blocks = extractTaskEmbedBlocks(mdWithFakeAndReal);
    expect(blocks).toHaveLength(2);
    expect(blocks.map((b) => b.id)).toEqual(["tsk_real_1", "tsk_real_2"]);
    expect(blocks[0]?.title).toBe("Implement ```task-fence``` support");
    expect(blocks[0]?.display).toBe("inline");

    const replaced = replaceInkadeTaskFencesWithFallback(
      mdWithFakeAndReal,
      new Map([
        ["tsk_real_1", { title: "Completed Embed Task", completed: true }],
      ]),
    );
    expect(replaced).toContain("- [x] Completed Embed Task");
    expect(replaced).toContain("- [ ] tsk_real_2");
    expect(replaced).toContain("id: tsk_fake_nested");

    const arbTaskId = fc.stringMatching(/^tsk_[a-z0-9_]{3,20}$/);
    const arbTitle = fc.option(
      fc.oneof(
        fc
          .stringMatching(/^[A-Za-z0-9 _.:@#$%^&*()[\]{}'"<>`~/\\-]{1,40}$/)
          .map((s) => s.trim())
          .filter((s) => s.length > 0),
        fc.constantFrom(
          "Fix ```triple``` & ````quad```` fences",
          "中文任务: 架构评审 #p1",
          'Quote "double" & \'single\'',
          "null",
          "---",
        ),
      ),
      { nil: undefined },
    );
    const arbDisplay = fc.option(fc.constantFrom(...TASK_EMBED_DISPLAY_MODES.values), { nil: undefined });

    fc.assert(
      fc.property(arbTaskId, arbTitle, arbDisplay, (id, title, display) => {
        const fence = formatInkadeTaskFence({ id, title, display });
        const doc = `Intro paragraph.\n\n${fence}\n\nOutro paragraph.`;
        const extracted = extractTaskEmbedBlocks(doc);
        expect(extracted).toHaveLength(1);
        expect(extracted[0]?.id).toBe(id);
        expect(extracted[0]?.title).toBe(title);
        expect(extracted[0]?.display).toBe(display);
      }),
      { seed: 77, numRuns: 100 },
    );
  });
});
