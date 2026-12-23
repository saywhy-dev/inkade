import {
  COMMENT_COLORS,
  type CommentColor,
  type CommentStatusFilter,
  type EntityCommentId,
  type EntityCommentListItem,
  type OpenEntityType,
  type PaginatedEntityCommentsResponse,
  type ParsedListEntityCommentsQuery,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useReopenEntityCommentMutation, useResolveEntityCommentMutation } from "@inkade/client-runtime";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { inkadeNotifier } from "../../shell/notifier.ts";
import { useDebouncedSearchText } from "./useDebouncedSearchText.ts";

const EMPTY_HIGHLIGHT_ITEMS: readonly EntityCommentListItem[] = [];

export function useLibraryHighlightsFeed({
  activeSpaceId,
  tagFilter,
  colorFilter,
  statusFilter,
  searchText,
}: {
  readonly activeSpaceId?: SpaceId | undefined;
  readonly tagFilter?: string | null | undefined;
  readonly colorFilter: CommentColor | null;
  readonly statusFilter: CommentStatusFilter;
  readonly searchText: string;
}) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const debouncedSearchText = useDebouncedSearchText(searchText);
  const normalizedQuery = debouncedSearchText.trim();

  const baseFilter: Partial<ParsedListEntityCommentsQuery> = {
    ...(activeSpaceId ? { spaceId: activeSpaceId } : {}),
    ...(tagFilter ? { tag: tagFilter } : {}),
    status: statusFilter,
    ...(normalizedQuery ? { query: normalizedQuery } : {}),
    limit: 100,
  };
  const activeFilter: Partial<ParsedListEntityCommentsQuery> = {
    ...baseFilter,
    ...(colorFilter ? { color: colorFilter } : {}),
  };

  const commentsQuery = useQuery<PaginatedEntityCommentsResponse>({
    queryKey: [...inkadeQueryKeys.entityComments(activeFilter), "page"] as const,
    queryFn: () => client.comments.listPage(activeFilter),
  });

  // Shares cache when `colorFilter === null`, keeping per-color badge counts accurate.
  const allColorCommentsQuery = useQuery<PaginatedEntityCommentsResponse>({
    queryKey: [...inkadeQueryKeys.entityComments(baseFilter), "page"] as const,
    queryFn: () => client.comments.listPage(baseFilter),
  });

  const colorCounts = useMemo<Readonly<Record<CommentColor, number>>>(() => {
    const counts: Record<CommentColor, number> = {
      amber: 0,
      rose: 0,
      emerald: 0,
      sky: 0,
      violet: 0,
      slate: 0,
    };
    for (const item of allColorCommentsQuery.data?.comments ?? []) {
      if (COMMENT_COLORS.values.includes(item.color)) counts[item.color] += 1;
    }
    return counts;
  }, [allColorCommentsQuery.data?.comments]);

  const resolveMutation = useResolveEntityCommentMutation({
    onSuccess: () => inkadeNotifier.success(t("document.threadResolved")),
    onError: (err) => inkadeNotifier.error(t("document.commentFailed"), err),
  });

  const reopenMutation = useReopenEntityCommentMutation({
    onSuccess: () => inkadeNotifier.success(t("document.threadReopened")),
    onError: (err) => inkadeNotifier.error(t("document.commentFailed"), err),
  });

  return {
    items: commentsQuery.data?.comments ?? EMPTY_HIGHLIGHT_ITEMS,
    total: commentsQuery.data?.total ?? 0,
    colorCounts,
    isPending: commentsQuery.isPending,
    isError: commentsQuery.isError,
    refetch: () => void commentsQuery.refetch(),
    resolveComment: (commentId: EntityCommentId, targetType: OpenEntityType, targetId: string) =>
      resolveMutation.mutate({ commentId, targetType, targetId }),
    reopenComment: (commentId: EntityCommentId, targetType: OpenEntityType, targetId: string) =>
      reopenMutation.mutate({ commentId, targetType, targetId }),
  };
}
