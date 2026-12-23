import {
  CORE_ENTITY_TYPES,
  type DocumentId,
  type DocumentRecord,
  type OutlineNode,
  type TaskId,
  type TaskRecord,
} from "@inkade/core";
import { inkadeQueryKeys, type InkadeClient } from "@inkade/sdk";
import {
  executeReplicaFirstQuery,
  readReplicaDocument,
  readReplicaOutlineNodes,
  readReplicaTask,
  type SyncReplicaQueryContext,
} from "@inkade/client-runtime";
import type { QueryClient } from "@tanstack/react-query";

/**
 * Reads a full document via the local SQLite replica when fresh or offline, falling back to
 * `client.documents.get` on replica miss/staleness without masking authoritative HTTP errors.
 */
export function readDocumentReplicaFirst(params: {
  readonly client: InkadeClient;
  readonly documentId: DocumentId;
  readonly syncCtx?: SyncReplicaQueryContext | null | undefined;
  readonly queryClient?: QueryClient | undefined;
  readonly forceRemote?: boolean | undefined;
}): Promise<DocumentRecord> {
  const { client, documentId, syncCtx, queryClient, forceRemote } = params;
  return executeReplicaFirstQuery<DocumentRecord>({
    syncCtx: syncCtx ?? null,
    entityType: CORE_ENTITY_TYPES.byKey.Document,
    forceRemote,
    readReplica: (replicaStore) => readReplicaDocument(replicaStore, documentId),
    fetchRemote: async () => {
      const doc = await client.documents.get(documentId);
      queryClient?.setQueryData(inkadeQueryKeys.document(documentId), doc);
      return doc;
    },
    emptyErrorMessage: `Document ${documentId} not available in offline replica`,
  });
}

/**
 * Reads active outline nodes for a document via the local SQLite replica when fresh or offline.
 * When online with zero local nodes, verifies the parent document exists in the replica before
 * treating `[]` as authoritative so unhydrated documents still fall back to REST.
 */
export function readOutlineNodesReplicaFirst(params: {
  readonly client: InkadeClient;
  readonly documentId: DocumentId;
  readonly syncCtx?: SyncReplicaQueryContext | null | undefined;
  readonly forceRemote?: boolean | undefined;
}): Promise<readonly OutlineNode[]> {
  const { client, documentId, syncCtx, forceRemote } = params;
  return executeReplicaFirstQuery<readonly OutlineNode[]>({
    syncCtx: syncCtx ?? null,
    entityType: CORE_ENTITY_TYPES.byKey.OutlineNode,
    forceRemote,
    readReplica: async (replicaStore) => {
      const nodes = await readReplicaOutlineNodes(replicaStore, documentId);
      if (nodes.length > 0) return nodes;
      const parentDoc = await replicaStore.getEntity(CORE_ENTITY_TYPES.byKey.Document, documentId);
      return parentDoc ? nodes : null;
    },
    fetchRemote: () => client.outlineNodes.list(documentId),
    emptyErrorMessage: `Outline nodes for ${documentId} not available in offline replica`,
  });
}

/**
 * Reads a task record via the local SQLite replica when fresh or offline, falling back to
 * `client.tasks.get` on replica miss/staleness without masking authoritative HTTP errors.
 */
export function readTaskReplicaFirst(params: {
  readonly client: InkadeClient;
  readonly taskId: TaskId;
  readonly syncCtx?: SyncReplicaQueryContext | null | undefined;
  readonly forceRemote?: boolean | undefined;
}): Promise<TaskRecord> {
  const { client, taskId, syncCtx, forceRemote } = params;
  return executeReplicaFirstQuery<TaskRecord>({
    syncCtx: syncCtx ?? null,
    entityType: CORE_ENTITY_TYPES.byKey.Task,
    forceRemote,
    readReplica: (replicaStore) => readReplicaTask(replicaStore, taskId),
    fetchRemote: () => client.tasks.get(taskId),
    emptyErrorMessage: `Task ${taskId} not available in offline replica`,
  });
}
