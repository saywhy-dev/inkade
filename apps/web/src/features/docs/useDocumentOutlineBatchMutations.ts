import type {
  BatchOutlineNodesResult,
  DocumentId,
  DocumentRecord,
  OutlineBatchOperation,
  OutlineNode,
} from "@inkade/core";
import { withOutlineBatchBaselines } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  isOfflineOrNetworkFailure,
  useInkadeClient,
  useLocalFirstOutlineBatch,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { recordContinueLastOutlineFromBatch } from "../../lib/continue-last-record.ts";
import { resolveNewDocWorkspaceScope } from "../shell/new-doc-draft.ts";
import {
  executeOutlineBatchWithUnloadSupport,
  usePageUnloadingRef,
} from "../shell/unload-draft-persistence.ts";
import { runDocOutlineBatch } from "./document-mutation-helpers.ts";
import { isSyncOfflineNow } from "../shared/mutation-helpers.ts";

export interface UseDocumentOutlineBatchMutationsOptions {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly documentId?: DocumentId | undefined;
  readonly doc: DocumentRecord | null;
  readonly splitDocId: DocumentId | null;
  readonly ensureMaterializedDoc?:
    | ((overrides?: {
        readonly kind?: "article" | "outline" | undefined;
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
  splitDocId,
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
      const result = await executeOutlineBatchWithUnloadSupport({
        client,
        documentId: resolvedDocId,
        operations,
        isUnloading: isUnloadingRef.current,
        isOffline: isSyncOfflineNow(engine),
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
              void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.document(resolvedDocId) }),
            onFullFailureInvalidate: () =>
              void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.outlineNodes(resolvedDocId) }),
            t,
          }),
        runOfflineBatch: engine ? runOfflineBatch : undefined,
        flushLocalDrafts: engine ? () => engine.flushLocalDraftsNow() : undefined,
        isNetworkFailure: (err) => Boolean(engine && isOfflineOrNetworkFailure(err, engine)),
      });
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

  const handleSplitOutlineBatch = useCallback(
    async (operations: readonly OutlineBatchOperation[]): Promise<BatchOutlineNodesResult | void> => {
      if (!splitDocId) return;
      return runDocOutlineBatch({
        execute: () => client.outlineNodes.batch({ documentId: splitDocId, operations: [...operations] }),
        applyNodesToCache: (nodes) => queryClient.setQueryData(inkadeQueryKeys.outlineNodes(splitDocId), nodes),
        onFullFailureInvalidate: () =>
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.outlineNodes(splitDocId) }),
        t,
      });
    },
    [client.outlineNodes, queryClient, splitDocId, t],
  );

  return { handlePrimaryOutlineBatch, handleSplitOutlineBatch };
}
