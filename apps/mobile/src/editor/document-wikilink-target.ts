import { formatDocumentWikilinkTarget } from "@inkade/core";

export interface MobileWikilinkTargetDoc {
  readonly title?: string | null | undefined;
  readonly slug: string;
  readonly excerpt?: string | null | undefined;
  readonly contentText?: string | null | undefined;
}

/** `#` starts a heading anchor and `]]` terminates a wikilink, so both break a raw title link. */
const WIKILINK_GRAMMAR_BREAKERS = /#|\]\]/;

/**
 * Formats the `[[wikilink]]` text the mobile editor inserts for a document.
 *
 * Always routes through `@inkade/core` `formatDocumentWikilinkTarget` (the SSOT shared with Web,
 * the composer and the server) instead of concatenating the display title, so untitled drafts
 * emit the resolvable `[[slug|Title]]` form and titles containing `|` keep their display text
 * instead of being parsed as an alias.
 *
 * A title containing `#` or `]]` cannot be emitted verbatim: `#` is the heading-anchor separator
 * and the canonical helper's `]]` → `] ]` escape no longer matches the document. Such titles use
 * the same `[[slug|Display Title]]` alias form with a grammar-legal target (the slug).
 */
export function formatMobileWikilinkTarget(
  doc: MobileWikilinkTargetDoc,
  untitledLabel: string,
): string {
  const title = doc.title?.trim() ?? "";
  if (!WIKILINK_GRAMMAR_BREAKERS.test(title)) {
    return formatDocumentWikilinkTarget(doc, untitledLabel);
  }

  const target = doc.slug.trim().replace(/[|\]]+/g, "-");
  if (target.length === 0) {
    return formatDocumentWikilinkTarget(doc, untitledLabel);
  }
  const alias = title.replace(/\|/g, " ").replace(/\]\]/g, "] ]").trim() || untitledLabel;
  return `[[${target}|${alias}]]`;
}
