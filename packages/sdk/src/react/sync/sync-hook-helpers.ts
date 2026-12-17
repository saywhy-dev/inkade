import type { QueryClient } from "@tanstack/react-query";
import {
  asOutlineNodeId,
  asWorkflowStateId,
  asWorkspaceId,
  createOrderKeyBetween,
  deduplicateTags,
  isPlainRecord,
  normalizeTagKey,
  type DocumentId,
  type DocumentRecord,
  type DocumentTriagePatch,
  type DocumentTriageState,
  type OutlineNode,
  type OutlineNodeId,
  type Space,
  type WorkflowStateCategory,
  type WorkflowStateId,
  type WorkflowStateRecord,
  type WorkspaceId,
} from "@inkade/core";
import type { LocalReplicaStore, StoredSyncEntity } from "@inkade/sync-engine";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { hydrateDocumentListsFromReplica } from "../replica/replica-hydrate.ts";
import {
  buildReplicaEntityRecord,
  readReplicaDocument,
  readReplicaSpaces,
} from "../replica/replica-readers.ts";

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

/**
 * Returns `true` when `latest` in `LocalReplicaStore` has moved past the `previous` snapshot
 * (by higher `version` or higher `syncSeq`), so a pre-enqueue optimistic payload must not overwrite it.
 */
export function hasReplicaEntityAdvanced(
  latest: StoredSyncEntity | null | undefined,
  previous: StoredSyncEntity | null | undefined,
): boolean {
  if (!latest) return false;
  if (!previous) return true;
  const latestVersion =
    isPlainRecord(latest.data) && typeof latest.data.version === "number"
      ? latest.data.version
      : latest.version;
  const previousVersion =
    isPlainRecord(previous.data) && typeof previous.data.version === "number"
      ? previous.data.version
      : previous.version;
  if (latestVersion !== null && previousVersion !== null) {
    if (latestVersion > previousVersion) return true;
    if (latestVersion < previousVersion) return false;
  } else if (latestVersion !== null && previousVersion === null) {
    return true;
  }
  return latest.syncSeq > previous.syncSeq;
}

export async function applyOptimisticDocToCaches(
  queryClient: QueryClient,
  doc: DocumentRecord,
  replicaStore: LocalReplicaStore | null,
): Promise<void> {
  queryClient.setQueryData(inkadeQueryKeys.document(doc.id), doc);
  if (replicaStore) {
    await hydrateDocumentListsFromReplica(queryClient, replicaStore);
  }
  // TanStack Query's default notifyManager batches observer notifications on `setTimeout(cb, 0)`.
  // Yield one macrotask tick so mounted subscribers observe the updated cache before `mutateAsync` resolves.
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

/**
 * Writes an optimistic `DocumentRecord` to `replicaStore` (unless the replica already advanced
 * past `existingEntity` during `enqueueMutation`) and flushes document/list/feed caches.
 */
export async function persistOptimisticDocumentToReplicaAndCaches(params: {
  readonly queryClient: QueryClient;
  readonly replicaStore: LocalReplicaStore | null;
  readonly documentId: DocumentId;
  readonly existingEntity: StoredSyncEntity<DocumentRecord> | null;
  readonly updatedDoc: DocumentRecord;
  readonly nowIso: string;
}): Promise<DocumentRecord> {
  const { queryClient, replicaStore, documentId, existingEntity, updatedDoc, nowIso } = params;
  let resultDoc = updatedDoc;
  if (replicaStore) {
    const latestEntity = await replicaStore.getEntity<DocumentRecord>("document", documentId);
    if (hasReplicaEntityAdvanced(latestEntity, existingEntity)) {
      const latestDoc = await readReplicaDocument(replicaStore, documentId);
      if (latestDoc) {
        resultDoc = latestDoc;
      }
    } else {
      await replicaStore.applyEntriesMonotonic([
        buildReplicaEntityRecord("document", documentId, updatedDoc, {
          existing: latestEntity ?? existingEntity,
          spaceId: updatedDoc.spaceId,
          scopeRootType: "document",
          scopeRootId: updatedDoc.id,
          version: updatedDoc.version,
          updatedAt: nowIso,
        }),
      ]);
    }
  }
  await applyOptimisticDocToCaches(queryClient, resultDoc, replicaStore);
  return resultDoc;
}

const FALLBACK_TASK_STATUS_ID = asWorkflowStateId("wst_unstarted");

export async function resolveTaskStatusIdForCategory(
  replicaStore: LocalReplicaStore | null,
  queryClient: QueryClient,
  categories: readonly WorkflowStateCategory[],
): Promise<WorkflowStateId | null> {
  const candidates: WorkflowStateRecord[] = [];
  if (replicaStore) {
    for (const entry of await replicaStore.listEntities<WorkflowStateRecord>("workflow_state")) {
      if (isPlainRecord(entry.data) && typeof entry.data.id === "string") {
        candidates.push(entry.data);
      }
    }
  }
  if (candidates.length === 0) {
    const cached = queryClient.getQueryData<readonly WorkflowStateRecord[]>(
      inkadeQueryKeys.workflowStates({}),
    );
    if (cached) candidates.push(...cached);
  }
  for (const cat of categories) {
    const defaultMatch = candidates.find((s) => s.category === cat && s.isDefault);
    if (defaultMatch) return defaultMatch.id;
    const anyMatch = candidates.find((s) => s.category === cat);
    if (anyMatch) return anyMatch.id;
  }
  // Never substitute a closed state (completed/canceled) for a state the caller asked for: an
  // explicit `statusId` wins over the `completed`/`canceled` flag on the server, so completing a task
  // with an open state or reopening one with the completed state would silently do nothing.
  // Returning null lets the caller/server resolve its own default state for the transition.
  const acceptsOpenFallback = categories.some(
    (cat) => cat !== "completed" && cat !== "canceled",
  );
  if (!acceptsOpenFallback) {
    return null;
  }
  const openFallback = candidates.find((s) => s.category !== "completed" && s.category !== "canceled");
  return openFallback?.id ?? null;
}

export async function resolveDefaultTaskStatusId(
  replicaStore: LocalReplicaStore | null,
  queryClient: QueryClient,
): Promise<WorkflowStateId> {
  return (
    (await resolveTaskStatusIdForCategory(replicaStore, queryClient, [
      "unstarted",
      "backlog",
      "triage",
    ])) ?? FALLBACK_TASK_STATUS_ID
  );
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
