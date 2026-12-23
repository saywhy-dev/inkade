import { asDocumentId, type DocumentId, type Space, type SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useEffect, useRef } from "react";
import { appendClipToDaily, createClipperSdkClient } from "../../core/connection.ts";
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
      site = token.slice(5).toLowerCase();
      remaining.push(token.slice(5));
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

export function useSidePanelRelatedSearch(
  isConfigured: boolean,
  onOpenHandoff?: () => void,
) {
  const { t } = useInkadeTranslation();
  const settings = useClipperSettingsStore((s) => s.settings);
  const store = useSidePanelStore();
  const { patch } = store;

  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const effectiveRelatedQuery = store.relatedQueryEdited
    ? store.relatedQuery
    : deriveDefaultRelatedQuery({
        relatedScope: store.relatedScope,
        selectionQuote: store.selection?.quote,
        extractedTitle: store.extracted?.title,
        activeTabTitle: store.activeTab?.title,
      });

  const loadRelatedForQuery = useCallback(
    async (
      queryText: string,
      cfg: ClipperSettings,
      excludeDocId?: DocumentId,
      scope: RelatedScope = useSidePanelStore.getState().relatedScope,
    ) => {
      const parsed = parseRelatedSearchQuery(queryText, useSidePanelStore.getState().spaces);
      const hasStructuredFilter = Boolean(parsed.tag || parsed.spaceId || parsed.site);
      const q = parsed.text;
      abortRef.current?.abort();
      const seq = ++requestSeqRef.current;

      if ((!q && !hasStructuredFilter) || !cfg.serverUrl || !cfg.token) {
        patch({ relatedHits: [], relatedLoading: false });
        return;
      }

      const controller = new AbortController();
      abortRef.current = controller;
      patch({ relatedLoading: true, relatedError: "" });
      try {
        const client = createClipperSdkClient(cfg);
        if (!q && hasStructuredFilter) {
          const docs = await client.documents.list({
            limit: 30,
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
            })),
          });
          return;
        }
        if (scope !== "clips" && !hasStructuredFilter) {
          try {
            const sem = await client.search.semantic(
              { q, limit: 10, mode: "hybrid" },
              { signal: controller.signal },
            );
            if (seq !== requestSeqRef.current || controller.signal.aborted) return;
            const filtered: RelatedHitItem[] = sem.hits
              .filter(
                (h): h is typeof h & { readonly documentId: DocumentId } =>
                  Boolean(h.documentId) && (!excludeDocId || h.documentId !== excludeDocId),
              )
              .slice(0, 8)
              .map((h) => ({
                documentId: asDocumentId(h.documentId),
                title: h.title,
                snippet: h.snippet,
                matchSource: h.matchSource,
              }));
            if (filtered.length > 0) {
              patch({ relatedHits: filtered });
              return;
            }
          } catch (err) {
            if (controller.signal.aborted || seq !== requestSeqRef.current) return;
            console.warn("[Inkade Clipper] Semantic search fallback to FTS:", err);
          }
        }
        const fts = await client.search.query(
          {
            q,
            limit: 10,
            ...(scope === "clips" ? { kind: "clip" as const } : {}),
            ...(parsed.tag ? { tag: parsed.tag } : {}),
            ...(parsed.spaceId ? { spaceId: parsed.spaceId } : {}),
          },
          { signal: controller.signal },
        );
        if (seq !== requestSeqRef.current || controller.signal.aborted) return;
        patch({
          relatedHits: fts.hits
            .filter(
              (h): h is typeof h & { readonly documentId: DocumentId } =>
                Boolean(h.documentId) && (!excludeDocId || h.documentId !== excludeDocId),
            )
            .slice(0, 8)
            .map((h) => ({
              documentId: asDocumentId(h.documentId),
              title: h.title,
              snippet: h.snippet,
              matchSource: "keyword",
            })),
        });
      } catch (err) {
        if (controller.signal.aborted || seq !== requestSeqRef.current) return;
        console.warn("[Inkade Clipper] Related search failed:", err);
        patch({
          relatedHits: [],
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

  const activeTabSegment = store.activeTab?.id !== undefined ? store.activeTab.id : "none";
  let activeUrlSegment = "";
  if (store.extracted?.url) activeUrlSegment = store.extracted.url;
  else if (store.activeTab?.url) activeUrlSegment = store.activeTab.url;
  const activeContextKey = `${activeTabSegment}::${activeUrlSegment}`;

  // Cancel any in-flight search when leaving the tab, switching pages, or clearing query.
  useEffect(() => {
    if (store.sectionTab !== "related") {
      abortRef.current?.abort();
      requestSeqRef.current += 1;
      return;
    }
    const q = effectiveRelatedQuery.trim();
    if (!q || !isConfigured) {
      abortRef.current?.abort();
      requestSeqRef.current += 1;
      patch({ relatedHits: [], relatedLoading: false, relatedError: "" });
      return;
    }
    const delayMs = store.relatedQueryEdited ? 300 : 0;
    const timer = setTimeout(() => {
      void loadRelatedForQuery(q, settings, store.lookup?.document?.id, store.relatedScope);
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
    patch,
    settings,
    store.lookup?.document?.id,
    store.relatedQueryEdited,
    store.relatedScope,
    store.sectionTab,
  ]);

  const handleAppendRelatedToDaily = useCallback(
    async (hit: RelatedHitItem) => {
      if (!isConfigured) return;
      try {
        await appendClipToDaily(createClipperSdkClient(settings), {
          title: hit.title,
          url: resolveWebAppDocUrl(settings, hit.documentId),
          customMarkdown: `- [[${hit.title}]]`,
        });
        patch({
          status: statusSuccess(t("clipper.sidePanelAppendedDaily", { title: hit.title })),
        });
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
    [isConfigured, patch, settings, t],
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
