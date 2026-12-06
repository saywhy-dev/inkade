import type { DocumentId, DocumentKind, DocumentSummary, Space, SpaceId } from "@inkade/core";
import type { InkadeClient } from "@inkade/sdk";
import {
  matchesDocumentSuperFilters,
  tagMatchesFilter,
  type ParsedSuperCommandQuery,
} from "../../features/shell/super-command-parser.ts";
import { isBlankDailyDoc } from "./command-helpers.ts";
import type {
  CommandPaletteFilterChip,
  CommandPaletteSearchHit,
  CommandSearchMode,
} from "./command-palette-types.tsx";

export function detectClipUrlFromQuery(rawQuery: string): string | null {
  const match = /^https?:\/\/\S+/i.exec(rawQuery.trim());
  if (!match) return null;
  const candidate = match[0].replace(/[),.;:!?]+$/u, "");
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export async function runCommandPaletteSearch(params: {
  readonly client: InkadeClient;
  readonly searchMode: CommandSearchMode;
  readonly q: string;
  readonly spaceId: SpaceId | undefined;
  readonly kind: DocumentKind | undefined;
  readonly tag: string | undefined;
  readonly onSemanticSuccess: () => void;
  readonly onSemanticFallback: (error: unknown) => void;
}): Promise<readonly CommandPaletteSearchHit[]> {
  const commonInput = {
    q: params.q,
    spaceId: params.spaceId,
    kind: params.kind,
    tag: params.tag,
    limit: 20,
  };
  if (params.searchMode === "hybrid") {
    try {
      const res = await params.client.search.semantic({ ...commonInput, mode: "hybrid" });
      params.onSemanticSuccess();
      return res.hits.map((hit) => ({
        entityType: "document" as const,
        documentId: hit.documentId,
        nodeId: null,
        spaceId: hit.spaceId,
        kind: hit.kind,
        title: hit.title,
        snippet: hit.snippet,
        tags: hit.tags,
        score: hit.score,
        updatedAt: hit.updatedAt,
        matchSource: hit.matchSource,
      }));
    } catch (semanticErr) {
      params.onSemanticFallback(semanticErr);
    }
  } else {
    params.onSemanticSuccess();
  }
  const hits = await params.client.search.query(commonInput);
  return hits.map((hit) => ({ ...hit, matchSource: "keyword" as const }));
}

export function filterCommandRecentDocs(params: {
  readonly activeDocs: readonly DocumentSummary[];
  readonly effectiveScopeSpace: Space | null;
  readonly quickTagFilter: string | null;
  readonly parsedLive: ParsedSuperCommandQuery;
  readonly lockedSpaceSlug: string | undefined;
  readonly recentVisitTimestamps: Readonly<Record<string, number>>;
  readonly filterContext: {
    readonly spaceNameById: ReadonlyMap<SpaceId, string>;
    readonly spaceSlugById: ReadonlyMap<SpaceId, string>;
    readonly waitingDocIds: ReadonlySet<DocumentId>;
  };
}): readonly DocumentSummary[] {
  let active = params.activeDocs;
  if (params.effectiveScopeSpace) {
    active = active.filter((d) => d.spaceId === params.effectiveScopeSpace?.id);
  }
  if (params.quickTagFilter) {
    const qTag = params.quickTagFilter;
    active = active.filter((d) => d.tags.some((tag) => tagMatchesFilter(tag, qTag)));
  }
  if (!params.parsedLive.hasStructuredFilters && !params.parsedLive.textQuery) {
    const filtered =
      params.lockedSpaceSlug === "daily" ? active : active.filter((d) => !isBlankDailyDoc(d));
    return [...filtered].sort((a, b) => {
      const diff =
        (params.recentVisitTimestamps[b.id] ?? 0) - (params.recentVisitTimestamps[a.id] ?? 0);
      return diff !== 0 ? diff : b.updatedAt.localeCompare(a.updatedAt);
    });
  }
  return active.filter((d) => matchesDocumentSuperFilters(d, params.parsedLive, params.filterContext));
}

export function filterCommandSearchHits(params: {
  readonly rawHits: readonly CommandPaletteSearchHit[];
  readonly isCommandMode: boolean;
  readonly debouncedTextLength: number;
  readonly effectiveScopeSpace: Space | null;
  readonly quickTagFilter: string | null;
  readonly parsedLive: ParsedSuperCommandQuery;
  readonly docById: ReadonlyMap<DocumentId, DocumentSummary>;
  readonly waitingDocIds: ReadonlySet<DocumentId>;
  readonly spaceNameById: ReadonlyMap<SpaceId, string>;
  readonly spaceSlugById: ReadonlyMap<SpaceId, string>;
}): readonly CommandPaletteSearchHit[] {
  if (params.isCommandMode || params.debouncedTextLength === 0) return [];
  return params.rawHits.filter((hit) => {
    const doc = params.docById.get(hit.documentId);
    if (params.effectiveScopeSpace && hit.spaceId !== params.effectiveScopeSpace.id) return false;
    if (
      params.quickTagFilter &&
      !hit.tags.some((tag) => tagMatchesFilter(tag, params.quickTagFilter ?? ""))
    ) {
      return false;
    }
    if (params.parsedLive.unreadOnly && !doc?.unreadAgentUpdate) return false;
    if (params.parsedLive.waitingOnly && !params.waitingDocIds.has(hit.documentId)) return false;
    if (params.parsedLive.spaceQuery && !params.effectiveScopeSpace) {
      const sName = (params.spaceNameById.get(hit.spaceId) ?? "").toLowerCase();
      const sSlug = (params.spaceSlugById.get(hit.spaceId) ?? "").toLowerCase();
      const q = params.parsedLive.spaceQuery.toLowerCase();
      if (!sName.includes(q) && !sSlug.includes(q)) return false;
    }
    return params.parsedLive.tags.every((req) =>
      hit.tags.some((tag) => tagMatchesFilter(tag, req)),
    );
  });
}

export function buildCommandActiveFilterChips(params: {
  readonly parsedLive: ParsedSuperCommandQuery;
  readonly quickTagFilter: string | null;
  readonly resolvedSpace: Space | null;
  readonly formatters: {
    readonly tag: (tag: string) => string;
    readonly space: (space: string) => string;
    readonly kind: (kind: string) => string;
    readonly unread: string;
    readonly waiting: string;
  };
}): readonly CommandPaletteFilterChip[] {
  const { parsedLive, quickTagFilter, resolvedSpace, formatters } = params;
  const chips: CommandPaletteFilterChip[] = parsedLive.tags.map((tag) => ({
    key: `tag:${tag}`,
    label: formatters.tag(tag),
  }));
  if (quickTagFilter && !parsedLive.tags.some((tag) => tagMatchesFilter(tag, quickTagFilter))) {
    chips.push({
      key: `quick-tag:${quickTagFilter}`,
      label: formatters.tag(quickTagFilter),
    });
  }
  if (parsedLive.spaceQuery) {
    chips.push({
      key: `space:${parsedLive.spaceQuery}`,
      label: formatters.space(resolvedSpace?.name ?? parsedLive.spaceQuery),
    });
  }
  if (parsedLive.kind) {
    chips.push({
      key: `kind:${parsedLive.kind}`,
      label: formatters.kind(parsedLive.kind),
    });
  }
  if (parsedLive.unreadOnly) {
    chips.push({ key: "is:unread", label: formatters.unread });
  }
  if (parsedLive.waitingOnly) {
    chips.push({ key: "@waiting", label: formatters.waiting });
  }
  return chips;
}
