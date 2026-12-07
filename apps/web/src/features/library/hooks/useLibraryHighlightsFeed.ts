import { normalizeTagKey, type HighlightColor, type SpaceId, type WorkspaceHighlightItem } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  executeQueryWithReplicaFallback,
  readReplicaDocuments,
  readReplicaHighlights,
  useInkadeClient,
  useOptionalSyncEngine,
  useReopenHighlightMutation,
  useResolveHighlightMutation,
} from "@inkade/sdk/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { inkadeNotifier } from "../../shell/notifier.ts";

export function useLibraryHighlightsFeed({
  activeSpaceId,
  tagFilter,
  colorFilter,
  statusFilter,
  searchText,
}: {
  readonly activeSpaceId?: SpaceId | undefined;
  readonly tagFilter?: string | null | undefined;
  readonly colorFilter: HighlightColor | null;
  readonly statusFilter: "all" | "open" | "resolved";
  readonly searchText: string;
}) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const queryClient = useQueryClient();

  const queryParams = useMemo(
    () => ({
      ...(activeSpaceId ? { spaceId: activeSpaceId } : {}),
      ...(tagFilter ? { tag: tagFilter } : {}),
      ...(colorFilter ? { color: colorFilter } : {}),
      ...(statusFilter !== "all" ? { status: statusFilter } : {}),
      ...(searchText.trim() ? { query: searchText.trim() } : {}),
      limit: 100,
    }),
    [activeSpaceId, colorFilter, searchText, statusFilter, tagFilter],
  );

  const highlightsQuery = useQuery({
    queryKey: [...inkadeQueryKeys.all, "workspace-highlights", queryParams],
    queryFn: () =>
      executeQueryWithReplicaFallback({
        syncCtx,
        fetchRemote: () => client.highlights.listAll(queryParams),
        readReplica: async (replicaStore) => {
          const [meta, docs, highlights] = await Promise.all([
            replicaStore.getMeta(),
            readReplicaDocuments(replicaStore, {}),
            readReplicaHighlights(replicaStore),
          ]);
          const hasBootstrap =
            meta?.bootstrapComplete === true ||
            meta?.bootstrapPhase === "hot" ||
            meta?.bootstrapPhase === "full";
          if (!hasBootstrap && highlights.length === 0) return null;
          const docById = new Map(docs.map((d) => [d.id, d]));
          const q = searchText.trim().toLowerCase();
          const normTag = tagFilter ? normalizeTagKey(tagFilter) : null;
          const filtered: WorkspaceHighlightItem[] = [];
          for (const hl of highlights) {
            const doc = docById.get(hl.documentId);
            if (!doc) continue;
            if (activeSpaceId && doc.spaceId !== activeSpaceId) continue;
            if (colorFilter && hl.color !== colorFilter) continue;
            if (statusFilter !== "all" && hl.status !== statusFilter) continue;
            if (normTag && !doc.tags.some((tag) => normalizeTagKey(tag) === normTag)) continue;
            if (
              q &&
              !hl.quote.toLowerCase().includes(q) &&
              !hl.noteMarkdown.toLowerCase().includes(q) &&
              !doc.title.toLowerCase().includes(q)
            ) {
              continue;
            }
            filtered.push({
              ...hl,
              documentTitle: doc.title,
              documentKind: doc.kind,
              spaceId: doc.spaceId,
              documentTags: doc.tags,
            });
          }
          return { highlights: filtered.slice(0, 100), total: filtered.length, hasMore: filtered.length > 100 };
        },
        emptyErrorMessage: "Highlights are not available offline yet",
      }),
  });

  const invalidateHighlights = () =>
    queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "workspace-highlights"] });

  const resolveMutation = useResolveHighlightMutation({
    onSuccess: () => {
      void invalidateHighlights();
      inkadeNotifier.success(t("document.threadResolved"));
    },
    onError: (err) => inkadeNotifier.error(t("document.highlightFailed"), err),
  });

  const reopenMutation = useReopenHighlightMutation({
    onSuccess: () => {
      void invalidateHighlights();
      inkadeNotifier.success(t("document.threadReopened"));
    },
    onError: (err) => inkadeNotifier.error(t("document.highlightFailed"), err),
  });

  return {
    items: highlightsQuery.data?.highlights ?? [],
    total: highlightsQuery.data?.total ?? 0,
    isPending: highlightsQuery.isPending,
    isError: highlightsQuery.isError,
    refetch: () => void highlightsQuery.refetch(),
    resolveHighlight: resolveMutation.mutate,
    reopenHighlight: reopenMutation.mutate,
  };
}
