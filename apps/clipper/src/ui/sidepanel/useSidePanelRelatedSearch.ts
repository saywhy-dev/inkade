import { asDocumentId, type DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useEffect, useRef } from "react";
import { appendClipToDaily, createClipperSdkClient } from "../../core/connection.ts";
import { resolveWebAppDocUrl } from "../../shared/storage/settings.ts";
import type { ClipperSettings } from "../../shared/storage/types.ts";
import { formatErrorMessage } from "../../shared/webext.ts";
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

export function useSidePanelRelatedSearch(isConfigured: boolean) {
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
      const q = queryText.trim();
      abortRef.current?.abort();
      const seq = ++requestSeqRef.current;

      if (!q || !cfg.serverUrl || !cfg.token) {
        patch({ relatedHits: [], relatedLoading: false });
        return;
      }

      const controller = new AbortController();
      abortRef.current = controller;
      patch({ relatedLoading: true });
      try {
        const client = createClipperSdkClient(cfg);
        if (scope !== "clips") {
          try {
            const sem = await client.search.semantic({ q, limit: 10, mode: "hybrid" });
            if (seq !== requestSeqRef.current || controller.signal.aborted) return;
            const filtered: RelatedHitItem[] = sem.hits
              .filter((h) => !excludeDocId || h.documentId !== excludeDocId)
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
        const fts = await client.search.query({
          q,
          limit: 10,
          ...(scope === "clips" ? { kind: "clip" as const } : {}),
        });
        if (seq !== requestSeqRef.current || controller.signal.aborted) return;
        patch({
          relatedHits: fts
            .filter((h) => !excludeDocId || h.documentId !== excludeDocId)
            .slice(0, 8)
            .map((h) => ({
              documentId: asDocumentId(h.documentId),
              title: h.title,
              snippet: h.snippet,
            })),
        });
      } catch (err) {
        if (controller.signal.aborted || seq !== requestSeqRef.current) return;
        console.warn("[Inkade Clipper] Related search failed:", err);
        patch({ relatedHits: [] });
      } finally {
        if (seq === requestSeqRef.current) {
          patch({ relatedLoading: false });
        }
      }
    },
    [patch],
  );

  useEffect(() => {
    if (store.sectionTab !== "related") return;
    const q = effectiveRelatedQuery.trim();
    if (!q || !isConfigured) return;
    void loadRelatedForQuery(q, settings, store.lookup?.document?.id, store.relatedScope);
  }, [
    effectiveRelatedQuery,
    isConfigured,
    loadRelatedForQuery,
    settings,
    store.lookup?.document?.id,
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
            t("clipper.clipFailed", { error: formatErrorMessage(err, t("common.unknownError")) }),
          ),
        });
      }
    },
    [isConfigured, patch, settings, t],
  );

  return {
    effectiveRelatedQuery,
    loadRelatedForQuery,
    handleAppendRelatedToDaily,
  };
}
