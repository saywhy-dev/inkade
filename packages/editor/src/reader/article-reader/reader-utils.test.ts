import { describe, expect, it } from "bun:test";
import { type SelectionAnchor } from "@inkade/core";
import { t } from "@inkade/i18n";
import {
  buildDocsByKeyIndex,
  formatReaderBlockquoteExcerpt,
  formatWikilinkRef,
  getDocumentKindLabels,
  lookupDocByKey,
  parseInternalDocHref,
} from "./reader-utils.ts";

describe("reader reference utilities", () => {
  it("parses both web and deep-link doc hrefs while rejecting new/foreign routes", () => {
    expect(parseInternalDocHref("/docs/doc_alpha")).toBe("doc_alpha");
    expect(parseInternalDocHref("inkade://doc/doc_beta?tab=1")).toBe("doc_beta");
    expect(parseInternalDocHref("/docs/doc%20alpha")).toBe("doc alpha");
    for (const href of [undefined, "", "/docs/new", "inkade://doc/new", "/spaces/spc_1", "https://x/docs/doc_a"]) {
      expect(parseInternalDocHref(href)).toBeNull();
    }
  });

  it("indexes docs by id, slug, and title with case-insensitive lookup", () => {
    const doc = { id: "doc_alpha", slug: "alpha-notes", title: "Alpha Notes" };
    const index = buildDocsByKeyIndex([doc]);
    for (const key of ["doc_alpha", "DOC_ALPHA", "alpha-notes", "Alpha Notes", "  alpha notes  "]) {
      expect(lookupDocByKey(index, key)).toBe(doc);
    }
    expect(lookupDocByKey(index, "missing")).toBeUndefined();
    expect(lookupDocByKey(undefined, "doc_alpha")).toBeUndefined();
  });

  it("formats wikilink references with and without heading anchors", () => {
    expect(formatWikilinkRef("Alpha")).toBe("[[Alpha]]");
    expect(formatWikilinkRef("Alpha", "intro")).toBe("[[Alpha#intro]]");
  });

  it("renders inline and footer blockquote citation styles from the same anchor", () => {
    const anchor: SelectionAnchor = { quote: "key line", headingSlug: "intro", startOffset: 3, endOffset: 11 };
    expect(formatReaderBlockquoteExcerpt("Alpha", anchor, "inline")).toBe(
      "> key line ([[Alpha#intro]])",
    );
    expect(formatReaderBlockquoteExcerpt("Alpha", anchor, "footer")).toBe(
      "> key line\n\n— [[Alpha#intro]]",
    );
  });

  it("uses i18n catalog labels for all three document kinds", () => {
    expect(getDocumentKindLabels(t)).toEqual({
      outline: t("common.kindOutline"),
      article: t("common.kindArticle"),
      clip: t("common.kindClip"),
    });
  });
});
