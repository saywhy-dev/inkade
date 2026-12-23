import { invalidateQueryKey } from "../../lib/query-invalidation.ts";
import type {
  BatchOutlineNodesResult,
  DocumentId,
  DocumentRecord,
  OutlineBatchOperation,
  OutlineNode, EditableDocumentKind
} from "@inkade/core";
import { withOutlineBatchBaselines } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  isOfflineOrNetworkFailure,
  useLocalFirstOutlineBatch,
  useOptionalSyncEngine,
} from "@inkade/client-runtime";
import { useInkadeClient } from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { recordContinueLastOutlineFromBatch } from "../../lib/continue-last-record.ts";
import { resolveNewDocWorkspaceScope } from "../shell/new-doc-draft.ts";
import {
  executeOutlineBatchWithUnloadSupport,
  usePageUnloadingRef,
} from "../shell/unload-draft-persistence.ts";
import {
  clearWebOutlineEmergencyOps,
  recordWebOutlineEmergencyOps,
} from "../shell/web-draft-safety-store.ts";
import { runDocOutlineBatch } from "./document-mutation-helpers.ts";
import { isSyncOfflineNow } from "../shared/mutation-helpers.ts";

export interface UseDocumentOutlineBatchMutationsOptions {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly documentId?: DocumentId | undefined;
  readonly doc: DocumentRecord | null;
  readonly splitDocId: DocumentId | null;
  readonly ensureMaterializedDoc?:
    | ((overrides?: {
        readonly kind?: EditableDocumentKind | undefined;
        readonly title?: string | undefined;
        readonly contentMarkdown?: string | undefined;
      }) => Promise<DocumentRecord | null>)
    | undefined;
  readonly onOutlineDraftSnapshot?:
    | ((operations: readonly OutlineBatchOperation[]) => void)
    | undefined;
}

export function useDocumentOutlineBatchMutations({
  t,
  documentId,
  doc,
  ensureMaterializedDoc,
  onOutlineDraftSnapshot,
}: UseDocumentOutlineBatchMutationsOptions) {
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const localOutlineBatch = useLocalFirstOutlineBatch();
  const queryClient = useQueryClient();
  const workspaceScope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);
  const isUnloadingRef = usePageUnloadingRef();

  const handlePrimaryOutlineBatch = useCallback(
    async (operations: readonly OutlineBatchOperation[]): Promise<BatchOutlineNodesResult | void> => {
      if (!doc) return;
      if (!documentId) {
        onOutlineDraftSnapshot?.(operations);
        if (isUnloadingRef.current) return;
      }
      const resolvedDocId = documentId ?? (await ensureMaterializedDoc?.({ kind: "outline" }))?.id;
      if (!resolvedDocId) return;
      const engine = syncCtx?.engine ?? null;
      const runOfflineBatch = async (): Promise<BatchOutlineNodesResult> => {
        const res = await localOutlineBatch.mutateAsync({ documentId: resolvedDocId, operations });
        queryClient.setQueryData(inkadeQueryKeys.outlineNodes(resolvedDocId), res.nodes);
        return {
          documentId: resolvedDocId,
          tempIdMap: res.tempIdMap,
          created: [],
          updated: [],
          moved: [],
          deletedIds: [],
          nodes: res.nodes,
        };
      };
      const currentNodes =
        queryClient.getQueryData<readonly OutlineNode[]>(inkadeQueryKeys.outlineNodes(resolvedDocId)) ?? [];
      const baselineOperations = withOutlineBatchBaselines(operations, currentNodes);
      let result: BatchOutlineNodesResult | void;
      if (engine) {
        // Single-track Local-First: when SyncEngine is mounted, always write through Outbox + Replica.
        if (isUnloadingRef.current) {
          recordWebOutlineEmergencyOps(workspaceScope, resolvedDocId, operations, currentNodes);
        }
        result = await runOfflineBatch();
        if (isUnloadingRef.current) {
          await engine.flushLocalDraftsNow();
        }
        clearWebOutlineEmergencyOps(workspaceScope, resolvedDocId);
      } else {
        result = await executeOutlineBatchWithUnloadSupport({
          client,
          documentId: resolvedDocId,
          operations,
          isUnloading: isUnloadingRef.current,
          isOffline: isSyncOfflineNow(null),
          workspaceScope,
          currentNodes,
          applyNodesToCache: (nodes) =>
            queryClient.setQueryData(inkadeQueryKeys.outlineNodes(resolvedDocId), nodes),
          executeOnlineBatch: () =>
            runDocOutlineBatch({
              execute: () =>
                client.outlineNodes.batch({ documentId: resolvedDocId, operations: [...baselineOperations] }),
              applyNodesToCache: (nodes) =>
                queryClient.setQueryData(inkadeQueryKeys.outlineNodes(resolvedDocId), nodes),
              onPartialOrSuccessInvalidate: () =>
                void invalidateQueryKey(queryClient, inkadeQueryKeys.document(resolvedDocId)),
              onFullFailureInvalidate: () =>
                void invalidateQueryKey(queryClient, inkadeQueryKeys.outlineNodes(resolvedDocId)),
              t,
            }),
          isNetworkFailure: (err) => isOfflineOrNetworkFailure(err, null),
        });
      }
      if (result) {
        recordContinueLastOutlineFromBatch({
          client,
          queryClient,
          documentId: resolvedDocId,
          operations,
          tempIdMap: result.tempIdMap,
        });
      }
      return result;
    },
    [
      client,
      doc,
      documentId,
      ensureMaterializedDoc,
      isUnloadingRef,
      localOutlineBatch,
      onOutlineDraftSnapshot,
      queryClient,
      syncCtx?.engine,
      t,
      workspaceScope,
    ],
  );

  return { handlePrimaryOutlineBatch };
}
