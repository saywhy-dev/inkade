import type { HighlightColor, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeClient,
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
    queryFn: () => client.highlights.listAll(queryParams),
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
    resolveHighlight: resolveMutation.mutate,
    reopenHighlight: reopenMutation.mutate,
  };
}
