import type { AdeThreadBinding, DocumentSummary } from "@inkade/core";
import { deriveBindingAttention } from "../inbox/inbox-engine.ts";
import { type EmptyKind, resolveEmptyKind } from "../shell/empty-state-resolver.ts";

export type ThreadsAskView = "all" | "needs_me" | "running" | "stalled" | "failed";

export const PRIMARY_ASK_VIEWS: readonly ThreadsAskView[] = [
  "needs_me",
  "running",
  "all",
];

export const SECONDARY_ASK_VIEWS: readonly ThreadsAskView[] = [
  "stalled",
  "failed",
];

export type VirtualThreadRow =
  | {
      readonly kind: "group";
      readonly key: string;
      readonly title: string;
      readonly count: number;
      readonly isFirst: boolean;
    }
  | {
      readonly kind: "binding";
      readonly key: string;
      readonly binding: AdeThreadBinding;
    };

export type ThreadScopePosture = "read_only" | "approval_gated" | "writable";

export function hasLiveAsk(binding: Pick<AdeThreadBinding, "pendingApproval">): boolean {
  return Boolean(binding.pendingApproval && binding.pendingApproval.decision == null);
}

export function resolveThreadScopePosture(options: {
  readonly scopePermission: string | undefined;
  readonly isReadOnly?: boolean | undefined;
  readonly binding: Pick<AdeThreadBinding, "status" | "pendingApproval">;
}): ThreadScopePosture | null {
  const { scopePermission, isReadOnly = false, binding } = options;
  if (isReadOnly || scopePermission === "read") {
    return "read_only";
  }
  if (!scopePermission) {
    return null;
  }
  if (hasLiveAsk(binding) || binding.status === "waiting_input") {
    return "approval_gated";
  }
  return "writable";
}

function matchesAskView(
  binding: AdeThreadBinding,
  view: ThreadsAskView,
  stalledIds: ReadonlySet<string>,
): boolean {
  if (view === "needs_me") return hasLiveAsk(binding);
  if (view === "running") return binding.status === "running";
  if (view === "stalled") return stalledIds.has(binding.id);
  if (view === "failed") return binding.status === "failed";
  return true;
}

export function resolveThreadsEmptyState(options: {
  readonly totalBindingsCount: number;
  readonly visibleBindingsCount: number;
  readonly kindFilter: string;
  readonly askView: ThreadsAskView;
  readonly searchText: string;
}): EmptyKind {
  const { totalBindingsCount, visibleBindingsCount, kindFilter, askView, searchText } = options;
  const hasAnyBindings = totalBindingsCount > 0;
  const hasActiveFilters = kindFilter !== "all" || askView !== "all";
  const hasQuery = Boolean(searchText.trim());
  return resolveEmptyKind({
    hasData: visibleBindingsCount > 0,
    hasFilters: hasAnyBindings && hasActiveFilters,
    hasQuery: hasAnyBindings && hasQuery,
  });
}

export function buildDocumentTitleMap(
  docs: readonly Pick<DocumentSummary, "id" | "title">[],
  bindings: readonly Pick<AdeThreadBinding, "documentId" | "documentTitle">[],
): ReadonlyMap<string, string> {
  const titles = new Map<string, string>();
  for (const doc of docs) {
    titles.set(doc.id, doc.title);
  }
  for (const binding of bindings) {
    if (binding.documentTitle) {
      titles.set(binding.documentId, binding.documentTitle);
    }
  }
  return titles;
}

export function computeThreadsListModel(options: {
  readonly filteredBindings: readonly AdeThreadBinding[];
  readonly askView: ThreadsAskView;
  readonly docTitlesById: ReadonlyMap<string, string>;
  readonly unboundLabel: string;
}) {
  const { filteredBindings, askView, docTitlesById, unboundLabel } = options;

  const stalledIds = new Set(
    deriveBindingAttention(filteredBindings)
      .filter((item) => item.reason === "stalled" || item.reason === "stuck")
      .map((item) => item.binding.id),
  );

  const askCounts: Record<ThreadsAskView, number> = {
    all: filteredBindings.length,
    needs_me: 0,
    running: 0,
    stalled: 0,
    failed: 0,
  };
  for (const binding of filteredBindings) {
    if (hasLiveAsk(binding)) askCounts.needs_me += 1;
    if (binding.status === "running") askCounts.running += 1;
    if (binding.status === "failed") askCounts.failed += 1;
    if (stalledIds.has(binding.id)) askCounts.stalled += 1;
  }

  const visibleBindings = filteredBindings.filter((binding) =>
    matchesAskView(binding, askView, stalledIds),
  );

  const byDoc = new Map<string, AdeThreadBinding[]>();
  for (const binding of visibleBindings) {
    const items = byDoc.get(binding.documentId) ?? [];
    items.push(binding);
    byDoc.set(binding.documentId, items);
  }

  const groups = [...byDoc.entries()]
    .map(([documentId, items]) => {
      const latest = items.reduce(
        (max, binding) => (binding.lastSyncedAt > max ? binding.lastSyncedAt : max),
        "",
      );
      return {
        documentId,
        title: docTitlesById.get(documentId) ?? unboundLabel,
        latest,
        items: [...items].sort((a, b) => {
          const rank = (binding: AdeThreadBinding): number =>
            hasLiveAsk(binding) ? 0 : binding.status === "running" ? 1 : 2;
          const byRank = rank(a) - rank(b);
          if (byRank !== 0) return byRank;
          return a.lastSyncedAt < b.lastSyncedAt ? 1 : -1;
        }),
      };
    })
    .sort((a, b) => (a.latest < b.latest ? 1 : -1));

  const flatRows: VirtualThreadRow[] = [];
  groups.forEach((group, groupIndex) => {
    flatRows.push({
      kind: "group",
      key: `group:${group.documentId}`,
      title: group.title,
      count: group.items.length,
      isFirst: groupIndex === 0,
    });
    for (const binding of group.items) {
      flatRows.push({
        kind: "binding",
        key: binding.id,
        binding,
      });
    }
  });

  return {
    askCounts,
    visibleBindings,
    flatRows,
  };
}
