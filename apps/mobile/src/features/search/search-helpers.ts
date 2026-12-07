import {
  asDocumentId,
  isSystemInternalDocument,
  stripLeadingDuplicateExcerptTitle,
  type DocumentId,
  type DocumentKind,
  type DocumentSummary,
  type SpaceId,
} from "@inkade/core";
import type { MobileOfflineSearchResult } from "../../storage/sync-sqlite-store.ts";

export type SearchKindFilter = "all" | DocumentKind;

export interface MobileSearchResultItem {
  readonly id: DocumentId;
  readonly title: string;
  readonly kind: DocumentKind;
  readonly excerpt: string;
  readonly snippetMarkdown: string;
  readonly spaceId: SpaceId | null;
  readonly tags: readonly string[];
  readonly updatedAt: string | null;
  readonly source: "local" | "remote" | "both";
  readonly score: number;
}

export interface MergeSearchResultsInput {
  readonly localHits: readonly MobileOfflineSearchResult[];
  readonly remoteDocs: readonly DocumentSummary[];
  readonly query: string;
  readonly kindFilter?: SearchKindFilter | undefined;
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractQueryTerms(query: string): readonly string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const rawTerm of query.trim().split(/\s+/)) {
    const clean = rawTerm.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(clean);
  }
  return terms.sort((a, b) => b.length - a.length);
}

/**
 * Extracts and normalizes an incoming `?q=` search query route parameter from Expo Router.
 */
export function parseSearchQueryParam(raw: string | readonly string[] | undefined): string {
  const first = typeof raw === "string" ? raw : raw?.[0];
  return typeof first === "string" ? first.trim() : "";
}

/**
 * Highlights query matches inside a plain-text excerpt using Inkade `==mark==` inline syntax
 * so `NativeInlineMarkdown` renders crisp native highlights without HTML injection.
 */
export function highlightQueryInSnippet(text: string, query: string): string {
  const cleanText = text.replace(/\s+/g, " ").trim();
  if (!cleanText) return "";
  const terms = extractQueryTerms(query);
  if (terms.length === 0) return cleanText;

  const escapedPattern = terms.map(escapeRegExp).join("|");
  const matcher = new RegExp(`(${escapedPattern})`, "gi");
  return cleanText.replace(matcher, (match) => `==${match}==`);
}

/**
 * Merges 0ms local SQLite FTS5 results with live online `DocumentSummary` results,
 * deduplicating by `DocumentId`, enriching metadata on overlap, excluding system/trashed docs,
 * and applying the optional `DocumentKind` filter.
 */
export function mergeSearchResults({
  localHits,
  remoteDocs,
  query,
  kindFilter = "all",
}: MergeSearchResultsInput): readonly MobileSearchResultItem[] {
  const remoteById = new Map<DocumentId, DocumentSummary>();
  const eligibleRemoteDocs: DocumentSummary[] = [];

  for (const doc of remoteDocs) {
    if (isSystemInternalDocument(doc)) continue;
    if (typeof doc.trashedAt === "string" && doc.trashedAt.length > 0) continue;
    remoteById.set(doc.id, doc);
    eligibleRemoteDocs.push(doc);
  }

  const seenIds = new Set<DocumentId>();
  const merged: MobileSearchResultItem[] = [];

  for (const hit of localHits) {
    const docId = asDocumentId(hit.id);
    if (seenIds.has(docId)) continue;
    seenIds.add(docId);

    const remote = remoteById.get(docId);
    const kind = remote?.kind ?? hit.kind;
    if (kindFilter !== "all" && kind !== kindFilter) {
      continue;
    }

    const title = (remote?.title || hit.title).trim();
    const rawExcerpt = (hit.excerpt || remote?.excerpt || "").trim();
    const cleanedExcerpt = stripLeadingDuplicateExcerptTitle(rawExcerpt, title);
    const tags = remote && remote.tags.length > 0 ? remote.tags : hit.tags;

    merged.push({
      id: docId,
      title,
      kind,
      excerpt: cleanedExcerpt,
      snippetMarkdown: highlightQueryInSnippet(cleanedExcerpt, query),
      spaceId: remote?.spaceId ?? hit.spaceId,
      tags,
      updatedAt: remote?.updatedAt ?? hit.updatedAt,
      source: remote ? "both" : "local",
      score: hit.score,
    });
  }

  for (const doc of eligibleRemoteDocs) {
    if (seenIds.has(doc.id)) continue;
    seenIds.add(doc.id);
    if (kindFilter !== "all" && doc.kind !== kindFilter) {
      continue;
    }
    const title = doc.title.trim();
    const rawExcerpt = (doc.excerpt || "").trim();
    const cleanedExcerpt = stripLeadingDuplicateExcerptTitle(rawExcerpt, title);
    merged.push({
      id: doc.id,
      title,
      kind: doc.kind,
      excerpt: cleanedExcerpt,
      snippetMarkdown: highlightQueryInSnippet(cleanedExcerpt, query),
      spaceId: doc.spaceId,
      tags: doc.tags,
      updatedAt: doc.updatedAt,
      source: "remote",
      score: 0,
    });
  }

  return merged;
}
