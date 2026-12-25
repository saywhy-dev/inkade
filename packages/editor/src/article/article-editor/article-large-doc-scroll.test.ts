import { afterEach, describe, expect, test } from "bun:test";
import postcss from "postcss";
import { asDocumentId } from "@inkade/core";
import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import {
  installEditorDomEnv,
  type EditorDomEnv,
} from "../../test-utils/dom-env.ts";
import { ArticleEditor } from "../ArticleEditor.tsx";
import {
  isLargeArticleDocument,
  LARGE_ARTICLE_DOC_CHAR_THRESHOLD,
} from "./useArticleEditorInstance.ts";

let activeEnv: EditorDomEnv | null = null;

describe("ArticleEditor large document scroll containment (F-P2-06)", () => {
  afterEach(() => {
    activeEnv?.cleanup();
    activeEnv = null;
  });
  test("prose.css applies content-visibility and contain-intrinsic-block-size to large-doc direct children", async () => {
    const proseCssUrl = new URL(
      "../../../../ui/src/theme/prose.css",
      import.meta.url,
    );
    const rootAst = postcss.parse(await Bun.file(proseCssUrl).text());
    let foundEditorRule = false;
    let foundHeavyBlockRule = false;
    let foundReaderSelector = false;
    rootAst.walkRules((rule) => {
      if (
        rule.selector.includes('.inkade-prose-host[data-large-doc="true"] .ProseMirror.inkade-prose >') &&
        rule.selector.includes(":not(.ProseMirror-selectednode)")
      ) {
        const decls = new Map<string, string>();
        rule.walkDecls((decl) => {
          decls.set(decl.prop, decl.value);
        });
        if (decls.get("content-visibility") === "auto") {
          expect(decls.get("contain-intrinsic-block-size")).toBe("auto 3rem");
          foundEditorRule = true;
        } else if (rule.selector.includes(".react-renderer, .tableWrapper, pre, table")) {
          expect(decls.get("contain-intrinsic-block-size")).toBe("auto 12rem");
          foundHeavyBlockRule = true;
        }
      }
      if (rule.selector.includes('.inkade-prose[data-large-doc="true"] >')) {
        foundReaderSelector = true;
      }
    });
    expect(foundEditorRule).toBe(true);
    expect(foundHeavyBlockRule).toBe(true);
    expect(foundReaderSelector).toBe(true);
  });

  test("toggles data-large-doc on .inkade-prose-host across the 20,000-character threshold", async () => {
    expect(isLargeArticleDocument(LARGE_ARTICLE_DOC_CHAR_THRESHOLD)).toBe(false);
    expect(isLargeArticleDocument(LARGE_ARTICLE_DOC_CHAR_THRESHOLD + 1)).toBe(true);

    initInkadeI18n("en-US");
    activeEnv = installEditorDomEnv({
      html: "<!doctype html><html><body><div id='large-doc-root'></div></body></html>",
      locale: "en-US",
    });
    const container = activeEnv.document.getElementById("large-doc-root")!;
    const root = createRoot(container);
    const smallBody = "Short paragraph.\n\n".repeat(10);
    const largeBody = "Long paragraph content line for scroll test.\n\n".repeat(520);
    expect(largeBody.length).toBeGreaterThan(LARGE_ARTICLE_DOC_CHAR_THRESHOLD);

    try {
      await act(async () => {
        root.render(
          React.createElement(InkadeI18nProvider, {
            locale: "en-US",
            children: React.createElement(ArticleEditor, {
              document: {
                id: asDocumentId("doc_large_small"),
                title: "Small Doc",
                version: 1,
                kind: "article",
                contentMarkdown: smallBody,
              },
            }),
          }),
        );
        await Promise.resolve();
      });

      const smallHost = container.querySelector<HTMLElement>(".inkade-prose-host");
      expect(smallHost).not.toBeNull();
      expect(smallHost?.getAttribute("data-large-doc")).toBeNull();

      await act(async () => {
        root.render(
          React.createElement(InkadeI18nProvider, {
            locale: "en-US",
            children: React.createElement(ArticleEditor, {
              document: {
                id: asDocumentId("doc_large_65k"),
                title: "Large Doc",
                version: 1,
                kind: "article",
                contentMarkdown: largeBody,
              },
            }),
          }),
        );
        await Promise.resolve();
      });

      const largeHost = container.querySelector<HTMLElement>(".inkade-prose-host");
      expect(largeHost).not.toBeNull();
      expect(largeHost?.getAttribute("data-large-doc")).toBe("true");
    } finally {
      act(() => {
        root.unmount();
      });
    }
  });
});
