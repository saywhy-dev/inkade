import type { HighlightAnchorKind, HighlightColor, SpaceId } from "@inkade/core";
import { useInkadeWorkspaceHighlights } from "@inkade/sdk/react";
import { useMemo } from "react";
import { useAppStore } from "../../store/app-store.ts";
import { filterLibraryHighlights } from "./library-helpers.ts";

export interface UseMobileHighlightsFeedOptions {
  readonly spaceId?: SpaceId | null | undefined;
  readonly color?: HighlightColor | null | undefined;
  readonly anchorKind?: HighlightAnchorKind | null | undefined;
  readonly enabled?: boolean | undefined;
}

/**
 * Shared local-first Global Highlights Feed hook backed directly by
 * `@inkade/sdk/react`'s `useInkadeWorkspaceHighlights` (with 0ms replica priming & offline fallback).
 */
export function useMobileHighlightsFeed({
  spaceId = null,
  color = null,
  anchorKind = null,
  enabled = true,
}: UseMobileHighlightsFeedOptions = {}) {
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const query = useInkadeWorkspaceHighlights(
    { spaceId, color, limit: 120 },
    { enabled: isConnected && enabled },
  );

  const items = useMemo(
    () => filterLibraryHighlights(query.data?.highlights ?? [], { spaceId, color, anchorKind }),
    [anchorKind, color, query.data?.highlights, spaceId],
  );

  return useMemo(
    () => ({
      items,
      total: query.data?.total ?? items.length,
      isPending: query.isPending,
      isError: query.isError,
      refetch: query.refetch,
    }),
    [items, query.data?.total, query.isError, query.isPending, query.refetch],
  );
}
