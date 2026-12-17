import {
  asDocumentId,
  asOutlineNodeId,
  asProjectId,
  asSpaceId,
  asTaskId,
  isPlainRecord,
  type AdeThreadBinding,
  type DocumentSummary,
  type EntityRef,
  type OutlineNodeId,
  type ProjectRecord,
  type TaskRecord,
} from "@inkade/core";
import { readBindingHeadingSlug, readBindingQuote } from "@inkade/editor/core";
import { deriveBindingAttention } from "../inbox/inbox-engine.ts";
import type { AppNavigationAdapter } from "../shell/navigation.ts";

export type ThreadsEmptyStateKind =
  | "none"
  | "loading"
  | "error"
  | "no_threads_yet"
  | "queue_clear"
  | "filtered_empty";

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

export interface ThreadTokenScopeShield {
  readonly posture: ThreadScopePosture;
  readonly allSpaces: boolean;
  readonly spaceCount: number | null;
  readonly denyHardDelete: boolean;
}

export function getBindingEntityKey(binding: Pick<AdeThreadBinding, "target">): string {
  return `${binding.target.entityType}:${binding.target.entityId}`;
}

export function getBindingNodeId(
  binding: Pick<AdeThreadBinding, "target" | "anchor">,
): OutlineNodeId | null {
  if (binding.target.entityType === "outline_node") {
    return asOutlineNodeId(binding.target.entityId);
  }
  if (isPlainRecord(binding.anchor) && typeof binding.anchor.nodeId === "string" && binding.anchor.nodeId.trim()) {
    return asOutlineNodeId(binding.anchor.nodeId);
  }
  return null;
}

export function getBindingQuote(binding: Pick<AdeThreadBinding, "anchor">): string | null {
  return readBindingQuote(binding);
}

export function getBindingHeadingSlug(binding: Pick<AdeThreadBinding, "anchor">): string | null {
  return readBindingHeadingSlug(binding);
}

export function openBindingTarget(
  binding: Pick<AdeThreadBinding, "target" | "anchor">,
  navigation: AppNavigationAdapter,
): void {
  const { target, anchor } = binding;
  const anchorDocId =
    isPlainRecord(anchor) && typeof anchor.documentId === "string" && anchor.documentId.trim()
      ? asDocumentId(anchor.documentId)
      : null;
  const anchorNodeId = getBindingNodeId(binding);

  switch (target.entityType) {
    case "document":
      navigation.openDocument(asDocumentId(target.entityId), {
        ...(anchorNodeId ? { nodeId: anchorNodeId } : {}),
      });
      return;
    case "outline_node":
      if (anchorDocId) {
        navigation.openDocument(anchorDocId, { nodeId: asOutlineNodeId(target.entityId) });
      } else {
        navigation.openDaily(undefined, { nodeId: asOutlineNodeId(target.entityId) });
      }
      return;
    case "task":
      navigation.openTasks({ taskId: asTaskId(target.entityId) });
      return;
    case "project":
      navigation.openProject(asProjectId(target.entityId));
      return;
    case "space":
      navigation.openSpace(asSpaceId(target.entityId));
      return;
    default:
      if (anchorDocId) {
        navigation.openDocument(anchorDocId);
      } else {
        navigation.openLibrary();
      }
  }
}

export function openConflictTarget(
  target: EntityRef,
  nodeId: OutlineNodeId | null,
  navigation: AppNavigationAdapter,
): void {
  switch (target.entityType) {
    case "document":
      navigation.openDocument(asDocumentId(target.entityId), {
        ...(nodeId ? { nodeId } : {}),
      });
      return;
    case "task":
      navigation.openTasks({ taskId: asTaskId(target.entityId) });
      return;
    case "project":
      navigation.openProject(asProjectId(target.entityId));
      return;
    case "space":
      navigation.openSpace(asSpaceId(target.entityId));
      return;
    default:
      navigation.openLibrary();
  }
}

export function hasLiveAsk(binding: Pick<AdeThreadBinding, "pendingApproval">): boolean {
  return Boolean(binding.pendingApproval && binding.pendingApproval.decision == null);
}

/**
 * Derives the external thread binding's scope shield strictly from server-projected
 * `binding.tokenScopeSummary`. Returns `null` when unavailable so viewer `whoami`
 * permissions are never misrepresented as the external agent thread's scope.
 */
export function resolveThreadTokenScopeShield(
  binding: Pick<AdeThreadBinding, "tokenScopeSummary" | "status" | "pendingApproval">,
): ThreadTokenScopeShield | null {
  const summary = binding.tokenScopeSummary;
  if (!summary) {
    return null;
  }
  let posture: ThreadScopePosture;
  if (summary.readOnly || summary.permission === "read" || summary.permission === "append") {
    posture = "read_only";
  } else if (hasLiveAsk(binding) || binding.status === "waiting_input") {
    posture = "approval_gated";
  } else {
    posture = "writable";
  }
  return {
    posture,
    allSpaces: summary.allSpaces,
    spaceCount: summary.allSpaces ? null : summary.spaceCount,
    denyHardDelete: summary.denyHardDelete,
  };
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
  readonly isPending?: boolean | undefined;
  readonly isError?: boolean | undefined;
}): ThreadsEmptyStateKind {
  const {
    totalBindingsCount,
    visibleBindingsCount,
    kindFilter,
    searchText,
    isPending = false,
    isError = false,
  } = options;
  if (isPending) return "loading";
  if (isError && visibleBindingsCount === 0) return "error";
  if (visibleBindingsCount > 0) return "none";
  if (totalBindingsCount === 0) return "no_threads_yet";
  const hasActiveFilters = kindFilter !== "all" || searchText.trim().length > 0;
  return hasActiveFilters ? "filtered_empty" : "queue_clear";
}

export function buildEntityTitleMap(params: {
  readonly docs: readonly Pick<DocumentSummary, "id" | "title">[];
  readonly bindings: readonly Pick<AdeThreadBinding, "target" | "targetTitle">[];
  readonly tasks?: readonly Pick<TaskRecord, "id" | "title" | "taskKey">[] | undefined;
  readonly projects?: readonly Pick<ProjectRecord, "id" | "name">[] | undefined;
}): ReadonlyMap<string, string> {
  const titles = new Map<string, string>();
  for (const doc of params.docs) {
    titles.set(`document:${doc.id}`, doc.title);
  }
  for (const task of params.tasks ?? []) {
    titles.set(`task:${task.id}`, task.taskKey ? `${task.taskKey} · ${task.title}` : task.title);
  }
  for (const project of params.projects ?? []) {
    titles.set(`project:${project.id}`, project.name);
  }
  for (const binding of params.bindings) {
    if (binding.targetTitle) {
      titles.set(getBindingEntityKey(binding), binding.targetTitle);
    }
  }
  return titles;
}

export function computeThreadsListModel(options: {
  readonly filteredBindings: readonly AdeThreadBinding[];
  readonly askView: ThreadsAskView;
  readonly entityTitlesByKey: ReadonlyMap<string, string>;
  readonly unboundLabel: string;
}) {
  const { filteredBindings, askView, entityTitlesByKey, unboundLabel } = options;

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

  const byEntity = new Map<string, AdeThreadBinding[]>();
  for (const binding of visibleBindings) {
    const key = getBindingEntityKey(binding);
    const items = byEntity.get(key) ?? [];
    items.push(binding);
    byEntity.set(key, items);
  }

  const groups = [...byEntity.entries()]
    .map(([entityKey, items]) => {
      const latest = items.reduce(
        (max, binding) => (binding.lastSyncedAt > max ? binding.lastSyncedAt : max),
        "",
      );
      return {
        entityKey,
        title: entityTitlesByKey.get(entityKey) ?? unboundLabel,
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
      key: `group:${group.entityKey}`,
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
