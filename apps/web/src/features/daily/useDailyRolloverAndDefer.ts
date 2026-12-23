import type {
  DocumentId,
  DocumentRecord,
  OutlineBatchOperation,
  OutlineNode,
  OutlineNodeId,
} from "@inkade/core";
import type { OutlineDeferTarget } from "@inkade/editor";
import type { useInkadeTranslation } from "@inkade/i18n";
import { type DailyOutlineResponse, inkadeQueryKeys, OutlineBatchChunkError } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useLocalFirstOutlineBatch, useOptionalSyncEngine } from "@inkade/client-runtime";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback } from "react";
import { buildClonedSubtreesBatchOps, computeDeferTargetDate } from "../shell/daily-studio.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useBoundMutation } from "../shell/useBoundMutation.ts";
import { markRolloverDismissedForDoc } from "./daily-storage.ts";
import { appendRolloverOriginBacklink } from "./daily-outline-helpers.ts";
import { DOCUMENT_KINDS } from "@inkade/core";

type RolloverBoundState = {
  readonly activeDate: string;
  readonly dailyDocId: DocumentId | null;
  readonly prevOutlineDocId: DocumentId | null;
  readonly prevOutlineDate: string | null;
  readonly rolloverTodos: readonly OutlineNode[];
};

function collectSourceNodesForRollover(
  queryClient: QueryClient,
  sourceDocId: DocumentId | null,
  rolloverTodos: readonly OutlineNode[],
): OutlineNode[] {
  const cachedOutlineNodes = sourceDocId
    ? queryClient.getQueryData<readonly OutlineNode[]>(inkadeQueryKeys.outlineNodes(sourceDocId))
    : undefined;
  const cachedDailyNodes = sourceDocId
    ? queryClient
        .getQueriesData<DailyOutlineResponse>({ queryKey: inkadeQueryKeys.dailyPrefix() })
        .find(([, data]) => data?.document.id === sourceDocId)?.[1]?.nodes
    : undefined;
  const mergedById = new Map<OutlineNodeId, OutlineNode>();
  for (const node of cachedOutlineNodes ?? cachedDailyNodes ?? []) mergedById.set(node.id, node);
  for (const todo of rolloverTodos) {
    if (!mergedById.has(todo.id)) mergedById.set(todo.id, todo);
  }
  return [...mergedById.values()];
}

interface OutlineBatchExecutionResult {
  readonly tempIdMap: Readonly<Record<string, OutlineNodeId>>;
  readonly nodes: readonly OutlineNode[];
  readonly created?: readonly OutlineNode[] | undefined;
}

type ExecuteOutlineBatch = (
  documentId: DocumentId,
  operations: readonly OutlineBatchOperation[],
) => Promise<OutlineBatchExecutionResult>;

async function compensateClonedTargetNodes(params: {
  readonly executeBatch: ExecuteOutlineBatch;
  readonly targetDocId: DocumentId;
  readonly createOps: readonly OutlineBatchOperation[];
  readonly targetResult: OutlineBatchExecutionResult;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}): Promise<void> {
  const createdIds: OutlineNodeId[] = [];
  const seen = new Set<OutlineNodeId>();
  for (const op of params.createOps) {
    if (op.op !== "create") continue;
    const mapped = op.tempId ? params.targetResult.tempIdMap[op.tempId] : undefined;
    if (mapped && !seen.has(mapped)) {
      seen.add(mapped);
      createdIds.push(mapped);
    }
  }
  if (createdIds.length === 0 && params.targetResult.created) {
    for (const node of params.targetResult.created) {
      if (!seen.has(node.id)) {
        seen.add(node.id);
        createdIds.push(node.id);
      }
    }
  }
  if (createdIds.length === 0) return;
  try {
    await params.executeBatch(
      params.targetDocId,
      createdIds.map((nodeId) => ({ op: "delete" as const, nodeId })),
    );
  } catch (err) {
    inkadeNotifier.warning(
      params.t("daily.clonedNodeCompensationFailed"),
      err instanceof Error ? err.message : undefined,
    );
  }
}

function useDailyRolloverMutations(params: {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly bound: RolloverBoundState;
  readonly currentDocId: DocumentId | null;
  readonly dismissRolloverForTarget: (targetDocId: DocumentId | null, currentDocId: DocumentId | null) => void;
}) {
  const { t, bound, currentDocId, dismissRolloverForTarget } = params;
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const localOutlineBatch = useLocalFirstOutlineBatch();
  const queryClient = useQueryClient();

  const rolloverAllMutation = useBoundMutation<readonly OutlineNode[], Error, void, RolloverBoundState>({
    bound,
    mutationFn: async (_input, currentBound) => {
      if (!currentBound.prevOutlineDocId || !currentBound.dailyDocId) return [];
      const rolled = await client.outlineNodes.rollover(currentBound.prevOutlineDocId, currentBound.dailyDocId);
      if (currentBound.prevOutlineDate && rolled.length > 0) {
        const rolledIds = new Set(rolled.map((node) => node.id));
        const backlinkOps = rolled
          .filter((node) => node.parentNodeId === null || !rolledIds.has(node.parentNodeId))
          .flatMap((node) => {
            const nextMarkdown = appendRolloverOriginBacklink(node.contentMarkdown, currentBound.prevOutlineDate);
            if (nextMarkdown === node.contentMarkdown) return [];
            return [{ op: "update" as const, nodeId: node.id, contentMarkdown: nextMarkdown }];
          });
        if (backlinkOps.length > 0) {
          try {
            if (syncCtx?.engine) {
              await localOutlineBatch.mutateAsync({ documentId: currentBound.dailyDocId, operations: backlinkOps });
            } else {
              await client.outlineNodes.batch({ documentId: currentBound.dailyDocId, operations: backlinkOps });
            }
          } catch {
            inkadeNotifier.warning(t("daily.rolloverBacklinkWarning"));
          }
        }
      }
      return rolled;
    },
    successTitle: (rolled) => t("daily.rolledOverCount", { count: rolled.length }),
    errorTitle: () => t("daily.rolloverFailed"),
    onSuccess: (_rolled, _input, _ctx, currentBound) => {
      dismissRolloverForTarget(currentBound.dailyDocId, currentDocId);
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(currentBound.activeDate) });
      if (currentBound.prevOutlineDocId) {
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.outlineNodes(currentBound.prevOutlineDocId) });
      }
    },
  });

  const rolloverSelectedMutation = useBoundMutation<void, Error, readonly OutlineNodeId[], RolloverBoundState>({
    bound,
    mutationFn: async (nodeIds, currentBound) => {
      const targetDocId = currentBound.dailyDocId;
      const sourceDocId = currentBound.prevOutlineDocId;
      if (!targetDocId || nodeIds.length === 0) return;

      const sourceNodes = collectSourceNodesForRollover(queryClient, sourceDocId, currentBound.rolloverTodos);
      const { operations: rawOperations, clonedSourceNodeIds } = buildClonedSubtreesBatchOps(
        sourceNodes,
        nodeIds,
        { tempIdPrefix: "rollover" },
      );
      const operations = rawOperations.map((op) => {
        if (op.op === "create" && op.parentNodeId === null) {
          return {
            ...op,
            contentMarkdown: appendRolloverOriginBacklink(op.contentMarkdown, currentBound.prevOutlineDate),
          };
        }
        return op;
      });
      if (operations.length === 0) return;

      const execBatch: ExecuteOutlineBatch = async (docId, ops) =>
        syncCtx?.engine
          ? localOutlineBatch.mutateAsync({ documentId: docId, operations: [...ops] })
          : client.outlineNodes.batch({ documentId: docId, operations: [...ops] });

      const targetResult = await execBatch(targetDocId, operations);
      if (sourceDocId && clonedSourceNodeIds.length > 0) {
        try {
          await execBatch(
            sourceDocId,
            clonedSourceNodeIds.map((nodeId) => ({ op: "update" as const, nodeId, rolledOverToDocId: targetDocId })),
          );
        } catch (markErr) {
          await compensateClonedTargetNodes({
            executeBatch: execBatch,
            targetDocId,
            createOps: operations,
            targetResult,
            t,
          });
          throw markErr;
        }
      }
    },
    successTitle: (_data, nodeIds) => t("daily.carriedOverCount", { count: new Set(nodeIds).size }),
    onSuccess: (_data, _nodeIds, _ctx, currentBound) => {
      dismissRolloverForTarget(currentBound.dailyDocId, currentDocId);
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(currentBound.activeDate) });
      if (currentBound.prevOutlineDocId) {
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.outlineNodes(currentBound.prevOutlineDocId) });
      }
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
    },
    onError: (err, _nodeIds, _ctx, currentBound) => {
      if (err instanceof OutlineBatchChunkError && err.partialResult.documentId !== null) {
        if (err.partialResult.documentId === currentBound.dailyDocId) {
          queryClient.setQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(currentBound.activeDate), (prev) =>
            prev ? { ...prev, nodes: err.partialResult.nodes } : prev,
          );
        } else if (currentBound.prevOutlineDocId && err.partialResult.documentId === currentBound.prevOutlineDocId) {
          queryClient.setQueryData(inkadeQueryKeys.outlineNodes(currentBound.prevOutlineDocId), err.partialResult.nodes);
        }
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(currentBound.activeDate) });
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
        inkadeNotifier.error(t("daily.batchPartialSaveFailed", { committed: err.failedChunkIndex, total: err.totalChunks }), err);
        return;
      }
      inkadeNotifier.error(t("daily.carryOverFailed"), err);
    },
  });

  return { rolloverAllMutation, rolloverSelectedMutation };
}

function useDailyDeferNodeHandler(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  setExtraRolloverDatesById: React.Dispatch<React.SetStateAction<Map<DocumentId, string>>>,
) {
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const localOutlineBatch = useLocalFirstOutlineBatch();
  const queryClient = useQueryClient();

  return useCallback(
    async (
      sourceDocumentId: DocumentId,
      sourceDate: string,
      sourceNodes: readonly OutlineNode[],
      node: OutlineNode,
      target: OutlineDeferTarget,
    ): Promise<{ readonly targetDocId: DocumentId; readonly targetDate: string } | void> => {
      const targetDate = computeDeferTargetDate(sourceDate, target);
      const invalidateTargetAndWorkspace = () => {
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(targetDate) });
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documents({ kind: DOCUMENT_KINDS.byKey.Outline }) });
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
      };
      const notifyPartialChunk = (dateKey: string, err: OutlineBatchChunkError) => {
        queryClient.setQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(dateKey), (prev) =>
          prev ? { ...prev, nodes: err.partialResult.nodes } : prev,
        );
        inkadeNotifier.error(t("daily.batchPartialSaveFailed", { committed: err.failedChunkIndex, total: err.totalChunks }), err);
      };

      const executeOutlineBatch = async (
        documentId: DocumentId,
        operations: readonly OutlineBatchOperation[],
        dailyDate?: string,
      ): Promise<OutlineBatchExecutionResult> =>
        syncCtx?.engine
          ? localOutlineBatch.mutateAsync({
              documentId,
              ...(dailyDate ? { dailyDate } : {}),
              operations: [...operations],
            })
          : client.outlineNodes.batch({ documentId, operations: [...operations] });

      let targetDocId: DocumentId;
      let clonedSourceNodeIds: readonly OutlineNodeId[] = [];
      let clonedOperations: readonly OutlineBatchOperation[] = [];
      let targetResult: OutlineBatchExecutionResult | null = null;
      try {
        const latestSourceNodes =
          queryClient.getQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(sourceDate))?.nodes ?? sourceNodes;
        const targetDaily = await client.documents.getDaily(targetDate);
        targetDocId = targetDaily.document.id;
        const cloned = buildClonedSubtreesBatchOps(latestSourceNodes, [node], { tempIdPrefix: "defer" });
        clonedSourceNodeIds = cloned.clonedSourceNodeIds;
        clonedOperations = cloned.operations;
        if (cloned.operations.length > 0) {
          targetResult = await executeOutlineBatch(targetDocId, cloned.operations, targetDate);
        }
      } catch (err) {
        if (err instanceof OutlineBatchChunkError && err.partialResult.documentId !== null) {
          notifyPartialChunk(targetDate, err);
          invalidateTargetAndWorkspace();
          return undefined;
        }
        inkadeNotifier.error(t("outline.deferFailedToast"), err);
        return undefined;
      }

      const idsToMark = clonedSourceNodeIds.length > 0 ? clonedSourceNodeIds : [node.id];
      const markOps = idsToMark.map((nodeId) => ({ op: "update" as const, nodeId, rolledOverToDocId: targetDocId }));
      try {
        const sourceResult = await executeOutlineBatch(sourceDocumentId, markOps, sourceDate);
        setExtraRolloverDatesById((prev) => new Map(prev).set(targetDocId, targetDate));
        queryClient.setQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(sourceDate), (prev) =>
          prev ? { ...prev, nodes: sourceResult.nodes } : prev,
        );
        if (syncCtx?.engine && syncCtx.engine.getState().online) {
          await syncCtx.engine.syncNow();
        }
        invalidateTargetAndWorkspace();
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(sourceDate) });
        inkadeNotifier.success(t("outline.deferredSuccessToast", { date: targetDate }));
        return { targetDocId, targetDate };
      } catch (err) {
        if (targetResult) {
          await compensateClonedTargetNodes({
            executeBatch: (documentId, operations) =>
              executeOutlineBatch(documentId, operations, targetDate),
            targetDocId,
            createOps: clonedOperations,
            targetResult,
            t,
          });
        }
        setExtraRolloverDatesById((prev) => new Map(prev).set(targetDocId, targetDate));
        invalidateTargetAndWorkspace();
        if (err instanceof OutlineBatchChunkError && err.partialResult.documentId !== null) {
          notifyPartialChunk(sourceDate, err);
        } else {
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(sourceDate) });
          inkadeNotifier.error(t("outline.deferFailedToast"), err);
        }
        return undefined;
      }
    },
    [client.documents, client.outlineNodes, localOutlineBatch, queryClient, setExtraRolloverDatesById, syncCtx?.engine, t],
  );
}

export function useDailyRolloverAndDefer({
  t,
  activeDate,
  dailyDoc,
  prevOutlineDocId,
  prevOutlineDate = null,
  rolloverTodos,
  dismissRollover,
  setExtraRolloverDatesById,
}: {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly activeDate: string;
  readonly dailyDoc: DocumentRecord | null;
  readonly prevOutlineDocId: DocumentId | null;
  readonly prevOutlineDate?: string | null | undefined;
  readonly rolloverTodos: readonly OutlineNode[];
  readonly dismissRollover: () => void;
  readonly setExtraRolloverDatesById: React.Dispatch<React.SetStateAction<Map<DocumentId, string>>>;
}) {
  const bound: RolloverBoundState = {
    activeDate,
    dailyDocId: dailyDoc?.id ?? null,
    prevOutlineDocId,
    prevOutlineDate,
    rolloverTodos,
  };
  const dismissRolloverForTarget = useCallback(
    (targetDocId: DocumentId | null, currentDocId: DocumentId | null) => {
      if (targetDocId && targetDocId === currentDocId) dismissRollover();
      else if (targetDocId) markRolloverDismissedForDoc(targetDocId);
    },
    [dismissRollover],
  );

  const rollover = useDailyRolloverMutations({ t, bound, currentDocId: dailyDoc?.id ?? null, dismissRolloverForTarget });
  const handleDeferNode = useDailyDeferNodeHandler(t, setExtraRolloverDatesById);
  return { ...rollover, handleDeferNode };
}
