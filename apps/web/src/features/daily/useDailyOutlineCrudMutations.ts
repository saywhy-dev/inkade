import type {
  BatchOutlineNodesResult,
  CreateOutlineNodeInput,
  DocumentId,
  DocumentRecord,
  MoveOutlineNodeInput,
  OutlineBatchOperation,
  OutlineNode,
  OutlineNodeId,
  UpdateOutlineNodeInput,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { type DailyOutlineResponse, inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useRef } from "react";
import { runDailyOutlineBatchWithRecovery } from "../shell/daily-studio.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useBoundMutation } from "../shell/useBoundMutation.ts";
import {
  applyOptimisticNodePatch,
  buildOptimisticNode,
  shouldUseTaskUpdateEndpoint,
} from "./daily-outline-helpers.ts";
import { buildTaskUpdatePayload } from "./useDailyTaskMutations.ts";

interface OptimisticDailyNodeContext {
  readonly previous?: DailyOutlineResponse | undefined;
  readonly resolvedDate: string;
  readonly targetDocId: DocumentId | null;
}

/**
 * Daily outline CRUD & batch recovery mutations using bound invocation context.
 */
export function useDailyOutlineCrudMutations({
  t,
  activeDate,
  dailyDoc,
}: {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly activeDate: string;
  readonly dailyDoc: DocumentRecord | null;
}) {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const bound = { activeDate, dailyDocId: dailyDoc?.id ?? null };
  const activeContextRef = useRef(bound);

  useLayoutEffect(() => {
    activeContextRef.current = { activeDate, dailyDocId: dailyDoc?.id ?? null };
  }, [activeDate, dailyDoc?.id]);

  const applyBatchToCache = useCallback(
    (dateKey: string, nodes: readonly OutlineNode[]) => {
      queryClient.setQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(dateKey), (prev) =>
        prev ? { ...prev, nodes } : prev,
      );
    },
    [queryClient],
  );

  const handleBatchMutate = useCallback(
    async (operations: readonly OutlineBatchOperation[]): Promise<BatchOutlineNodesResult | void> => {
      if (!dailyDoc) return;
      const resolvedDate = dailyDoc.dailyDate ?? activeDate;
      const targetQueryKey = inkadeQueryKeys.dailyOutline(resolvedDate);
      return runDailyOutlineBatchWithRecovery({
        execute: () => client.outlineNodes.batch({ documentId: dailyDoc.id, operations: [...operations] }),
        applyNodesToCache: (nodes) => applyBatchToCache(resolvedDate, nodes),
        onPartialOrSuccessInvalidate: () => {
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.tasksPrefix() });
        },
        onFullFailureInvalidate: () => void queryClient.invalidateQueries({ queryKey: targetQueryKey }),
        onErrorToast: (message, err) => inkadeNotifier.error(message, err),
        t,
      });
    },
    [activeDate, applyBatchToCache, client.outlineNodes, dailyDoc, queryClient, t],
  );

  const handleBatchCollapseChange = useCallback(
    async (collapsed: boolean, scopeNodeIds: readonly OutlineNodeId[]): Promise<void> => {
      if (!dailyDoc || scopeNodeIds.length === 0) return;
      await handleBatchMutate(scopeNodeIds.map((nodeId) => ({ op: "update", nodeId, collapsed })));
    },
    [dailyDoc, handleBatchMutate],
  );

  const captureOptimisticDailyState = async (dateOverride?: string): Promise<OptimisticDailyNodeContext> => {
    const resolvedDate = dateOverride ?? activeContextRef.current.activeDate;
    const queryKey = inkadeQueryKeys.dailyOutline(resolvedDate);
    await queryClient.cancelQueries({ queryKey });
    return {
      previous: queryClient.getQueryData<DailyOutlineResponse>(queryKey),
      resolvedDate,
      targetDocId: activeContextRef.current.dailyDocId,
    };
  };

  const settleOptimisticDailyState = (
    error: Error | null,
    context: OptimisticDailyNodeContext | undefined,
    invalidateSummaryAndTasks: boolean,
  ) => {
    const resolvedDate = context?.resolvedDate ?? activeContextRef.current.activeDate;
    const queryKey = inkadeQueryKeys.dailyOutline(resolvedDate);
    if (error && context?.previous) queryClient.setQueryData(queryKey, context.previous);
    void queryClient.invalidateQueries({ queryKey });
    if (invalidateSummaryAndTasks) {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.tasksPrefix() });
    }
  };

  const createNodeMutation = useBoundMutation<
    OutlineNode,
    Error,
    CreateOutlineNodeInput & { readonly date?: string | undefined },
    typeof bound,
    OptimisticDailyNodeContext
  >({
    bound,
    mutationFn: ({ date: _date, ...input }) => client.outlineNodes.create(input),
    errorTitle: () => t("daily.nodeCreateFailed"),
    onMutate: async (vars) => {
      const context = await captureOptimisticDailyState(vars.date);
      if (context.previous) {
        queryClient.setQueryData<DailyOutlineResponse>(
          inkadeQueryKeys.dailyOutline(context.resolvedDate),
          {
            ...context.previous,
            nodes: [...context.previous.nodes, buildOptimisticNode(vars, context.previous.nodes)],
          },
        );
      }
      return context;
    },
    onSettled: (_data, error, _vars, onMutateResult) => {
      settleOptimisticDailyState(error, onMutateResult, true);
    },
  });

  const updateNodeMutation = useBoundMutation<
    { readonly node: OutlineNode; readonly spawnedNextNode?: OutlineNode | null | undefined },
    Error,
    {
      readonly nodeId: OutlineNodeId;
      readonly patch: UpdateOutlineNodeInput;
      readonly date?: string | undefined;
    },
    typeof bound,
    OptimisticDailyNodeContext
  >({
    bound,
    mutationFn: async (vars) =>
      shouldUseTaskUpdateEndpoint(vars.patch)
        ? client.tasks.update(vars.nodeId, buildTaskUpdatePayload(vars.patch))
        : { node: await client.outlineNodes.update(vars.nodeId, vars.patch) },
    errorTitle: () => t("daily.nodeUpdateFailed"),
    onMutate: async (vars) => {
      const context = await captureOptimisticDailyState(vars.date);
      if (context.previous) {
        queryClient.setQueryData<DailyOutlineResponse>(
          inkadeQueryKeys.dailyOutline(context.resolvedDate),
          {
            ...context.previous,
            nodes: context.previous.nodes.map((node) =>
              node.id === vars.nodeId ? applyOptimisticNodePatch(node, vars.patch) : node,
            ),
          },
        );
      }
      return context;
    },
    onSettled: (res, error, vars, onMutateResult) => {
      const resolvedDate =
        onMutateResult?.resolvedDate ?? vars.date ?? activeContextRef.current.activeDate;
      settleOptimisticDailyState(error, onMutateResult, true);
      if (!error && vars.patch.checked === true && res?.spawnedNextNode) {
        const cleanTitle = res.node.contentText || res.node.contentMarkdown || t("common.untitled");
        inkadeNotifier.withUndo?.({
          title: t("tasks.recurringSpawnedToast", {
            title: cleanTitle,
            date: res.spawnedNextNode.scheduledDate ?? resolvedDate,
          }),
          onUndo: async () => {
            await client.tasks.update(res.node.id, { checked: false });
            void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(resolvedDate) });
            void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.tasksPrefix() });
          },
        });
      }
    },
  });

  const moveNodeMutation = useBoundMutation<OutlineNode, Error, { readonly nodeId: OutlineNodeId; readonly move: MoveOutlineNodeInput; readonly date?: string | undefined }, typeof bound, OptimisticDailyNodeContext>({
    bound,
    mutationFn: (vars) => client.outlineNodes.move(vars.nodeId, vars.move),
    errorTitle: () => t("daily.nodeMoveFailed"),
    onMutate: (vars) => Promise.resolve({ resolvedDate: vars.date ?? activeContextRef.current.activeDate, targetDocId: activeContextRef.current.dailyDocId }),
    onSettled: (_data, error, _vars, onMutateResult) => settleOptimisticDailyState(error, onMutateResult, false),
  });

  const deleteNodeMutation = useBoundMutation<readonly OutlineNode[], Error, OutlineNodeId, typeof bound, OptimisticDailyNodeContext>({
    bound,
    mutationFn: (nodeId) => client.outlineNodes.delete(nodeId),
    errorTitle: () => t("daily.nodeDeleteFailed"),
    onMutate: async () => captureOptimisticDailyState(),
    onSettled: (deletedNodes, error, _nodeId, onMutateResult) => {
      const resolvedDate = onMutateResult?.resolvedDate ?? activeContextRef.current.activeDate;
      const targetDocId = onMutateResult?.targetDocId ?? null;
      settleOptimisticDailyState(error, onMutateResult, false);
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
      const rootDeleted = deletedNodes?.[0];
      if (error || !rootDeleted || !targetDocId) return;
      inkadeNotifier.withUndo?.({
        title: t("daily.nodeDeleted"),
        description: rootDeleted.contentText.slice(0, 60) || undefined,
        onUndo: async () => {
          await client.outlineNodes.create({
            documentId: targetDocId, parentNodeId: rootDeleted.parentNodeId, orderKey: rootDeleted.orderKey,
            contentMarkdown: rootDeleted.contentMarkdown, checked: rootDeleted.checked, collapsed: rootDeleted.collapsed,
          });
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(resolvedDate) });
          inkadeNotifier.success(t("daily.nodeRestored"));
        },
      });
    },
  });

  return {
    handleBatchMutate,
    handleBatchCollapseChange,
    createNodeMutation,
    updateNodeMutation,
    moveNodeMutation,
    deleteNodeMutation,
  };
}
