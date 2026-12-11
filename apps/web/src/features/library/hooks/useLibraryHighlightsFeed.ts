import type { HighlightColor, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeWorkspaceHighlights,
  useReopenHighlightMutation,
  useResolveHighlightMutation,
} from "@inkade/sdk/react";
import { useMemo } from "react";
import { inkadeNotifier } from "../../shell/notifier.ts";
import { useDebouncedSearchText } from "./useDebouncedSearchText.ts";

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
  // One server search per keystroke would return up to 100 unvirtualized cards each time.
  const debouncedSearchText = useDebouncedSearchText(searchText);

  const highlightsQuery = useInkadeWorkspaceHighlights({
    spaceId: activeSpaceId,
    tag: tagFilter,
    color: colorFilter,
    status: statusFilter,
    query: debouncedSearchText,
    limit: 100,
  });

  // Shares the exact query key when `colorFilter === null`, keeping per-color badge counts accurate.
  const allColorHighlightsQuery = useInkadeWorkspaceHighlights({
    spaceId: activeSpaceId,
    tag: tagFilter,
    color: null,
    status: statusFilter,
    query: debouncedSearchText,
    limit: 100,
  });

  const colorCounts = useMemo<Readonly<Record<HighlightColor, number>>>(() => {
    const counts: Record<HighlightColor, number> = {
      amber: 0,
      emerald: 0,
      blue: 0,
      rose: 0,
    };
    for (const item of allColorHighlightsQuery.data?.highlights ?? []) {
      if (item.color in counts) counts[item.color] += 1;
    }
    return counts;
  }, [allColorHighlightsQuery.data?.highlights]);

  const resolveMutation = useResolveHighlightMutation({
    onSuccess: () => inkadeNotifier.success(t("document.threadResolved")),
    onError: (err) => inkadeNotifier.error(t("document.highlightFailed"), err),
  });

  const reopenMutation = useReopenHighlightMutation({
    onSuccess: () => inkadeNotifier.success(t("document.threadReopened")),
    onError: (err) => inkadeNotifier.error(t("document.highlightFailed"), err),
  });

  return {
    items: highlightsQuery.data?.highlights ?? [],
    total: highlightsQuery.data?.total ?? 0,
    colorCounts,
    isPending: highlightsQuery.isPending,
    isError: highlightsQuery.isError,
    refetch: () => void highlightsQuery.refetch(),
    resolveHighlight: resolveMutation.mutate,
    reopenHighlight: reopenMutation.mutate,
  };
}
