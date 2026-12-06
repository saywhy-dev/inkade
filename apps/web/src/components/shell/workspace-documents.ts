import type { DocumentSummary } from "@inkade/core";
import { useInkadeDocuments } from "@inkade/sdk/react";
import { useMemo } from "react";

export const WORKSPACE_ACTIVE_DOCS_LIMIT = 300;

export interface TagCountSummary {
  readonly tag: string;
  readonly count: number;
}

/**
 * Shared React Query document subscription with a single canonical query key (`limit: 300`)
 * and memoized non-trashed projection across sidebar, header, tab strip, command palette,
 * quick capture, ask panel, and connect pages.
 */
export function useActiveWorkspaceDocuments(options?: { readonly enabled?: boolean | undefined }) {
  const query = useInkadeDocuments({ limit: WORKSPACE_ACTIVE_DOCS_LIMIT }, options);
  const allDocs = useMemo(() => query.data ?? [], [query.data]);
  const activeDocs = useMemo(
    () => allDocs.filter((doc) => doc.trashedAt === null),
    [allDocs],
  );
  return {
    ...query,
    allDocs,
    activeDocs,
  };
}

/**
 * Aggregates tag frequencies across non-trashed documents (sorted descending by frequency, then
 * lexicographically).
 */
export function aggregateTagCounts(
  docs: readonly Pick<DocumentSummary, "tags" | "trashedAt">[],
): readonly TagCountSummary[] {
  const counts = new Map<string, number>();
  for (const doc of docs) {
    if (doc.trashedAt !== null) continue;
    for (const tag of doc.tags) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.tag.localeCompare(b.tag)));
}
