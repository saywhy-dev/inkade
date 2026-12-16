import {
  normalizeTagKey,
  type DocumentId,
  type DocumentKind,
  type DocumentSummary,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { isLikelyNetworkError, type InkadeClient } from "@inkade/sdk";
import { readReplicaDocuments } from "@inkade/sdk/react";
import type { LocalReplicaStore, SyncSearchIndex } from "@inkade/sync-engine";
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

function assertNotAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return;
  if (signal.reason instanceof Error) throw signal.reason;
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  throw error;
}

function isAbortError(error: unknown, signal: AbortSignal | undefined): boolean {
  if (signal?.aborted) return true;
  return typeof error === "object" && error !== null && Reflect.get(error, "name") === "AbortError";
}

async function runOfflineLocalPaletteSearch(params: {
  readonly q: string;
  readonly spaceId: SpaceId | undefined;
  readonly kind: DocumentKind | undefined;
  readonly tag: string | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly localSearchIndex?: SyncSearchIndex | null | undefined;
  readonly replicaStore?: LocalReplicaStore | null | undefined;
}): Promise<readonly CommandPaletteSearchHit[]> {
  assertNotAborted(params.signal);
  const hitsById = new Map<DocumentId, CommandPaletteSearchHit>();
  const normalizedTag = params.tag ? normalizeTagKey(params.tag) : null;

  if (params.localSearchIndex) {
    try {
      const localHits = await params.localSearchIndex.search(params.q, {
        ...(params.spaceId !== undefined ? { spaceIds: [params.spaceId] } : {}),
        ...(params.signal ? { signal: params.signal } : {}),
        limit: 30,
      });
      assertNotAborted(params.signal);
      for (const hit of localHits) {
        let docSummary: DocumentSummary | null = null;
        if (params.replicaStore) {
          const entity = await params.replicaStore.getEntity<DocumentSummary>("document", hit.id);
          if (entity?.data && typeof entity.data.kind === "string") {
            docSummary = entity.data;
          }
        }
        const kind = docSummary?.kind ?? "article";
        const tags = docSummary?.tags ?? [];
        if (docSummary?.trashedAt) continue;
        if (params.kind !== undefined && kind !== params.kind) continue;
        if (
          normalizedTag !== null &&
          !tags.some((t) => normalizeTagKey(t) === normalizedTag)
        ) {
          continue;
        }
        hitsById.set(hit.id, {
          entityType: "document",
          entityId: hit.id,
          documentId: hit.id,
          nodeId: null,
          spaceId: hit.spaceId,
          kind,
          title: docSummary?.title ?? "",
          snippet: docSummary?.excerpt ?? "",
          tags,
          score: hit.score,
          updatedAt: docSummary?.updatedAt ?? hit.updatedAt,
          matchSource: "keyword",
        });
      }
    } catch (err) {
      if (isAbortError(err, params.signal)) throw err;
      // Fall through to replica substring scan below.
    }
  }

  if (params.replicaStore && hitsById.size < 20) {
    assertNotAborted(params.signal);
    const replicaMatches = await readReplicaDocuments(params.replicaStore, {
      q: params.q,
      ...(params.spaceId !== undefined ? { spaceId: params.spaceId } : {}),
      ...(params.kind !== undefined ? { kind: params.kind } : {}),
      ...(params.tag !== undefined ? { tag: params.tag } : {}),
      limit: 20,
    });
    assertNotAborted(params.signal);
    for (const doc of replicaMatches) {
      if (hitsById.has(doc.id)) continue;
      hitsById.set(doc.id, {
        entityType: "document",
        entityId: doc.id,
        documentId: doc.id,
        nodeId: null,
        spaceId: doc.spaceId,
        kind: doc.kind,
        title: doc.title,
        snippet: doc.excerpt,
        tags: doc.tags,
        score: 0.5,
        updatedAt: doc.updatedAt,
        matchSource: "keyword",
      });
    }
  }

  return [...hitsById.values()].slice(0, 20);
}

export interface CommandPaletteSearchOutcome {
  readonly hits: readonly CommandPaletteSearchHit[];
  readonly semanticFallbackError: unknown;
}

export async function runCommandPaletteSearch(params: {
  readonly client: InkadeClient;
  readonly searchMode: CommandSearchMode;
  readonly q: string;
  readonly spaceId: SpaceId | undefined;
  readonly kind: DocumentKind | undefined;
  readonly tag: string | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly isOffline?: boolean | undefined;
  readonly localSearchIndex?: SyncSearchIndex | null | undefined;
  readonly replicaStore?: LocalReplicaStore | null | undefined;
}): Promise<CommandPaletteSearchOutcome> {
  const hasLocalFallback = Boolean(params.localSearchIndex || params.replicaStore);
  const offlineNow =
    params.isOffline === true ||
    (typeof navigator !== "undefined" && navigator.onLine === false);
  assertNotAborted(params.signal);

  if (offlineNow && hasLocalFallback) {
    return {
      hits: await runOfflineLocalPaletteSearch(params),
      semanticFallbackError: null,
    };
  }

  const commonInput = {
    q: params.q,
    spaceId: params.spaceId,
    kind: params.kind,
    tag: params.tag,
    limit: 20,
  };
  let semanticFallbackError: unknown = null;
  if (params.searchMode === "hybrid") {
    try {
      const res = await params.client.search.semantic(
        { ...commonInput, mode: "hybrid" },
        params.signal ? { signal: params.signal } : undefined,
      );
      assertNotAborted(params.signal);
      return {
        hits: res.hits.map((hit) => ({
          entityType: hit.entityType,
          entityId: hit.entityId,
          documentId: hit.documentId ?? null,
          nodeId: hit.nodeId ?? null,
          ...(hit.projectId !== undefined ? { projectId: hit.projectId } : {}),
          spaceId: hit.spaceId,
          kind: hit.kind ?? null,
          title: hit.title,
          snippet: hit.snippet,
          tags: hit.tags,
          score: hit.score,
          updatedAt: hit.updatedAt,
          matchSource: hit.matchSource,
        })),
        semanticFallbackError: null,
      };
    } catch (semanticErr) {
      if (isAbortError(semanticErr, params.signal)) throw semanticErr;
      if (hasLocalFallback && isLikelyNetworkError(semanticErr)) {
        return {
          hits: await runOfflineLocalPaletteSearch(params),
          semanticFallbackError: null,
        };
      }
      semanticFallbackError = semanticErr;
    }
  }
  try {
    const hits = await params.client.search.query(
      commonInput,
      params.signal ? { signal: params.signal } : undefined,
    );
    assertNotAborted(params.signal);
    return {
      hits: hits.map((hit) => ({ ...hit, matchSource: "keyword" as const })),
      semanticFallbackError,
    };
  } catch (keywordErr) {
    if (isAbortError(keywordErr, params.signal)) throw keywordErr;
    if (hasLocalFallback && isLikelyNetworkError(keywordErr)) {
      return {
        hits: await runOfflineLocalPaletteSearch(params),
        semanticFallbackError,
      };
    }
    throw keywordErr;
  }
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
    const doc = hit.documentId ? params.docById.get(hit.documentId) : undefined;
    if (params.effectiveScopeSpace && hit.spaceId !== params.effectiveScopeSpace.id) return false;
    if (
      params.quickTagFilter &&
      !hit.tags.some((tag) => tagMatchesFilter(tag, params.quickTagFilter ?? ""))
    ) {
      return false;
    }
    if (params.parsedLive.unreadOnly && !doc?.unreadAgentUpdate) return false;
    if (params.parsedLive.waitingOnly && (!hit.documentId || !params.waitingDocIds.has(hit.documentId))) return false;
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
