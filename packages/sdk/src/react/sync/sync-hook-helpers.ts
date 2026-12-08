import type { QueryClient } from "@tanstack/react-query";
import {
  asOutlineNodeId,
  asWorkspaceId,
  createOrderKeyBetween,
  deduplicateTags,
  isPlainRecord,
  normalizeTagKey,
  type DocumentRecord,
  type DocumentTriagePatch,
  type DocumentTriageState,
  type MarkdownTaskPatch,
  type OutlineNode,
  type OutlineNodeId,
  type Space,
  type UpdateTaskInput,
  type WorkspaceId,
} from "@inkade/core";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { hydrateDocumentListsFromReplica } from "../replica/replica-hydrate.ts";
import { readReplicaSpaces } from "../replica/replica-readers.ts";

const DEFAULT_WORKSPACE_ID = asWorkspaceId("ws_default");

export async function resolveWorkspaceId(
  replicaStore: LocalReplicaStore | null,
  queryClient: QueryClient,
): Promise<WorkspaceId> {
  const whoami = queryClient.getQueryData<{ readonly workspaceId?: WorkspaceId }>(
    inkadeQueryKeys.whoami(),
  );
  if (whoami?.workspaceId) return whoami.workspaceId;

  if (replicaStore) {
    const workspaces = await replicaStore.listEntities<{ readonly id: WorkspaceId }>("workspace");
    const firstWs = workspaces[0];
    if (firstWs && isPlainRecord(firstWs.data) && typeof firstWs.data.id === "string") {
      return asWorkspaceId(firstWs.data.id);
    }
    const spaces = await readReplicaSpaces(replicaStore, { includeArchived: true });
    if (spaces[0]?.workspaceId) return spaces[0].workspaceId;
  }

  const cachedSpaces = queryClient.getQueryData<readonly Space[]>(inkadeQueryKeys.spaces(false));
  if (cachedSpaces?.[0]?.workspaceId) return cachedSpaces[0].workspaceId;
  return DEFAULT_WORKSPACE_ID;
}

export function compareOrderKeyAndId(a: OutlineNode, b: OutlineNode): number {
  if (a.orderKey < b.orderKey) return -1;
  if (a.orderKey > b.orderKey) return 1;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

export function computeSiblingOrderKey(
  allNodes: ReadonlyMap<OutlineNodeId, OutlineNode>,
  parentNodeId: OutlineNodeId | null,
  afterNodeId: OutlineNodeId | null | undefined,
  beforeNodeId: OutlineNodeId | null | undefined,
  explicitKey: string | undefined,
  excludeId?: OutlineNodeId,
): string {
  if (explicitKey !== undefined) return explicitKey;

  const siblings = [...allNodes.values()]
    .filter(
      (n) =>
        n.deletedAt === null &&
        n.parentNodeId === parentNodeId &&
        (excludeId === undefined || n.id !== excludeId),
    )
    .sort(compareOrderKeyAndId);

  const afterIdx =
    afterNodeId !== undefined && afterNodeId !== null
      ? siblings.findIndex((s) => s.id === afterNodeId)
      : -1;
  const beforeIdx =
    beforeNodeId !== undefined && beforeNodeId !== null
      ? siblings.findIndex((s) => s.id === beforeNodeId)
      : -1;

  if (afterIdx >= 0 && beforeIdx >= 0 && afterIdx < beforeIdx) {
    return createOrderKeyBetween(
      siblings[afterIdx]?.orderKey ?? null,
      siblings[beforeIdx]?.orderKey ?? null,
    );
  }
  if (afterIdx >= 0) {
    return createOrderKeyBetween(
      siblings[afterIdx]?.orderKey ?? null,
      siblings[afterIdx + 1]?.orderKey ?? null,
    );
  }
  if (beforeIdx >= 0) {
    return createOrderKeyBetween(
      beforeIdx > 0 ? (siblings[beforeIdx - 1]?.orderKey ?? null) : null,
      siblings[beforeIdx]?.orderKey ?? null,
    );
  }
  const lastSibling = siblings[siblings.length - 1];
  return createOrderKeyBetween(lastSibling?.orderKey ?? null, null);
}

export function resolveMappedNodeId(
  rawId: string | null | undefined,
  tempIdMap: Readonly<Record<string, OutlineNodeId>>,
): OutlineNodeId | null {
  if (rawId === undefined || rawId === null) return null;
  return tempIdMap[rawId] ?? asOutlineNodeId(rawId);
}

export function collectSubtreeNodeIds(
  rootId: OutlineNodeId,
  nodesById: ReadonlyMap<OutlineNodeId, OutlineNode>,
): OutlineNodeId[] {
  const collected: OutlineNodeId[] = [];
  const queue: OutlineNodeId[] = [rootId];
  const seen = new Set<OutlineNodeId>();

  while (queue.length > 0) {
    const currentId = queue.shift();
    if (!currentId || seen.has(currentId)) continue;
    seen.add(currentId);
    collected.push(currentId);
    for (const candidate of nodesById.values()) {
      if (candidate.parentNodeId === currentId && !seen.has(candidate.id)) {
        queue.push(candidate.id);
      }
    }
  }
  return collected;
}

export function applyOptimisticDocToCaches(
  queryClient: QueryClient,
  doc: DocumentRecord,
  replicaStore: LocalReplicaStore | null,
): Promise<void> {
  queryClient.setQueryData(inkadeQueryKeys.document(doc.id), doc);
  if (replicaStore) {
    return hydrateDocumentListsFromReplica(queryClient, replicaStore);
  }
  return Promise.resolve();
}

export function mapUpdateTaskInputToMarkdownPatch(patch: UpdateTaskInput): MarkdownTaskPatch {
  const completed = patch.completed ?? patch.checked;
  return {
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.contentMarkdown !== undefined ? { contentMarkdown: patch.contentMarkdown } : {}),
    ...(completed !== undefined ? { completed } : {}),
    ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
    ...(patch.scheduledDate !== undefined ? { scheduledDate: patch.scheduledDate } : {}),
    ...(patch.scheduledStartMin !== undefined ? { scheduledStartMin: patch.scheduledStartMin } : {}),
    ...(patch.durationMin !== undefined ? { durationMin: patch.durationMin } : {}),
    ...(patch.dueDate !== undefined ? { dueDate: patch.dueDate } : {}),
    ...(patch.recurrenceRule !== undefined ? { recurrenceRule: patch.recurrenceRule } : {}),
  };
}

export function mergeDocumentTags(
  existingTags: readonly string[],
  addTags: readonly string[] | undefined,
  removeTags: readonly string[] | undefined,
): string[] {
  const removeSet = new Set((removeTags ?? []).map(normalizeTagKey));
  const kept = existingTags.filter((tag) => !removeSet.has(normalizeTagKey(tag)));
  return deduplicateTags([...kept, ...(addTags ?? [])]);
}

export function mergeDocumentProperties(
  existing: Record<string, unknown> | null | undefined,
  patch: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...(existing ?? {}) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined) delete next[key];
    else next[key] = value;
  }
  return next;
}

export function mergeDocumentTriage(
  existing: DocumentTriageState | undefined,
  patch: DocumentTriagePatch,
): DocumentTriageState {
  return {
    archived: patch.archived ?? existing?.archived ?? false,
    snoozedUntil:
      patch.snoozedUntil !== undefined ? patch.snoozedUntil : (existing?.snoozedUntil ?? null),
    markedUnread: patch.markedUnread ?? existing?.markedUnread ?? false,
    noteMarkdown:
      patch.noteMarkdown !== undefined ? patch.noteMarkdown : (existing?.noteMarkdown ?? null),
  };
}
