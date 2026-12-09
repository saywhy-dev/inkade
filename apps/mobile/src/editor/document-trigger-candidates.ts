import {
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentSummary,
} from "@inkade/core";

/** Minimal shape of a local FTS5 hit needed to build a `[[wikilink]]` candidate. */
export interface MobileDocTriggerHit {
  readonly id: string;
  readonly title: string;
  readonly excerpt: string;
  readonly slug?: string | undefined;
}

/**
 * A document the `[[wikilink]]` trigger sheet can insert.
 *
 * `title` stays the raw document title (empty for untitled drafts) so
 * `formatDocumentWikilinkTarget` can choose the canonical `[[Title]]` vs `[[slug|Title]]` form;
 * `displayTitle` is only what the row renders.
 */
export interface MobileDocCandidate {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly displayTitle: string;
  readonly subtitle: string;
}

const MAX_DOC_CANDIDATES = 24;

function toCandidate(doc: {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly excerpt: string;
}, untitledLabel: string): MobileDocCandidate {
  const title = doc.title.trim();
  return {
    id: doc.id,
    slug: doc.slug.trim(),
    title,
    displayTitle: resolveDocumentDisplayTitle(
      { title, excerpt: doc.excerpt },
      untitledLabel,
    ),
    subtitle: doc.excerpt.trim(),
  };
}

/**
 * Builds the `[[wikilink]]` picker candidates from local FTS5 hits (query matches, ranked) and the
 * full workspace document pool, skipping the open document and trashed documents.
 */
export function buildDocCandidates(
  currentDocumentId: DocumentId,
  offlineHits: readonly MobileDocTriggerHit[],
  workspaceDocs: readonly DocumentSummary[],
  query: string,
  untitledLabel: string,
): readonly MobileDocCandidate[] {
  const docsById = new Map<string, DocumentSummary>(workspaceDocs.map((doc) => [doc.id, doc]));
  const seen = new Set<string>();
  const out: MobileDocCandidate[] = [];
  const lowered = query.trim().toLowerCase();

  for (const hit of offlineHits) {
    if (hit.id === currentDocumentId || seen.has(hit.id)) continue;
    seen.add(hit.id);
    const doc = docsById.get(hit.id);
    out.push(
      toCandidate(
        {
          id: hit.id,
          slug: hit.slug?.trim() || doc?.slug.trim() || hit.id,
          title: hit.title.trim() || doc?.title || "",
          excerpt: hit.excerpt.trim() || doc?.excerpt || "",
        },
        untitledLabel,
      ),
    );
  }

  for (const doc of workspaceDocs) {
    if (doc.trashedAt !== null || doc.id === currentDocumentId || seen.has(doc.id)) continue;
    const displayTitle = resolveDocumentDisplayTitle(doc, untitledLabel);
    const matchesQuery =
      !lowered ||
      displayTitle.toLowerCase().includes(lowered) ||
      doc.slug.toLowerCase().includes(lowered) ||
      doc.tags.some((tag) => tag.toLowerCase().includes(lowered));
    if (!matchesQuery) continue;
    seen.add(doc.id);
    out.push(toCandidate(doc, untitledLabel));
    if (out.length >= MAX_DOC_CANDIDATES) break;
  }
  return out;
}
