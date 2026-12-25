import {
  asDocumentId,
  asOutlineNodeId,
  sha256Hex,
  todayLocalDateString,
  type DocumentId,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useEffect, useRef } from "react";
import { appendClipToDaily, createClipperSdkClient } from "../../core/connection.ts";
import { withOfflineFallback } from "../../core/offline-fallback.ts";
import { enqueueOfflineActionViaBackground } from "../../core/offline-queue.ts";
import { resolveWebAppDocUrl } from "../../shared/storage/settings.ts";
import type { ClipperSettings } from "../../shared/storage/types.ts";
import { formatLocalizedClipperError } from "../../shared/error-format.ts";
import { statusError, statusSuccess } from "../shared/clipper-ui-helpers.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import {
  useSidePanelStore,
  type RelatedHitItem,
  type RelatedScope,
} from "../stores/sidepanel-store.ts";
import { SEMANTIC_SEARCH_MODES } from "@inkade/core/pure";

export function deriveDefaultRelatedQuery(input: {
  readonly relatedScope: RelatedScope;
  readonly selectionQuote?: string | undefined;
  readonly extractedTitle?: string | undefined;
  readonly activeTabTitle?: string | undefined;
}): string {
  if (input.relatedScope === "selection" && input.selectionQuote) {
    return input.selectionQuote.slice(0, 140);
  }
  return input.extractedTitle || input.activeTabTitle || "";
}

export interface ParsedRelatedQuery {
  readonly text: string;
  readonly tag?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly site?: string | undefined;
}

export function parseRelatedSearchQuery(
  rawQuery: string,
  spaces: readonly Pick<Space, "id" | "name">[],
): ParsedRelatedQuery {
  let tag: string | undefined;
  let spaceId: SpaceId | undefined;
  let site: string | undefined;
  const remaining: string[] = [];

  for (const token of rawQuery.trim().split(/\s+/)) {
    if (!token) continue;
    if (token.startsWith("tag:") && token.length > 4) {
      tag = token.slice(4);
    } else if (token.startsWith("space:") && token.length > 6) {
      const needle = token.slice(6).toLowerCase();
      const matched = spaces.find(
        (s) => s.name.toLowerCase() === needle || s.name.toLowerCase().includes(needle),
      );
      if (matched) spaceId = matched.id;
      else remaining.push(token.slice(6));
    } else if (token.startsWith("site:") && token.length > 5) {
      // Keep `site:` solely as a structured filter so it never pollutes search query `q`.
      site = token.slice(5).toLowerCase();
    } else {
      remaining.push(token);
    }
  }

  return {
    text: remaining.join(" ").trim(),
    tag,
    spaceId,
    site,
  };
}

interface DocMetadataEntry {
  readonly sourceUrl: string;
  readonly slug: string;
}

async function fetchSiteMetadataMap(
  client: ReturnType<typeof createClipperSdkClient>,
  scope: RelatedScope,
  parsed: ParsedRelatedQuery,
): Promise<Map<DocumentId, DocMetadataEntry>> {
  const docs = await client.documents.list({
    limit: 100,
    ...(scope === "clips" ? { kind: "clip" as const } : {}),
    ...(parsed.tag ? { tag: parsed.tag } : {}),
    ...(parsed.spaceId ? { spaceId: parsed.spaceId } : {}),
  });
  const map = new Map<DocumentId, DocMetadataEntry>();
  for (const doc of docs) {
    map.set(asDocumentId(doc.id), {
      sourceUrl: doc.sourceUrl ?? "",
      slug: doc.slug,
    });
  }
  return map;
}

function filterAndEnrichHitsBySite(
  hits: readonly RelatedHitItem[],
  siteNeedle: string | undefined,
  metadataMap: ReadonlyMap<DocumentId, DocMetadataEntry> | null,
): RelatedHitItem[] {
  const out: RelatedHitItem[] = [];
  for (const hit of hits) {
    const meta = metadataMap?.get(hit.documentId);
    if (siteNeedle) {
      const src = (meta?.sourceUrl ?? hit.sourceUrl ?? "").toLowerCase();
      if (!src.includes(siteNeedle)) continue;
    }
    out.push({
      ...hit,
      ...(meta?.slug ? { slug: meta.slug } : {}),
      ...(meta?.sourceUrl ? { sourceUrl: meta.sourceUrl } : {}),
    });
    if (out.length >= 8) break;
  }
  return out;
}

function toRelatedSearchCandidates(
  hits: ReadonlyArray<{
    readonly documentId?: DocumentId | null | undefined;
    readonly title: string;
    readonly snippet: string;
    readonly matchSource?: RelatedHitItem["matchSource"];
  }>,
  excludeDocId: DocumentId | undefined,
  defaultMatchSource?: RelatedHitItem["matchSource"],
): RelatedHitItem[] {
  return hits
    .filter(
      (h): h is typeof h & { readonly documentId: DocumentId } =>
        Boolean(h.documentId) && (!excludeDocId || h.documentId !== excludeDocId),
    )
    .map((h) => ({
      documentId: asDocumentId(h.documentId),
      title: h.title,
      snippet: h.snippet,
      matchSource: defaultMatchSource ?? h.matchSource ?? "keyword",
    }));
}

async function runFilterOnlyRelatedSearch(params: {
  readonly client: ReturnType<typeof createClipperSdkClient>;
  readonly parsed: ParsedRelatedQuery;
  readonly scope: RelatedScope;
  readonly excludeDocId: DocumentId | undefined;
  readonly isStale: () => boolean;
}): Promise<RelatedHitItem[] | null> {
  const { client, parsed, scope, excludeDocId, isStale } = params;
  const docs = await client.documents.list({
    limit: parsed.site ? 100 : 30,
    ...(scope === "clips" ? { kind: "clip" as const } : {}),
    ...(parsed.tag ? { tag: parsed.tag } : {}),
    ...(parsed.spaceId ? { spaceId: parsed.spaceId } : {}),
  });
  if (isStale()) return null;
  return docs
    .filter((doc) => !excludeDocId || doc.id !== excludeDocId)
    .filter((doc) => {
      if (!parsed.site) return true;
      return (doc.sourceUrl ?? "").toLowerCase().includes(parsed.site);
    })
    .slice(0, 8)
    .map((doc) => ({
      documentId: asDocumentId(doc.id),
      title: doc.title,
      snippet: doc.excerpt || doc.sourceUrl || "",
      matchSource: "filter" as const,
      slug: doc.slug,
      ...(doc.sourceUrl ? { sourceUrl: doc.sourceUrl } : {}),
    }));
}

async function runTextRelatedSearch(params: {
  readonly client: ReturnType<typeof createClipperSdkClient>;
  readonly parsed: ParsedRelatedQuery;
  readonly scope: RelatedScope;
  readonly excludeDocId: DocumentId | undefined;
  readonly hasSearchFilter: boolean;
  readonly signal: AbortSignal;
  readonly isStale: () => boolean;
}): Promise<{ readonly hits: RelatedHitItem[]; readonly semanticFellBack: boolean } | null> {
  const { client, parsed, scope, excludeDocId, hasSearchFilter, signal, isStale } = params;
  const siteMetaPromise = parsed.site
    ? fetchSiteMetadataMap(client, scope, parsed)
    : Promise.resolve<Map<DocumentId, DocMetadataEntry> | null>(null);
  let semanticFellBack = false;

  if (scope !== "clips" && !hasSearchFilter) {
    try {
      const sem = await client.search.semantic(
        { q: parsed.text, limit: parsed.site ? 25 : 10, mode: SEMANTIC_SEARCH_MODES.byKey.Hybrid },
        { signal },
      );
      if (isStale()) return null;
      const metadataMap = await siteMetaPromise;
      if (isStale()) return null;
      const filtered = filterAndEnrichHitsBySite(
        toRelatedSearchCandidates(sem.hits, excludeDocId),
        parsed.site,
        metadataMap,
      );
      if (filtered.length > 0) return { hits: filtered, semanticFellBack: false };
    } catch (err) {
      if (isStale()) return null;
      semanticFellBack = true;
      console.warn("[Inkade Clipper] Semantic search fallback to FTS:", err);
    }
  }

  const fts = await client.search.query(
    {
      q: parsed.text,
      limit: parsed.site ? 25 : 10,
      ...(scope === "clips" ? { kind: "clip" as const } : {}),
      ...(parsed.tag ? { tag: parsed.tag } : {}),
      ...(parsed.spaceId ? { spaceId: parsed.spaceId } : {}),
    },
    { signal },
  );
  if (isStale()) return null;
  const metadataMap = await siteMetaPromise;
  if (isStale()) return null;
  return {
    hits: filterAndEnrichHitsBySite(
      toRelatedSearchCandidates(fts.hits, excludeDocId, "keyword"),
      parsed.site,
      metadataMap,
    ),
    semanticFellBack,
  };
}

export function useSidePanelRelatedSearch(
  isConfigured: boolean,
  onOpenHandoff?: () => void,
) {
  const { t } = useInkadeTranslation();
  const serverUrl = useClipperSettingsStore((s) => s.settings.serverUrl);
  const token = useClipperSettingsStore((s) => s.settings.token);
  const applyOfflineQueueSnapshotAck = useClipperSettingsStore(
    (s) => s.applyOfflineQueueSnapshotAck,
  );
  const sectionTab = useSidePanelStore((s) => s.sectionTab);
  const relatedQuery = useSidePanelStore((s) => s.relatedQuery);
  const relatedQueryEdited = useSidePanelStore((s) => s.relatedQueryEdited);
  const relatedScope = useSidePanelStore((s) => s.relatedScope);
  const selectionQuote = useSidePanelStore((s) => s.selection?.quote);
  const extractedTitle = useSidePanelStore((s) => s.extracted?.title);
  const extractedUrl = useSidePanelStore((s) => s.extracted?.url);
  const activeTabId = useSidePanelStore((s) => s.activeTab?.id);
  const activeTabTitle = useSidePanelStore((s) => s.activeTab?.title);
  const activeTabUrl = useSidePanelStore((s) => s.activeTab?.url);
  const lookupDocId = useSidePanelStore((s) => s.lookup?.document?.id);
  const patch = useSidePanelStore((s) => s.patch);

  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const effectiveRelatedQuery = relatedQueryEdited
    ? relatedQuery
    : deriveDefaultRelatedQuery({
        relatedScope,
        selectionQuote,
        extractedTitle,
        activeTabTitle,
      });

  const loadRelatedForQuery = useCallback(
    async (
      queryText: string,
      cfg: Pick<ClipperSettings, "serverUrl" | "token">,
      excludeDocId?: DocumentId,
      scope: RelatedScope = useSidePanelStore.getState().relatedScope,
    ) => {
      const parsed = parseRelatedSearchQuery(queryText, useSidePanelStore.getState().spaces);
      const hasSearchFilter = Boolean(parsed.tag || parsed.spaceId);
      const hasAnyFilter = hasSearchFilter || Boolean(parsed.site);
      const q = parsed.text;
      abortRef.current?.abort();
      const seq = ++requestSeqRef.current;

      if ((!q && !hasAnyFilter) || !cfg.serverUrl || !cfg.token) {
        patch({ relatedHits: [], relatedLoading: false, relatedFallbackHint: "" });
        return;
      }

      const controller = new AbortController();
      abortRef.current = controller;
      const isStale = () => seq !== requestSeqRef.current || controller.signal.aborted;
      patch({ relatedLoading: true, relatedError: "", relatedFallbackHint: "" });
      try {
        const client = createClipperSdkClient(cfg);
        if (!q && hasAnyFilter) {
          const hits = await runFilterOnlyRelatedSearch({
            client,
            parsed,
            scope,
            excludeDocId,
            isStale,
          });
          if (hits) patch({ relatedHits: hits });
          return;
        }
        const result = await runTextRelatedSearch({
          client,
          parsed,
          scope,
          excludeDocId,
          hasSearchFilter,
          signal: controller.signal,
          isStale,
        });
        if (!result) return;
        patch({
          relatedHits: result.hits,
          ...(result.semanticFellBack
            ? { relatedFallbackHint: t("clipper.sidePanelRelatedSemanticFallback") }
            : {}),
        });
      } catch (err) {
        if (isStale()) return;
        console.warn("[Inkade Clipper] Related search failed:", err);
        patch({
          relatedHits: [],
          relatedFallbackHint: "",
          relatedError: formatLocalizedClipperError(err, {
            fallback: t("common.unknownError"),
            t,
          }),
        });
      } finally {
        if (seq === requestSeqRef.current) {
          patch({ relatedLoading: false });
        }
      }
    },
    [patch, t],
  );

  const activeTabSegment = activeTabId !== undefined ? String(activeTabId) : "none";
  let activeUrlSegment = "";
  if (extractedUrl) activeUrlSegment = extractedUrl;
  else if (activeTabUrl) activeUrlSegment = activeTabUrl;
  const activeContextKey = `${activeTabSegment}::${activeUrlSegment}`;

  // Cancel any in-flight search when leaving the tab, switching pages, or clearing query.
  useEffect(() => {
    if (sectionTab !== "related") {
      abortRef.current?.abort();
      requestSeqRef.current += 1;
      return;
    }
    const q = effectiveRelatedQuery.trim();
    if (!q || !isConfigured) {
      abortRef.current?.abort();
      requestSeqRef.current += 1;
      patch({ relatedHits: [], relatedLoading: false, relatedError: "", relatedFallbackHint: "" });
      return;
    }
    const delayMs = relatedQueryEdited ? 300 : 0;
    const timer = setTimeout(() => {
      void loadRelatedForQuery(q, { serverUrl, token }, lookupDocId, relatedScope);
    }, delayMs);
    return () => {
      clearTimeout(timer);
      abortRef.current?.abort();
      requestSeqRef.current += 1;
    };
  }, [
    activeContextKey,
    effectiveRelatedQuery,
    isConfigured,
    loadRelatedForQuery,
    lookupDocId,
    patch,
    relatedQueryEdited,
    relatedScope,
    sectionTab,
    serverUrl,
    token,
  ]);

  const handleAppendRelatedToDaily = useCallback(
    async (hit: RelatedHitItem) => {
      if (!isConfigured) return;
      const liveSettings = useClipperSettingsStore.getState().settings;
      const dateStr = todayLocalDateString();
      const digest = sha256Hex(`${dateStr}\n${hit.documentId}`).slice(0, 24);
      const nodeId = asOutlineNodeId(`nod_rel_${digest}`);
      const mutationId = `mut_rel_${digest}`;
      const sourceUrl = hit.sourceUrl || resolveWebAppDocUrl(liveSettings, hit.documentId);
      const customMarkdown = `- [[${hit.title}]] ([source](${sourceUrl}))`;
      const dailyPayload = {
        title: hit.title,
        url: sourceUrl,
        customMarkdown,
        date: dateStr,
      };
      try {
        await withOfflineFallback(
          async () => {
            await appendClipToDaily(createClipperSdkClient(liveSettings), {
              ...dailyPayload,
              nodeId,
              mutationId,
            });
            patch({
              status: statusSuccess(t("clipper.sidePanelAppendedDaily", { title: hit.title })),
            });
          },
          {
            kind: "append-daily",
            label: hit.title,
            payload: dailyPayload,
            syncMeta: { nodeId, mutationId, dailyDate: dateStr },
          },
          (message, snapshot, authRequired) => {
            applyOfflineQueueSnapshotAck(snapshot);
            const finalMessage = authRequired
              ? t("clipper.clipQueuedAuthRequired", { title: hit.title })
              : message;
            patch({
              status: authRequired
                ? statusError(finalMessage)
                : statusSuccess(finalMessage, undefined, { queuedOffline: true }),
              ...(authRequired
                ? {
                    connectionStatus: "error" as const,
                    connectionError: t("clipper.errorUnauthorized"),
                  }
                : {}),
            });
          },
          t("clipper.clipQueuedOffline", { title: hit.title }),
          enqueueOfflineActionViaBackground,
        );
      } catch (err) {
        patch({
          status: statusError(
            t("clipper.clipFailed", {
              error: formatLocalizedClipperError(err, {
                fallback: t("common.unknownError"),
                isWriteOperation: true,
                t,
              }),
            }),
          ),
        });
      }
    },
    [applyOfflineQueueSnapshotAck, isConfigured, patch, t],
  );

  const handleCiteRelatedInAde = useCallback(
    (hit: RelatedHitItem) => {
      const current = useSidePanelStore.getState().adePrompt.trim();
      const wikilink = `[[${hit.title}]]`;
      const nextPrompt = current ? `${current} ${wikilink}` : wikilink;
      patch({ adePrompt: nextPrompt });
      onOpenHandoff?.();
    },
    [onOpenHandoff, patch],
  );

  return {
    effectiveRelatedQuery,
    loadRelatedForQuery,
    handleAppendRelatedToDaily,
    handleCiteRelatedInAde,
  };
}
