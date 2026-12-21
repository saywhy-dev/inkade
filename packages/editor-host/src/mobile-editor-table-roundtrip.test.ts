import "./test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  sanitizeSerializedMarkdown,
  type DocumentRecord,
} from "@inkade/core";
import { ArticleEditor, type ArticleEditorHandle } from "@inkade/editor/article";
import { ArticleReader } from "@inkade/editor/reader";
import React, { act, createRef } from "react";
import {
  installEditorHostDomHarness,
  type EditorHostDomHarness,
} from "./test-utils/dom-harness.ts";
import { renderWithInkadeI18n } from "./test-utils/render-with-i18n.tsx";

function buildArticleDoc(markdown: string, version = 1): DocumentRecord {
  return {
    id: asDocumentId("doc_mobile_r11"),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_research"),
    kind: "article",
    visibility: "user",
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    title: "Mobile Table R11",
    icon: null,
    docStatus: null,
    slug: "mobile-table-r11",
    dailyDate: null,
    contentMarkdown: markdown,
    contentText: markdown,
    excerpt: "Table R11",
    tags: [],
    sourceUrl: null,
    sourceMeta: null,
    properties: {},
    pinned: false,
    trashedAt: null,
    trashGeneration: null,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    version,
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
  };
}

describe("editor-host mobile ArticleEditor & ArticleReader R11 table parity", () => {
  let harness: EditorHostDomHarness;

  beforeEach(() => {
    harness = installEditorHostDomHarness();
  });

  afterEach(() => {
    harness.cleanup();
  });

  test("flushes well-formed tables idempotently via ArticleEditor handle and renders <br> safely in ArticleReader", async () => {
    const initial = [
      "| Expr | Code | Tag | Lines | Pipe |",
      "| --- | --- | --- | --- | --- |",
      "| a < b && c > d | `x &amp; y` | <T> <script>alert(1)</script> | 1<BR>2<br/>3 | p\\|q |",
    ].join("\n");

    const ref1 = createRef<ArticleEditorHandle>();
    const editor1 = await renderWithInkadeI18n(
      React.createElement(ArticleEditor, {
        borderless: true,
        defaultShowToolbar: false,
        document: buildArticleDoc(initial, 1),
        editorSessionKey: "doc_mobile_r11_1",
        hideTopChrome: true,
        ref: ref1,
        showToolbar: false,
        stripDuplicateTitle: true,
        suppressInnerSepiaBox: true,
        theme: "light",
      }),
    );
    let flushed1 = "";
    await act(async () => {
      flushed1 = ref1.current?.flushMarkdown() ?? "";
      await Promise.resolve();
    });
    await editor1.unmount();

    expect(flushed1).toContain("a < b && c > d");
    expect(flushed1).toContain("`x &amp; y`");
    expect(flushed1).toContain("&lt;T&gt; &lt;script&gt;alert(1)&lt;/script&gt;");
    expect(flushed1).toContain("1<br>2<br>3");
    expect(flushed1).toContain("p\\|q");
    expect(flushed1).not.toContain("<script>");
    expect(flushed1).not.toContain("&amp;lt;");

    // Second save fixed point through the exact same mobile ArticleEditor mount path.
    const ref2 = createRef<ArticleEditorHandle>();
    const editor2 = await renderWithInkadeI18n(
      React.createElement(ArticleEditor, {
        borderless: true,
        defaultShowToolbar: false,
        document: buildArticleDoc(flushed1, 2),
        editorSessionKey: "doc_mobile_r11_2",
        hideTopChrome: true,
        ref: ref2,
        showToolbar: false,
        stripDuplicateTitle: true,
        suppressInnerSepiaBox: true,
        theme: "light",
      }),
    );
    let flushed2 = "";
    await act(async () => {
      flushed2 = ref2.current?.flushMarkdown() ?? "";
      await Promise.resolve();
    });
    await editor2.unmount();
    expect(flushed2).toBe(flushed1);

    // ArticleReader (mobile read stage) renders genuine <br> with zero XSS execution.
    const reader = await renderWithInkadeI18n(
      React.createElement(ArticleReader, {
        document: buildArticleDoc(flushed1, 2),
        enableKeyboardNav: false,
        hideMarginaliaSurface: true,
        hideTitleHeader: true,
        hideTypographyControl: true,
        showMarginaliaRail: false,
        showToc: false,
        suppressInnerSepiaBox: true,
        theme: "light",
      }),
    );
    try {
      const html = reader.container.innerHTML;
      expect(html).toContain("<table");
      expect(html).toMatch(/1<br\s*\/?>\s*2<br\s*\/?>\s*3/);
      expect(html).not.toContain("<script");
      expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    } finally {
      await reader.unmount();
    }
  });

  test("preserves malformed and tail-ragged tables verbatim across mobile ArticleEditor flush and ArticleReader", async () => {
    const raggedCases = [
      "| # | Alpha |\n| --- | --- | --- |\n| 1 | a |",
      "| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 |",
      "| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 | 5 |",
      "| a\\|b | c &amp; d |\n| --- |\n| <script>evil()</script> | 1<BR>2 |",
    ];

    for (let i = 0; i < raggedCases.length; i += 1) {
      const source = raggedCases[i]!;
      const ref = createRef<ArticleEditorHandle>();
      const renderedEditor = await renderWithInkadeI18n(
        React.createElement(ArticleEditor, {
          borderless: true,
          defaultShowToolbar: false,
          document: buildArticleDoc(source, i + 1),
          editorSessionKey: `doc_mobile_ragged_${i}`,
          hideTopChrome: true,
          ref,
          showToolbar: false,
          stripDuplicateTitle: true,
          suppressInnerSepiaBox: true,
          theme: "light",
        }),
      );
      let flushed = "";
      await act(async () => {
        flushed = ref.current?.flushMarkdown() ?? "";
        await Promise.resolve();
      });
      await renderedEditor.unmount();

      expect(flushed.trimEnd()).toBe(source);
      expect(sanitizeSerializedMarkdown(flushed)).toBe(flushed);

      // Re-open the flushed output in a second mobile ArticleEditor mount and confirm idempotence.
      const ref2 = createRef<ArticleEditorHandle>();
      const renderedEditor2 = await renderWithInkadeI18n(
        React.createElement(ArticleEditor, {
          borderless: true,
          defaultShowToolbar: false,
          document: buildArticleDoc(flushed, i + 2),
          editorSessionKey: `doc_mobile_ragged_${i}_r2`,
          hideTopChrome: true,
          ref: ref2,
          showToolbar: false,
          stripDuplicateTitle: true,
          suppressInnerSepiaBox: true,
          theme: "light",
        }),
      );
      let flushed2 = "";
      await act(async () => {
        flushed2 = ref2.current?.flushMarkdown() ?? "";
        await Promise.resolve();
      });
      await renderedEditor2.unmount();
      expect(flushed2).toBe(flushed);

      const reader = await renderWithInkadeI18n(
        React.createElement(ArticleReader, {
          document: buildArticleDoc(source, i + 1),
          enableKeyboardNav: false,
          hideMarginaliaSurface: true,
          hideTitleHeader: true,
          hideTypographyControl: true,
          showMarginaliaRail: false,
          showToc: false,
          suppressInnerSepiaBox: true,
          theme: "light",
        }),
      );
      try {
        const html = reader.container.innerHTML;
        expect(html).toContain('data-type="inkadeRaggedTable"');
        expect(html).not.toContain("<h1");
        expect(html).not.toContain("<script");
      } finally {
        await reader.unmount();
      }
    }
  });
});
