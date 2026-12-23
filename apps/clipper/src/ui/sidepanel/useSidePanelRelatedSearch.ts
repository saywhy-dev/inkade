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
      patch({ relatedLoading: true, relatedError: "", relatedFallbackHint: "" });
      try {
        const client = createClipperSdkClient(cfg);
        if (!q && hasAnyFilter) {
          const docs = await client.documents.list({
            limit: parsed.site ? 100 : 30,
            ...(scope === "clips" ? { kind: "clip" as const } : {}),
            ...(parsed.tag ? { tag: parsed.tag } : {}),
            ...(parsed.spaceId ? { spaceId: parsed.spaceId } : {}),
          });
          if (seq !== requestSeqRef.current || controller.signal.aborted) return;
          const filteredDocs = docs
            .filter((doc) => !excludeDocId || doc.id !== excludeDocId)
            .filter((doc) => {
              if (!parsed.site) return true;
              const src = (doc.sourceUrl ?? "").toLowerCase();
              return src.includes(parsed.site);
            })
            .slice(0, 8);
          patch({
            relatedHits: filteredDocs.map((doc) => ({
              documentId: asDocumentId(doc.id),
              title: doc.title,
              snippet: doc.excerpt || doc.sourceUrl || "",
              matchSource: "filter",
              slug: doc.slug,
              ...(doc.sourceUrl ? { sourceUrl: doc.sourceUrl } : {}),
            })),
          });
          return;
        }

        const siteMetaPromise = parsed.site
          ? fetchSiteMetadataMap(client, scope, parsed)
          : Promise.resolve<Map<DocumentId, DocMetadataEntry> | null>(null);
        let semanticFellBack = false;

        if (scope !== "clips" && !hasSearchFilter) {
          try {
            const sem = await client.search.semantic(
              { q, limit: parsed.site ? 25 : 10, mode: SEMANTIC_SEARCH_MODES.byKey.Hybrid },
              { signal: controller.signal },
            );
            if (seq !== requestSeqRef.current || controller.signal.aborted) return;
            const metadataMap = await siteMetaPromise;
            if (seq !== requestSeqRef.current || controller.signal.aborted) return;
            const candidates: RelatedHitItem[] = sem.hits
              .filter(
                (h): h is typeof h & { readonly documentId: DocumentId } =>
                  Boolean(h.documentId) && (!excludeDocId || h.documentId !== excludeDocId),
              )
              .map((h) => ({
                documentId: asDocumentId(h.documentId),
                title: h.title,
                snippet: h.snippet,
                matchSource: h.matchSource,
              }));
            const filtered = filterAndEnrichHitsBySite(candidates, parsed.site, metadataMap);
            if (filtered.length > 0) {
              patch({ relatedHits: filtered });
              return;
            }
          } catch (err) {
            if (controller.signal.aborted || seq !== requestSeqRef.current) return;
            semanticFellBack = true;
            console.warn("[Inkade Clipper] Semantic search fallback to FTS:", err);
          }
        }
        const fts = await client.search.query(
          {
            q,
            limit: parsed.site ? 25 : 10,
            ...(scope === "clips" ? { kind: "clip" as const } : {}),
            ...(parsed.tag ? { tag: parsed.tag } : {}),
            ...(parsed.spaceId ? { spaceId: parsed.spaceId } : {}),
          },
          { signal: controller.signal },
        );
        if (seq !== requestSeqRef.current || controller.signal.aborted) return;
        const metadataMap = await siteMetaPromise;
        if (seq !== requestSeqRef.current || controller.signal.aborted) return;
        const ftsCandidates: RelatedHitItem[] = fts.hits
          .filter(
            (h): h is typeof h & { readonly documentId: DocumentId } =>
              Boolean(h.documentId) && (!excludeDocId || h.documentId !== excludeDocId),
          )
          .map((h) => ({
            documentId: asDocumentId(h.documentId),
            title: h.title,
            snippet: h.snippet,
            matchSource: "keyword",
          }));
        patch({
          relatedHits: filterAndEnrichHitsBySite(ftsCandidates, parsed.site, metadataMap),
          ...(semanticFellBack
            ? { relatedFallbackHint: t("clipper.sidePanelRelatedSemanticFallback") }
            : {}),
        });
      } catch (err) {
        if (controller.signal.aborted || seq !== requestSeqRef.current) return;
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
          (message, snapshot) => {
            applyOfflineQueueSnapshotAck(snapshot);
            patch({ status: statusSuccess(message, undefined, { queuedOffline: true }) });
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
