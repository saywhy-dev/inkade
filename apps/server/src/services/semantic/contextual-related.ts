import {
  cleanDisplaySnippet,
  SEMANTIC_SEARCH_MODES,
  type ContextualRelatedHit,
  type ContextualRelatedResponse,
  type ParsedContextualRelatedInput,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import { deduplicateChunksToEntityHits } from "./search-exec.ts";
import type { ChunkSearchHit, SearchChunksInput } from "./types.ts";

const CONTEXTUAL_STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "have", "will", "into",
  "about", "your", "their", "what", "when", "where", "which", "while", "then",
  "http", "https", "www", "com", "org", "true", "false", "null", "undefined",
]);

function extractDistinctiveContextualTerms(seed: string, maxTerms: number): string[] {
  const cleaned = seed
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[`#*>\[\]()_~]/g, " ");
  const freq = new Map<string, { raw: string; count: number; weight: number }>();

  for (const token of cleaned.match(/[A-Za-z][A-Za-z0-9_-]{3,40}/g) ?? []) {
    const key = token.toLowerCase();
    if (CONTEXTUAL_STOP_WORDS.has(key)) continue;
    const isSpecificIdentifier = /[A-Z].*[A-Z]|\d|[_-]/.test(token);
    const weight = (isSpecificIdentifier ? 3 : 1) + Math.min(token.length, 16) / 8;
    const cur = freq.get(key);
    if (cur) cur.count += 1;
    else freq.set(key, { raw: token, count: 1, weight });
  }

  for (const run of cleaned.match(/[\u4e00-\u9fff]{2,12}/g) ?? []) {
    const token = run.length > 6 ? run.slice(0, 6) : run;
    const cur = freq.get(token);
    if (cur) cur.count += 1;
    else freq.set(token, { raw: token, count: 1, weight: 1 + token.length / 6 });
  }

  return [...freq.values()]
    .sort((a, b) => b.weight * Math.log2(b.count + 1) - a.weight * Math.log2(a.count + 1))
    .slice(0, maxTerms)
    .map((entry) => entry.raw);
}

export async function findContextualRelatedOp(params: {
  readonly principal: Principal;
  readonly input: ParsedContextualRelatedInput;
  readonly searchChunks: (
    principal: Principal,
    input: SearchChunksInput,
  ) => Promise<readonly ChunkSearchHit[]>;
}): Promise<ContextualRelatedResponse> {
  const { principal, input, searchChunks } = params;
  const cleanText = input.text.trim();
  if (cleanText.length < 10) return { hits: [] };

  const querySeed = [
    input.title?.trim() ?? "",
    cleanText.length > 800
      ? `${cleanText.slice(0, 360)} ${cleanText.slice(-360)}`
      : cleanText,
  ]
    .filter(Boolean)
    .join(" ")
    .slice(0, 480);

  const excludedIds = new Set<string>([
    ...(input.excludeDocumentId ? [input.excludeDocumentId] : []),
    ...(input.excludeLinkedIds ?? []),
  ]);

  const chunkHits = await searchChunks(principal, {
    q: querySeed,
    entityType: CORE_ENTITY_TYPES.byKey.Document,
    mode: SEMANTIC_SEARCH_MODES.byKey.Hybrid,
    limit: 24,
  });

  const byDocId = new Map<string, ContextualRelatedHit>();
  const recordHits = (hits: readonly ReturnType<typeof deduplicateChunksToEntityHits>[number][]) => {
    for (const hit of hits) {
      if (!hit.documentId || excludedIds.has(hit.documentId)) continue;
      if (hit.score < input.minScore) continue;
      const existing = byDocId.get(hit.documentId);
      if (existing && existing.score >= hit.score) continue;
      const excerpt =
        cleanDisplaySnippet(hit.snippet, {
          title: hit.title,
          headingPath: hit.headingPath,
          maxLength: 180,
        }) || hit.title;
      byDocId.set(hit.documentId, {
        documentId: hit.documentId,
        title: hit.title,
        spaceId: hit.spaceId,
        kind: hit.kind ?? "article",
        matchedExcerpt: excerpt,
        matchReason:
          hit.matchSource === SEMANTIC_SEARCH_MODES.byKey.Semantic
            ? "semantic"
            : hit.matchSource === SEMANTIC_SEARCH_MODES.byKey.Keyword
              ? "keyword"
              : (hit.semanticScore ?? 0) >= (hit.keywordScore ?? 0)
                ? "semantic"
                : "keyword",
        score: hit.score,
        updatedAt: hit.updatedAt,
      });
    }
  };

  recordHits(deduplicateChunksToEntityHits(chunkHits, 12));

  if (byDocId.size < input.limit) {
    for (const term of extractDistinctiveContextualTerms(querySeed, 5)) {
      if (byDocId.size >= input.limit * 2) break;
      const termChunks = await searchChunks(principal, {
        q: term,
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        mode: SEMANTIC_SEARCH_MODES.byKey.Keyword,
        limit: 8,
      });
      recordHits(deduplicateChunksToEntityHits(termChunks, 6));
    }
  }

  return {
    hits: [...byDocId.values()].sort((a, b) => b.score - a.score).slice(0, input.limit),
  };
}
