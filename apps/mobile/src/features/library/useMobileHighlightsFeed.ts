import type { CommentAnchorKind, CommentColor, SpaceId } from "@inkade/core";
import { useInkadeEntityComments } from "@inkade/client-runtime";
import { useMemo } from "react";
import { useAppStore } from "../../store/app-store.ts";
import { filterLibraryComments } from "./library-helpers.ts";

export interface UseMobileCommentsFeedOptions {
  readonly spaceId?: SpaceId | null | undefined;
  readonly color?: CommentColor | null | undefined;
  readonly anchorKind?: CommentAnchorKind | null | undefined;
  readonly enabled?: boolean | undefined;
}

/**
 * Shared local-first Global Comments Feed hook backed directly by
 * `@inkade/sdk/react`'s `useInkadeEntityComments` (with 0ms replica priming & offline fallback).
 */
export function useMobileHighlightsFeed({
  spaceId = null,
  color = null,
  anchorKind = null,
  enabled = true,
}: UseMobileCommentsFeedOptions = {}) {
  const isLocalOnly = useAppStore((s) => s.sessionMode === "local_only");
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const query = useInkadeEntityComments(
    {
      ...(spaceId ? { spaceId } : {}),
      ...(color ? { color } : {}),
      ...(anchorKind ? { anchorKind } : {}),
      limit: 120,
    },
    { enabled: !isLocalOnly && isConnected && enabled },
  );

  const items = useMemo(
    () => filterLibraryComments(query.data ?? [], { spaceId, color, anchorKind }),
    [anchorKind, color, query.data, spaceId],
  );

  return useMemo(
    () => ({
      items,
      total: items.length,
      isPending: query.isPending,
      isError: query.isError,
      refetch: query.refetch,
    }),
    [items, query.isError, query.isPending, query.refetch],
  );
}
