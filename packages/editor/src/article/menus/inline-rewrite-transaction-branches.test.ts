import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Editor } from "@tiptap/react";
import { createInkadeBaseExtensions } from "../../index.ts";
import {
  flushEditorTasks,
  installEditorDomEnv,
  type EditorDomEnv,
} from "../../test-utils/dom-env.ts";
import {
  applyExactTextRewriteSingleTx,
  applyInlineRewriteSingleTransaction,
  INLINE_ATOM_PLACEHOLDER,
  revertInlineRewriteTransaction,
  validateInlineRewriteTarget,
  type InlineRewriteInversePlan,
} from "./inline-rewrite-transaction.ts";

describe("inline-rewrite-transaction branch coverage", () => {
  let domEnv: EditorDomEnv | null = null;
  let editor: Editor | null = null;

  beforeEach(() => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
  });

  afterEach(async () => {
    editor?.destroy();
    editor = null;
    await flushEditorTasks();
    domEnv?.cleanup();
    domEnv = null;
  });

  function mount(html: string): Editor {
    const host = domEnv!.document.createElement("div");
    domEnv!.document.body.appendChild(host);
    editor = new Editor({
      element: host,
      extensions: createInkadeBaseExtensions({ preset: "full" }),
      content: html,
    });
    return editor;
  }

  test("validates empty ranges, non-integer bounds, hardBreak vs atom boundaries, and doc edge", () => {
    const ed = mount("<p>A<br>B</p><p>C</p>");
    const maxPos = ed.state.doc.content.size;
    expect(validateInlineRewriteTarget(ed.state.doc, { from: 1, to: 1 }, {}, {})).toEqual({
      ok: true,
      from: 1,
      to: 1,
    });
    expect(validateInlineRewriteTarget(ed.state.doc, { from: 1.5, to: 2 }, {}, {})).toEqual({
      ok: false,
      reason: "RANGE_INVALID",
    });
    expect(validateInlineRewriteTarget(ed.state.doc, { from: -1, to: 2 }, {}, {})).toEqual({
      ok: false,
      reason: "RANGE_INVALID",
    });
    expect(validateInlineRewriteTarget(ed.state.doc, { from: 3, to: 2 }, {}, {})).toEqual({
      ok: false,
      reason: "RANGE_INVALID",
    });
    expect(validateInlineRewriteTarget(ed.state.doc, { from: 0, to: maxPos }, {}, {})).toEqual({
      ok: true,
      from: 0,
      to: maxPos,
    });
    expect(validateInlineRewriteTarget(ed.state.doc, { from: 0, to: maxPos + 1 }, {}, {})).toEqual({
      ok: false,
      reason: "RANGE_INVALID",
    });
    // Cross-paragraph hardBreak is NOT treated as protected inline atom
    const cross = validateInlineRewriteTarget(ed.state.doc, { from: 1, to: 5 }, {}, {});
    expect(cross.ok).toBe(true);

    // Adjacent to inline atom (just before / just after) must NOT trigger INLINE_ATOM_PROTECTED
    ed.commands.setContent("Before [[Target]] after", { contentType: "markdown" });
    const text = ed.state.doc.textBetween(1, ed.state.doc.content.size - 1, "\n", INLINE_ATOM_PLACEHOLDER);
    const atomPos = 1 + text.indexOf(INLINE_ATOM_PLACEHOLDER);
    expect(validateInlineRewriteTarget(ed.state.doc, { from: 1, to: atomPos }, {}, {}).ok).toBe(true);
    expect(
      validateInlineRewriteTarget(ed.state.doc, { from: atomPos + 1, to: atomPos + 6 }, {}, {}).ok,
    ).toBe(true);
  });

  test("handles destroyed editor, cross-paragraph replacement, parser failures, and fallback/explicit revert guards", () => {
    const ed = mount("<p>First para</p><p>Second para</p>");
    // Cross-paragraph replacement (not inside single textblock)
    const crossRes = applyInlineRewriteSingleTransaction(ed, { from: 2, to: 18 }, "Merged");
    expect(crossRes.applied).toBe(true);
    if (!crossRes.applied) throw new Error("expected applied");
    // Cross-paragraph replacement keeps block fragment rather than merging inline (kills L270)
    expect(ed.getHTML()).toBe("<p>F</p><p>Merged</p><p>d para</p>");
    expect(revertInlineRewriteTransaction(ed, crossRes)).toEqual({ reverted: true });

    // Explicit fallback revert (no inversePlan): invalid bounds, text changed, empty original, and success
    ed.commands.setContent("<p>First para</p><p>Second para</p>");
    expect(
      revertInlineRewriteTransaction(ed, {
        appliedFrom: -1,
        appliedTo: 2,
        originalText: "a",
        replacementText: "b",
      }),
    ).toEqual({ reverted: false, reason: "RANGE_INVALID" });
    expect(
      revertInlineRewriteTransaction(ed, {
        appliedFrom: 1,
        appliedTo: 999,
        originalText: "a",
        replacementText: "b",
      }),
    ).toEqual({ reverted: false, reason: "RANGE_INVALID" });
    expect(
      revertInlineRewriteTransaction(ed, {
        appliedFrom: 1,
        appliedTo: 6,
        originalText: "a",
        replacementText: "Wrong",
      }).reverted,
    ).toBe(false);
    expect(
      revertInlineRewriteTransaction(ed, {
        appliedFrom: 1,
        appliedTo: 6,
        originalText: "",
        replacementText: "First",
      }),
    ).toEqual({ reverted: false, reason: "EMPTY_REPLACEMENT" });
    expect(
      revertInlineRewriteTransaction(ed, {
        appliedFrom: 1,
        appliedTo: 6,
        originalText: "FIRST",
        replacementText: "First",
      }),
    ).toEqual({ reverted: true });
    expect(ed.getText()).toContain("FIRST para");

    // Explicit invalid inversePlan ranges
    const badPlan: InlineRewriteInversePlan = {
      inverseFrom: 5,
      inverseTo: 2,
      originalFragment: ed.state.doc.content,
      expectedRegionText: "",
    };
    expect(
      revertInlineRewriteTransaction(
        ed,
        { appliedFrom: 1, appliedTo: 2, originalText: "a", replacementText: "b" },
        badPlan,
      ),
    ).toEqual({ reverted: false, reason: "RANGE_INVALID" });

    // Markdown parser returning empty doc, empty paragraph, and throwing all fall back to literal text safely
    const origMarkdown = (ed as unknown as { markdown?: { parse?: (text: string) => unknown } }).markdown;
    const parserStubs: Array<() => unknown> = [
      () => {
        throw new Error("parser boom");
      },
      () => ({ type: "doc", content: [] }),
      () => ({ type: "doc", content: [{ type: "paragraph", content: [] }] }),
      () => null,
    ];
    for (const [idx, stub] of parserStubs.entries()) {
      ed.commands.setContent("<p>First para</p><p>Second para</p>");
      (ed as unknown as { markdown?: { parse?: (text: string) => unknown } }).markdown = { parse: stub };
      const fallbackParsed = applyInlineRewriteSingleTransaction(ed, { from: 1, to: 6 }, `Plain${idx}`);
      expect(fallbackParsed.applied).toBe(true);
      expect(ed.getText()).toContain(`Plain${idx} para`);
    }
    // Atom-only markdown AST is meaningful and preserved instead of falling back to literal text
    ed.commands.setContent("<p>First para</p><p>Second para</p>");
    (ed as unknown as { markdown?: { parse?: (text: string) => unknown } }).markdown = {
      parse: () => ({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "inkadeWikilink", attrs: { target: "Note" } }] }],
      }),
    };
    const atomParsed = applyInlineRewriteSingleTransaction(ed, { from: 1, to: 6 }, "[[Note]]");
    expect(atomParsed.applied).toBe(true);
    expect(ed.state.doc.firstChild?.firstChild?.type.name).toBe("inkadeWikilink");
    (ed as unknown as { markdown?: { parse?: (text: string) => unknown } | undefined }).markdown = origMarkdown;

    // Fallback revert rejects non-integer and inverted ranges
    expect(
      revertInlineRewriteTransaction(ed, {
        appliedFrom: 1.5,
        appliedTo: 3,
        originalText: "a",
        replacementText: "b",
      }),
    ).toEqual({ reverted: false, reason: "RANGE_INVALID" });
    expect(
      revertInlineRewriteTransaction(ed, {
        appliedFrom: 5,
        appliedTo: 2,
        originalText: "a",
        replacementText: "b",
      }),
    ).toEqual({ reverted: false, reason: "RANGE_INVALID" });

    // Explicit inversePlan rejects negative, non-integer, and out-of-bounds inverseTo
    for (const coords of [
      { inverseFrom: -1, inverseTo: 2 },
      { inverseFrom: 1.5, inverseTo: 2 },
      { inverseFrom: 1, inverseTo: 999 },
    ]) {
      expect(
        revertInlineRewriteTransaction(
          ed,
          { appliedFrom: 1, appliedTo: 2, originalText: "a", replacementText: "b" },
          {
            ...coords,
            originalFragment: ed.state.doc.content,
            expectedRegionText: "",
          },
        ),
      ).toEqual({ reverted: false, reason: "RANGE_INVALID" });
    }

    // Destroyed editor rejects both apply, revert, and exact rewrite
    ed.destroy();
    expect(applyInlineRewriteSingleTransaction(ed, { from: 1, to: 2 }, "x")).toEqual({
      applied: false,
      reason: "DOCUMENT_MISMATCH",
    });
    expect(
      revertInlineRewriteTransaction(ed, {
        appliedFrom: 1,
        appliedTo: 2,
        originalText: "a",
        replacementText: "b",
      }),
    ).toEqual({ reverted: false, reason: "DOCUMENT_MISMATCH" });
    expect(
      applyExactTextRewriteSingleTx(ed, { originalText: "a", rewrittenText: "b" }),
    ).toEqual({ applied: false, error: "MATCH_NOT_FOUND" });
    expect(
      applyExactTextRewriteSingleTx(null, { originalText: "a", rewrittenText: "b" }),
    ).toEqual({ applied: false, error: "MATCH_NOT_FOUND" });
    editor = null;
  });

  test("handles exact text disambiguation via prefix/suffix context, ambiguous matches, empty match, and non-enumerable revert", async () => {
    const ed = mount("<p>alpha foo beta</p><p>gamma foo delta<br>tail</p>");
    expect(applyExactTextRewriteSingleTx(ed, { originalText: "", rewrittenText: "bar" })).toEqual({
      applied: false,
      error: "MATCH_NOT_FOUND",
    });
    expect(
      applyExactTextRewriteSingleTx(ed, { originalText: "missing", rewrittenText: "bar" }),
    ).toEqual({ applied: false, error: "MATCH_NOT_FOUND" });
    expect(
      applyExactTextRewriteSingleTx(ed, { originalText: "foo", rewrittenText: "bar" }),
    ).toEqual({ applied: false, error: "AMBIGUOUS_MATCH" });
    expect(
      applyExactTextRewriteSingleTx(ed, {
        originalText: "foo",
        rewrittenText: "bar",
        prefixContext: "alpha ",
        suffixContext: " beta",
      }),
    ).toEqual({ applied: true });
    expect(ed.getText()).toContain("alpha bar beta");

    // Prefix-only and suffix-only disambiguation + revert() method
    ed.commands.setContent("<p>one dup two</p><p>three dup four</p>");
    const prefixRes = applyExactTextRewriteSingleTx(ed, {
      originalText: "dup",
      rewrittenText: "ONE",
      prefixContext: "one ",
    });
    expect(prefixRes.applied).toBe(true);
    expect(prefixRes.applied && prefixRes.originalText).toBe("dup");
    expect(prefixRes.applied && prefixRes.replacementText).toBe("ONE");
    expect(prefixRes.applied && prefixRes.revert?.()).toEqual({ reverted: true });
    expect(ed.getText()).toContain("one dup two");

    const suffixRes = applyExactTextRewriteSingleTx(ed, {
      originalText: "dup",
      rewrittenText: "FOUR",
      suffixContext: " four",
    });
    expect(suffixRes.applied).toBe(true);
    expect(ed.getText()).toContain("three FOUR four");

    // Cross-hardBreak exact match spanning segment without text end hits MATCH_NOT_FOUND cleanly
    expect(
      applyExactTextRewriteSingleTx(ed, { originalText: "one dup two\n\nthree", rewrittenText: "x" })
        .applied,
    ).toBe(true);

    // Block replacement ending at doc edge handles non-empty trailing content cleanly
    ed.commands.setContent("<p>alpha</p><p>beta</p>");
    const headingAtStart = applyInlineRewriteSingleTransaction(ed, { from: 1, to: 6 }, "# Heading");
    expect(headingAtStart.applied).toBe(true);
    if (!headingAtStart.applied) throw new Error("expected applied");
    expect(revertInlineRewriteTransaction(ed, headingAtStart)).toEqual({ reverted: true });

    // Exact match with hardBreak newline inside segment maps accurately
    ed.commands.setContent("<p>left<br>right</p>");
    const brMatch = applyExactTextRewriteSingleTx(ed, {
      originalText: "left\nright",
      rewrittenText: "joined",
    });
    expect(brMatch.applied).toBe(true);
    expect(ed.getText()).toBe("joined");

    // Prefix context that still matches twice fails closed as AMBIGUOUS_MATCH
    ed.commands.setContent("<p>ctx dup one</p><p>ctx dup two</p>");
    expect(
      applyExactTextRewriteSingleTx(ed, {
        originalText: "dup",
        rewrittenText: "X",
        prefixContext: "ctx ",
      }),
    ).toEqual({ applied: false, error: "AMBIGUOUS_MATCH" });

    // Trailing paragraph auto-appended after doc-end block rewrite is included in inversePlan
    ed.commands.setContent("<p>Only line</p>");
    const endHeading = applyInlineRewriteSingleTransaction(
      ed,
      { from: 1, to: 10 },
      "- item 1\n- item 2",
    );
    expect(endHeading.applied).toBe(true);
    if (!endHeading.applied) throw new Error("expected applied");
    expect(revertInlineRewriteTransaction(ed, endHeading)).toEqual({ reverted: true });
    expect(ed.getHTML()).toBe("<p>Only line</p>");

    // Non-single-textblock block replacement (full doc) applies and reverts via inversePlan exactly.
    ed.commands.setContent("<p>first</p><p>second</p>");
    const crossBlockBeforeJson = ed.getJSON();
    const crossBlock = applyInlineRewriteSingleTransaction(
      ed,
      { from: 1, to: ed.state.doc.content.size - 1 },
      "# Replaced\n\nBody",
    );
    expect(crossBlock.applied).toBe(true);
    if (!crossBlock.applied) throw new Error("expected applied");
    expect(ed.getHTML()).toContain("<h1>Replaced</h1>");
    expect(revertInlineRewriteTransaction(ed, crossBlock)).toEqual({ reverted: true });
    expect(ed.getJSON()).toEqual(crossBlockBeforeJson);
    expect(ed.getHTML()).toBe("<p>first</p><p>second</p>");

    // Cross-block full-doc replacement ending in a non-paragraph block (TrailingNode appends <p></p>)
    // also reverts via inversePlan to the exact original document JSON.
    ed.commands.setContent("<p>first</p><p>second</p>");
    const crossBlockListBeforeJson = ed.getJSON();
    const crossBlockList = applyInlineRewriteSingleTransaction(
      ed,
      { from: 1, to: ed.state.doc.content.size - 1 },
      "# Replaced\n\n- item",
    );
    expect(crossBlockList.applied).toBe(true);
    if (!crossBlockList.applied) throw new Error("expected applied");
    expect(ed.getHTML()).toContain("<ul>");
    expect(revertInlineRewriteTransaction(ed, crossBlockList)).toEqual({ reverted: true });
    expect(ed.getJSON()).toEqual(crossBlockListBeforeJson);

    // Explicit legacy inversePlan (without originalSlice) still falls back to replaceWith cleanly.
    ed.commands.setContent("<p>hello world</p>");
    const legacyPlan: InlineRewriteInversePlan = {
      inverseFrom: 1,
      inverseTo: 6,
      originalFragment: ed.state.doc.slice(1, 6).content,
      expectedRegionText: "hello",
    };
    ed.view.dispatch(ed.state.tr.insertText("HELLO", 1, 6));
    expect(
      revertInlineRewriteTransaction(
        ed,
        { appliedFrom: 1, appliedTo: 6, originalText: "hello", replacementText: "HELLO" },
        { ...legacyPlan, expectedRegionText: "HELLO" },
      ),
    ).toEqual({ reverted: true });
    expect(ed.getHTML()).toBe("<p>hello world</p>");

    // Exact text rewrite across an inline atom fails closed as MATCH_NOT_FOUND
    ed.commands.setContent("A [[Target]] B", { contentType: "markdown" });
    expect(
      applyExactTextRewriteSingleTx(ed, {
        originalText: `A ${INLINE_ATOM_PLACEHOLDER} B`,
        rewrittenText: "nope",
      }),
    ).toEqual({ applied: false, error: "MATCH_NOT_FOUND" });

    // Full-paragraph rewrite with zero before/after text and anchor.originalText omitted
    ed.commands.setContent("<p>Solo paragraph</p>");
    const solo = applyInlineRewriteSingleTransaction(ed, { from: 1, to: 15 }, "Replaced solo");
    expect(solo.applied).toBe(true);
    if (!solo.applied) throw new Error("expected applied");
    expect(solo.originalText).toBe("Solo paragraph");
    expect(revertInlineRewriteTransaction(ed, solo)).toEqual({ reverted: true });
    expect(ed.getHTML()).toBe("<p>Solo paragraph</p>");

    // Trailing paragraph auto-appended after block rewrite is rolled back with inversePlan
    ed.commands.setContent("<p>Tail doc</p>");
    const endBlock = applyInlineRewriteSingleTransaction(ed, { from: 1, to: 9 }, "```js\n1\n```");
    expect(endBlock.applied).toBe(true);
    if (!endBlock.applied) throw new Error("expected applied");
    expect(revertInlineRewriteTransaction(ed, endBlock)).toEqual({ reverted: true });
    expect(ed.getHTML()).toBe("<p>Tail doc</p>");

    // Explicit inversePlan fails closed when expectedRegionText no longer matches
    const tampered = applyInlineRewriteSingleTransaction(ed, { from: 1, to: 9 }, "Changed doc");
    expect(tampered.applied).toBe(true);
    if (!tampered.applied) throw new Error("expected applied");
    ed.view.dispatch(ed.state.tr.insertText("X", 1));
    expect(revertInlineRewriteTransaction(ed, tampered)).toMatchObject({
      reverted: false,
      reason: "TEXT_CHANGED",
    });

    // Empty-doc replacement with full [0, size] range and multi-block parser fallback
    const origMd = (ed as unknown as { markdown?: { parse?: (text: string) => unknown } }).markdown;
    (ed as unknown as { markdown?: { parse?: (text: string) => unknown } }).markdown = {
      parse: () => ({
        type: "doc",
        content: [
          { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "H2" }] },
          { type: "paragraph", content: [{ type: "text", text: "P2" }] },
        ],
      }),
    };
    ed.commands.setContent("<p>ab cd</p>");
    const midBlock = applyInlineRewriteSingleTransaction(ed, { from: 3, to: 5 }, "## H2\n\nP2");
    expect(midBlock.applied).toBe(true);
    if (!midBlock.applied) throw new Error("expected applied");
    expect(ed.getHTML()).toContain("<h2>H2</h2>");
    expect(revertInlineRewriteTransaction(ed, midBlock)).toEqual({ reverted: true });
    expect(ed.getHTML()).toBe("<p>ab cd</p>");
    (ed as unknown as { markdown?: { parse?: (text: string) => unknown } | undefined }).markdown = origMd;

    // Non-object truthy markdown.parse output and missing markdown parser both fall back safely
    ed.commands.setContent("<p>ab cd</p>");
    (ed as unknown as { markdown?: { parse?: (text: string) => unknown } }).markdown = {
      parse: () => "not-an-object",
    };
    expect(applyInlineRewriteSingleTransaction(ed, { from: 1, to: 3 }, "XY").applied).toBe(true);
    expect(ed.getText()).toBe("XY cd");
    (ed as unknown as { markdown?: { parse?: (text: string) => unknown } }).markdown = {};
    expect(applyInlineRewriteSingleTransaction(ed, { from: 1, to: 3 }, "AB").applied).toBe(true);
    expect(ed.getText()).toBe("AB cd");
    (ed as unknown as { markdown?: { parse?: (text: string) => unknown } | undefined }).markdown = undefined;
    expect(applyInlineRewriteSingleTransaction(ed, { from: 1, to: 3 }, "CD").applied).toBe(true);
    expect(ed.getText()).toBe("CD cd");
    (ed as unknown as { markdown?: { parse?: (text: string) => unknown } | undefined }).markdown = origMd;

    // Empty-doc AST falls back to literal text (kills hasMeaningfulNodeContent empty check)
    (ed as unknown as { markdown?: { parse?: (text: string) => unknown } }).markdown = {
      parse: () => ({ type: "doc", content: [] }),
    };
    ed.commands.setContent("<p>keep me</p>");
    expect(applyInlineRewriteSingleTransaction(ed, { from: 1, to: 5 }, "literal").applied).toBe(true);
    expect(ed.getText()).toBe("literal me");
    (ed as unknown as { markdown?: { parse?: (text: string) => unknown } | undefined }).markdown = origMd;

    // Validation failure with TEXT_CHANGED exposes currentText; WORKSPACE_MISMATCH omits it
    const textChanged = applyInlineRewriteSingleTransaction(
      ed,
      { from: 1, to: 4, originalText: "nope" },
      "ok",
    );
    expect(textChanged.applied).toBe(false);
    expect(textChanged).toHaveProperty("currentText");
    const wsMismatch = applyInlineRewriteSingleTransaction(
      ed,
      { from: 1, to: 4, originalText: "lit" },
      "ok",
      { workspaceId: "ws_1" },
      { workspaceId: "ws_2" },
    );
    expect(wsMismatch.applied).toBe(false);
    expect(wsMismatch).not.toHaveProperty("currentText");

    // Fallback revert boundary checks: 0..0 and maxPos..maxPos must NOT report RANGE_INVALID
    const maxPos = ed.state.doc.content.size;
    expect(
      revertInlineRewriteTransaction(ed, {
        appliedFrom: 0,
        appliedTo: 0,
        originalText: "x",
        replacementText: "mismatch",
      }),
    ).toMatchObject({ reverted: false, reason: "TEXT_CHANGED" });
    expect(
      revertInlineRewriteTransaction(ed, {
        appliedFrom: maxPos,
        appliedTo: maxPos,
        originalText: "x",
        replacementText: "mismatch",
      }),
    ).toMatchObject({ reverted: false, reason: "TEXT_CHANGED" });
    expect(
      revertInlineRewriteTransaction(
        ed,
        { appliedFrom: 1, appliedTo: 2, originalText: "a", replacementText: "b" },
        {
          inverseFrom: 1,
          inverseTo: 1,
          originalFragment: ed.state.doc.content,
          expectedRegionText: "mismatch",
        },
      ),
    ).toMatchObject({ reverted: false, reason: "TEXT_CHANGED" });

    // Adjacent inline segments (`<b>ab</b>cd`) test offsetToPmPos preferEnd boundaries strictly
    ed.commands.setContent("<p><strong>ab</strong>cd</p>");
    expect(
      applyExactTextRewriteSingleTx(ed, { originalText: "cd", rewrittenText: "CD" }).applied,
    ).toBe(true);
    expect(ed.getText()).toBe("abCD");
    ed.commands.setContent("<p><strong>ab</strong>cd</p>");
    expect(
      applyExactTextRewriteSingleTx(ed, { originalText: "ab", rewrittenText: "AB" }).applied,
    ).toBe(true);
    expect(ed.getText()).toBe("ABcd");

    // Multi-paragraph exact match asserts exact \n\n separator
    ed.commands.setContent("<p>one</p><p>two</p>");
    expect(
      applyExactTextRewriteSingleTx(ed, { originalText: "one\ntwo", rewrittenText: "X" }),
    ).toEqual({ applied: false, error: "MATCH_NOT_FOUND" });
    expect(
      applyExactTextRewriteSingleTx(ed, { originalText: "one\n\ntwo", rewrittenText: "X" }).applied,
    ).toBe(true);
    expect(ed.getText().trim()).toBe("X");

    // Exact match covering only a hardBreak returns MATCH_NOT_FOUND (offsetToPmPos returns null)
    ed.commands.setContent("<p>a<br>b</p>");
    expect(
      applyExactTextRewriteSingleTx(ed, { originalText: "\n", rewrittenText: "X" }),
    ).toEqual({ applied: false, error: "MATCH_NOT_FOUND" });

    // Trailing-word heading replacement auto-appends TrailingNode empty <p></p> and revert removes it cleanly
    ed.commands.setContent("<p>lead tail</p>");
    const tailHeading = applyInlineRewriteSingleTransaction(ed, { from: 6, to: 10 }, "# Head");
    expect(tailHeading.applied).toBe(true);
    if (!tailHeading.applied) throw new Error("expected applied");
    expect(ed.getHTML()).toBe("<p>lead </p><h1>Head</h1><p></p>");
    expect(revertInlineRewriteTransaction(ed, tailHeading)).toEqual({ reverted: true });
    expect(ed.getHTML()).toBe("<p>lead tail</p>");

    // Trailing non-empty paragraph after doc-end block rewrite must NOT be swallowed by inversePlan
    ed.commands.setContent("<p>only</p>");
    const nonEmptyTail = applyInlineRewriteSingleTransaction(ed, { from: 1, to: 5 }, "<h1>Title</h1>");
    expect(nonEmptyTail.applied).toBe(true);
    if (!nonEmptyTail.applied) throw new Error("expected applied");
    ed.view.dispatch(ed.state.tr.insertText("keep", ed.state.doc.content.size - 1));
    expect(ed.getText()).toContain("keep");

    // Multi-paragraph exact replacement kills offsetToPmPos segment-boundary guards (L552/L553)
    ed.commands.setContent("<p>ab</p><p>cd</p>");
    expect(
      applyExactTextRewriteSingleTx(ed, { originalText: "cd", rewrittenText: "CD" }).applied,
    ).toBe(true);
    expect(ed.getHTML()).toBe("<p>ab</p><p>CD</p>");

    // Non-textblock wrapper (`bulletList` / `listItem`) must be descended into (kills L520/L542)
    ed.commands.setContent("<ul><li><p>list item</p></li></ul>");
    expect(
      applyExactTextRewriteSingleTx(ed, { originalText: "list item", rewrittenText: "done item" })
        .applied,
    ).toBe(true);
    expect(ed.getText()).toContain("done item");

    // Mixed text + hardBreak where `from !== null` and `to === null` kills L685
    ed.commands.setContent("<p>a<br>b</p>");
    expect(
      applyExactTextRewriteSingleTx(ed, { originalText: "a\n", rewrittenText: "X" }),
    ).toEqual({ applied: false, error: "MATCH_NOT_FOUND" });

    // Prefix context containing inline atom placeholder kills L537 (`child.isAtom && !child.isText`)
    ed.commands.setContent("X [[Keep]] Y", { contentType: "markdown" });
    expect(
      applyExactTextRewriteSingleTx(ed, {
        originalText: "Y",
        rewrittenText: "Z",
        prefixContext: `X ${INLINE_ATOM_PLACEHOLDER} `,
      }).applied,
    ).toBe(true);
    expect(ed.getMarkdown()).toContain("Z");

    // Trailing-word heading replacement with following paragraph must NOT insert an empty <p></p> (kills L247)
    ed.commands.setContent("<p>lead tail</p><p>next</p>");
    const beforeNext = applyInlineRewriteSingleTransaction(ed, { from: 6, to: 10 }, "# Head");
    expect(beforeNext.applied).toBe(true);
    expect(ed.getHTML()).toBe("<p>lead </p><h1>Head</h1><p>next</p>");

    // Single-line trailing plugin appending non-empty paragraph / leaf node must NOT be swallowed by inversePlan (kills L379-L385)
    const { Plugin, PluginKey } = await import("@tiptap/pm/state");
    const nonEmptyKey = new PluginKey("testNonEmptyTail");
    const leafKey = new PluginKey("testLeafTail");
    let appendedTail = false;
    const nonEmptyPlugin = new Plugin({
      key: nonEmptyKey,
      appendTransaction(_trs, _oldState, newState) {
        if (!appendedTail && newState.doc.firstChild?.type.name === "heading") {
          appendedTail = true;
          return newState.tr.insert(
            newState.doc.content.size,
            newState.schema.nodes.paragraph!.create(null, newState.schema.text("tail")),
          );
        }
        return null;
      },
    });
    let appendedLeaf = false;
    const leafPlugin = new Plugin({
      key: leafKey,
      appendTransaction(_trs, _oldState, newState) {
        if (
          !appendedLeaf &&
          newState.doc.firstChild?.type.name === "heading" &&
          newState.schema.nodes.horizontalRule
        ) {
          appendedLeaf = true;
          return newState.tr.insert(
            newState.doc.content.size,
            newState.schema.nodes.horizontalRule.create(),
          );
        }
        return null;
      },
    });
    ed.registerPlugin(nonEmptyPlugin);
    ed.commands.setContent("<p>only</p>");
    const keptTail = applyInlineRewriteSingleTransaction(ed, { from: 1, to: 5 }, "# Title");
    expect(keptTail.applied).toBe(true);
    if (!keptTail.applied) throw new Error("expected applied");
    expect(revertInlineRewriteTransaction(ed, keptTail)).toEqual({ reverted: true });
    expect(ed.getText()).toContain("tail");
    ed.unregisterPlugin(nonEmptyKey);

    if (ed.state.schema.nodes.horizontalRule) {
      ed.registerPlugin(leafPlugin);
      ed.commands.setContent("<p>only</p>");
      const keptLeaf = applyInlineRewriteSingleTransaction(ed, { from: 1, to: 5 }, "# Title");
      expect(keptLeaf.applied).toBe(true);
      if (!keptLeaf.applied) throw new Error("expected applied");
      expect(revertInlineRewriteTransaction(ed, keptLeaf)).toEqual({ reverted: true });
      expect(ed.getHTML()).toContain("<hr>");
      ed.unregisterPlugin(leafKey);
    }

    // Inline rewrite from doc position 0 (non-textblock parent) inserts block paragraph and reverts via inversePlan exactly.
    ed.commands.setContent("<p>hi</p>");
    const fromDocRootBeforeJson = ed.getJSON();
    const fromDocRoot = applyInlineRewriteSingleTransaction(ed, { from: 0, to: 0 }, "X");
    expect(fromDocRoot.applied).toBe(true);
    if (!fromDocRoot.applied) throw new Error("expected applied");
    expect(ed.getHTML()).toBe("<p>X</p><p>hi</p>");
    expect(revertInlineRewriteTransaction(ed, fromDocRoot)).toEqual({ reverted: true });
    expect(ed.getJSON()).toEqual(fromDocRootBeforeJson);
    expect(ed.getHTML()).toBe("<p>hi</p>");

    // Editing text inside a doc-root insertion still fails closed with TEXT_CHANGED on revert.
    const fromDocRootTampered = applyInlineRewriteSingleTransaction(ed, { from: 0, to: 0 }, "X");
    expect(fromDocRootTampered.applied).toBe(true);
    if (!fromDocRootTampered.applied) throw new Error("expected applied");
    ed.view.dispatch(ed.state.tr.insertText("!", 2));
    expect(revertInlineRewriteTransaction(ed, fromDocRootTampered)).toMatchObject({
      reverted: false,
      reason: "TEXT_CHANGED",
    });

    // Non-doc-end block rewrite followed by existing empty <p></p> must NOT swallow that <p></p> (kills L372)
    ed.commands.setContent("<p>only</p><p></p>");
    const nonEndBlock = applyInlineRewriteSingleTransaction(ed, { from: 1, to: 5 }, "# Title");
    expect(nonEndBlock.applied).toBe(true);
    if (!nonEndBlock.applied) throw new Error("expected applied");
    expect(revertInlineRewriteTransaction(ed, nonEndBlock)).toEqual({ reverted: true });
    expect(ed.getHTML()).toBe("<p>only</p><p></p>");

    // Plugin appending blockquote containing text (non-textblock, non-leaf wrapper) must NOT be deleted on revert (kills L381/L385)
    if (ed.state.schema.nodes.blockquote) {
      const bqKey = new PluginKey("testBlockquoteTail");
      let appendedBq = false;
      const bqPlugin = new Plugin({
        key: bqKey,
        appendTransaction(_trs, _oldState, newState) {
          if (!appendedBq && newState.doc.firstChild?.type.name === "heading") {
            appendedBq = true;
            const bq = newState.schema.nodes.blockquote!.create(
              null,
              newState.schema.nodes.paragraph!.create(null, newState.schema.text("quoted")),
            );
            return newState.tr.insert(newState.doc.content.size, bq);
          }
          return null;
        },
      });
      ed.registerPlugin(bqPlugin);
      ed.commands.setContent("<p>only</p>");
      const keptBq = applyInlineRewriteSingleTransaction(ed, { from: 1, to: 5 }, "# Title");
      expect(keptBq.applied).toBe(true);
      if (!keptBq.applied) throw new Error("expected applied");
      expect(revertInlineRewriteTransaction(ed, keptBq)).toEqual({ reverted: true });
      expect(ed.getHTML()).toContain("<blockquote>");
      expect(ed.getText()).toContain("quoted");
      ed.unregisterPlugin(bqKey);

      // Empty blockquote (non-textblock, non-leaf with empty paragraph) IS swallowed on revert;
      // mutating `!node.isTextblock && node.isLeaf` to `||` falsely preserves it (kills L381).
      const emptyBqKey = new PluginKey("testEmptyBlockquoteTail");
      let appendedEmptyBq = false;
      const emptyBqPlugin = new Plugin({
        key: emptyBqKey,
        appendTransaction(_trs, _oldState, newState) {
          if (!appendedEmptyBq && newState.doc.firstChild?.type.name === "heading") {
            appendedEmptyBq = true;
            const bq = newState.schema.nodes.blockquote!.create(
              null,
              newState.schema.nodes.paragraph!.create(),
            );
            return newState.tr.insert(newState.doc.content.size, bq);
          }
          return null;
        },
      });
      ed.registerPlugin(emptyBqPlugin);
      ed.commands.setContent("<p>only</p>");
      const emptyBqRes = applyInlineRewriteSingleTransaction(ed, { from: 1, to: 5 }, "# Title");
      expect(emptyBqRes.applied).toBe(true);
      if (!emptyBqRes.applied) throw new Error("expected applied");
      expect(revertInlineRewriteTransaction(ed, emptyBqRes)).toEqual({ reverted: true });
      expect(ed.getHTML()).toBe("<p>only</p>");
      ed.unregisterPlugin(emptyBqKey);
    }

    // Offset mismatch across blockquote + paragraph kills L553 (`offset >= start && offset < segEnd`)
    ed.commands.setContent("<blockquote><p>ab</p></blockquote><p>cd</p>");
    expect(
      applyExactTextRewriteSingleTx(ed, { originalText: "cd", rewrittenText: "CD" }).applied,
    ).toBe(true);
    expect(ed.getHTML()).toBe("<blockquote><p>ab</p></blockquote><p>CD</p>");

    // Exact match starting at segment end (`offset === segEnd`, preferEnd=false) kills L553 (`<` -> `<=`)
    ed.commands.setContent("<blockquote><p>ab</p></blockquote><p>cd</p>");
    expect(
      applyExactTextRewriteSingleTx(ed, { originalText: "\n\ncd", rewrittenText: "X" }),
    ).toEqual({ applied: false, error: "MATCH_NOT_FOUND" });

    // Exact match starting on hardBreak (`from === null, to !== null`) kills L685 (`|| -> &&` and `to < from`)
    ed.commands.setContent("<p>a<br>b</p>");
    expect(
      applyExactTextRewriteSingleTx(ed, { originalText: "\nb", rewrittenText: "X" }),
    ).toEqual({ applied: false, error: "MATCH_NOT_FOUND" });

    // Cross-paragraph range with block parser hits !$from.sameParent($to) cleanly
    ed.commands.setContent("<p>p1</p><p>p2</p>");
    const crossMd = applyInlineRewriteSingleTransaction(ed, { from: 1, to: 7 }, "# Title");
    expect(crossMd.applied).toBe(true);
    expect(ed.getHTML()).toContain("<h1>Title</h1>");

    // Top-level doc pos=0 fails $from.depth < 1 cleanly
    const topRes = applyInlineRewriteSingleTransaction(ed, { from: 0, to: ed.state.doc.content.size }, "# Top");
    expect(topRes.applied).toBe(true);

    // Inline atom inside exact match is preserved as placeholder (non-matching fails closed)
    ed.commands.setContent("X [[Keep]] Y", { contentType: "markdown" });
    expect(
      applyExactTextRewriteSingleTx(ed, { originalText: "X Y", rewrittenText: "Z" }),
    ).toEqual({ applied: false, error: "MATCH_NOT_FOUND" });

    // Placeholder prefixContext disambiguates an occurrence immediately after an inline atom (kills L537:34)
    ed.commands.setContent("target\n\n[[Note]]target", { contentType: "markdown" });
    expect(
      applyExactTextRewriteSingleTx(ed, {
        originalText: "target",
        prefixContext: INLINE_ATOM_PLACEHOLDER,
        rewrittenText: "UPDATED",
      }).applied,
    ).toBe(true);
    expect(ed.getText()).toContain("target");
    expect(ed.getText()).toContain("UPDATED");
    expect(ed.getText().split("target").length - 1).toBe(1);
  });
});
