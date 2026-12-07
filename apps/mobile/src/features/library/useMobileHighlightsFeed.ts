import type { HighlightColor, SpaceId, WorkspaceHighlightItem } from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  executeQueryWithReplicaFallback,
  readReplicaDocuments,
  readReplicaHighlights,
  useInkadeClient,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useAppStore } from "../../store/app-store.ts";
import { filterLibraryHighlights } from "./library-helpers.ts";

export interface UseMobileHighlightsFeedOptions {
  readonly spaceId?: SpaceId | null | undefined;
  readonly color?: HighlightColor | null | undefined;
  readonly enabled?: boolean | undefined;
}

/**
 * Local-first Global Highlights Feed (G2) hook: queries `client.highlights.listAll` online
 * and seamlessly falls back to local SQLite replica highlights + documents offline.
 */
export function useMobileHighlightsFeed({
  spaceId = null,
  color = null,
  enabled = true,
}: UseMobileHighlightsFeedOptions = {}) {
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const isConnected = useAppStore((s) => s.connection.status === "connected");

  const queryParams = useMemo(
    () => ({
      ...(spaceId ? { spaceId } : {}),
      ...(color ? { color } : {}),
      limit: 120,
    }),
    [color, spaceId],
  );

  const query = useQuery({
    queryKey: [...inkadeQueryKeys.all, "mobile-workspace-highlights", queryParams],
    enabled: isConnected && enabled,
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
          if (!hasBootstrap && highlights.length === 0) {
            return null;
          }
          const docById = new Map(docs.map((doc) => [doc.id, doc]));
          const enriched: WorkspaceHighlightItem[] = [];
          for (const hl of highlights) {
            const doc = docById.get(hl.documentId);
            if (!doc) continue;
            enriched.push({
              ...hl,
              documentTitle: doc.title,
              documentKind: doc.kind,
              spaceId: doc.spaceId,
              documentTags: doc.tags,
            });
          }
          const filtered = filterLibraryHighlights(enriched, { spaceId, color });
          return {
            highlights: filtered.slice(0, 120),
            total: filtered.length,
            hasMore: filtered.length > 120,
          };
        },
        emptyErrorMessage: "Highlights are not available offline yet",
      }),
  });

  const items = useMemo(
    () => filterLibraryHighlights(query.data?.highlights ?? [], { spaceId, color }),
    [color, query.data?.highlights, spaceId],
  );

  return {
    items,
    total: query.data?.total ?? items.length,
    isPending: query.isPending,
    isError: query.isError,
    refetch: query.refetch,
  };
}
