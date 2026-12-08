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
import {
  isOfflineOrNetworkFailure,
  useInkadeClient,
  useLocalFirstOutlineBatch,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useLayoutEffect, useRef } from "react";
import { runDailyOutlineBatchWithRecovery } from "../shell/daily-studio.ts";
import { resolveNewDocWorkspaceScope } from "../shell/new-doc-draft.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import {
  executeOutlineBatchWithUnloadSupport,
  usePageUnloadingRef,
} from "../shell/unload-draft-persistence.ts";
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

type DailyOutlineBoundContext = {
  readonly activeDate: string;
  readonly dailyDocId: DocumentId | null;
}

async function captureOptimisticDailyState(
  queryClient: QueryClient,
  activeContextRef: React.MutableRefObject<DailyOutlineBoundContext>,
  dateOverride?: string,
): Promise<OptimisticDailyNodeContext> {
  const resolvedDate = dateOverride ?? activeContextRef.current.activeDate;
  const queryKey = inkadeQueryKeys.dailyOutline(resolvedDate);
  await queryClient.cancelQueries({ queryKey });
  return {
    previous: queryClient.getQueryData<DailyOutlineResponse>(queryKey),
    resolvedDate,
    targetDocId: activeContextRef.current.dailyDocId,
  };
}

function settleOptimisticDailyState(
  queryClient: QueryClient,
  activeContextRef: React.MutableRefObject<DailyOutlineBoundContext>,
  error: Error | null,
  context: OptimisticDailyNodeContext | undefined,
  invalidateSummaryAndTasks: boolean,
): void {
  const resolvedDate = context?.resolvedDate ?? activeContextRef.current.activeDate;
  const queryKey = inkadeQueryKeys.dailyOutline(resolvedDate);
  if (error && context?.previous) queryClient.setQueryData(queryKey, context.previous);
  void queryClient.invalidateQueries({ queryKey });
  if (invalidateSummaryAndTasks) {
    void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
    void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.tasksPrefix() });
  }
}

function useDailyOutlineBatchHandlers(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  activeDate: string,
  dailyDoc: DocumentRecord | null,
) {
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const localOutlineBatch = useLocalFirstOutlineBatch();
  const queryClient = useQueryClient();
  const workspaceScope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);
  const isUnloadingRef = usePageUnloadingRef();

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
      const isOffline =
        (typeof navigator !== "undefined" && navigator.onLine === false) ||
        Boolean(syncCtx?.engine && syncCtx.engine.getState().online === false);
      const currentNodes = queryClient.getQueryData<DailyOutlineResponse>(targetQueryKey)?.nodes ?? [];
      const runOfflineBatch = async (): Promise<BatchOutlineNodesResult> => {
        const res = await localOutlineBatch.mutateAsync({ documentId: dailyDoc.id, operations });
        applyBatchToCache(resolvedDate, res.nodes);
        return { documentId: dailyDoc.id, tempIdMap: res.tempIdMap, created: [], updated: [], moved: [], deletedIds: [], nodes: res.nodes };
      };
      return executeOutlineBatchWithUnloadSupport({
        client,
        documentId: dailyDoc.id,
        operations,
        isUnloading: isUnloadingRef.current,
        isOffline,
        workspaceScope,
        currentNodes,
        applyNodesToCache: (nodes) => applyBatchToCache(resolvedDate, nodes),
        executeOnlineBatch: () =>
          runDailyOutlineBatchWithRecovery({
            execute: () => client.outlineNodes.batch({ documentId: dailyDoc.id, operations: [...operations] }),
            applyNodesToCache: (nodes) => applyBatchToCache(resolvedDate, nodes),
            onPartialOrSuccessInvalidate: () => {
              void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
              void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.tasksPrefix() });
            },
            onFullFailureInvalidate: () => void queryClient.invalidateQueries({ queryKey: targetQueryKey }),
            onErrorToast: (message, err) => inkadeNotifier.error(message, err),
            t,
          }),
        runOfflineBatch: syncCtx?.engine ? runOfflineBatch : undefined,
        flushLocalDrafts: syncCtx?.engine ? () => syncCtx.engine!.flushLocalDraftsNow() : undefined,
        isNetworkFailure: (err) => Boolean(syncCtx?.engine && isOfflineOrNetworkFailure(err, syncCtx.engine)),
      });
    },
    [activeDate, applyBatchToCache, client, dailyDoc, isUnloadingRef, localOutlineBatch, queryClient, syncCtx?.engine, t, workspaceScope],
  );

  const handleBatchCollapseChange = useCallback(
    async (collapsed: boolean, scopeNodeIds: readonly OutlineNodeId[]): Promise<void> => {
      if (!dailyDoc || scopeNodeIds.length === 0) return;
      await handleBatchMutate(scopeNodeIds.map((nodeId) => ({ op: "update", nodeId, collapsed })));
    },
    [dailyDoc, handleBatchMutate],
  );

  return { handleBatchMutate, handleBatchCollapseChange };
}

function useDailyCreateAndUpdateMutations(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  bound: DailyOutlineBoundContext,
  activeContextRef: React.MutableRefObject<DailyOutlineBoundContext>,
) {
  const client = useInkadeClient();
  const queryClient = useQueryClient();

  const createNodeMutation = useBoundMutation<OutlineNode, Error, CreateOutlineNodeInput & { readonly date?: string | undefined }, DailyOutlineBoundContext, OptimisticDailyNodeContext>({
    bound,
    mutationFn: ({ date: _date, ...input }) => client.outlineNodes.create(input),
    errorTitle: () => t("daily.nodeCreateFailed"),
    onMutate: async (vars) => {
      const context = await captureOptimisticDailyState(queryClient, activeContextRef, vars.date);
      if (context.previous) {
        queryClient.setQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(context.resolvedDate), {
          ...context.previous,
          nodes: [...context.previous.nodes, buildOptimisticNode(vars, context.previous.nodes)],
        });
      }
      return context;
    },
    onSettled: (_data, error, _vars, ctx) => settleOptimisticDailyState(queryClient, activeContextRef, error, ctx, true),
  });

  const updateNodeMutation = useBoundMutation<
    { readonly node: OutlineNode; readonly spawnedNextNode?: OutlineNode | null | undefined },
    Error,
    { readonly nodeId: OutlineNodeId; readonly patch: UpdateOutlineNodeInput; readonly date?: string | undefined },
    DailyOutlineBoundContext,
    OptimisticDailyNodeContext
  >({
    bound,
    mutationFn: async (vars) =>
      shouldUseTaskUpdateEndpoint(vars.patch)
        ? client.tasks.update(vars.nodeId, buildTaskUpdatePayload(vars.patch))
        : { node: await client.outlineNodes.update(vars.nodeId, vars.patch) },
    errorTitle: () => t("daily.nodeUpdateFailed"),
    onMutate: async (vars) => {
      const context = await captureOptimisticDailyState(queryClient, activeContextRef, vars.date);
      if (context.previous) {
        queryClient.setQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(context.resolvedDate), {
          ...context.previous,
          nodes: context.previous.nodes.map((node) =>
            node.id === vars.nodeId ? applyOptimisticNodePatch(node, vars.patch) : node,
          ),
        });
      }
      return context;
    },
    onSettled: (res, error, vars, ctx) => {
      const resolvedDate = ctx?.resolvedDate ?? vars.date ?? activeContextRef.current.activeDate;
      settleOptimisticDailyState(queryClient, activeContextRef, error, ctx, true);
      if (!error && vars.patch.checked === true && res?.spawnedNextNode) {
        const cleanTitle = res.node.contentText || res.node.contentMarkdown || t("common.untitled");
        inkadeNotifier.withUndo?.({
          title: t("tasks.recurringSpawnedToast", { title: cleanTitle, date: res.spawnedNextNode.scheduledDate ?? resolvedDate }),
          onUndo: async () => {
            await client.tasks.update(res.node.id, { checked: false });
            void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(resolvedDate) });
            void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.tasksPrefix() });
          },
        });
      }
    },
  });

  return { createNodeMutation, updateNodeMutation };
}

function useDailyMoveAndDeleteMutations(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  bound: DailyOutlineBoundContext,
  activeContextRef: React.MutableRefObject<DailyOutlineBoundContext>,
) {
  const client = useInkadeClient();
  const queryClient = useQueryClient();

  const moveNodeMutation = useBoundMutation<OutlineNode, Error, { readonly nodeId: OutlineNodeId; readonly move: MoveOutlineNodeInput; readonly date?: string | undefined }, DailyOutlineBoundContext, OptimisticDailyNodeContext>({
    bound,
    mutationFn: (vars) => client.outlineNodes.move(vars.nodeId, vars.move),
    errorTitle: () => t("daily.nodeMoveFailed"),
    onMutate: (vars) => Promise.resolve({ resolvedDate: vars.date ?? activeContextRef.current.activeDate, targetDocId: activeContextRef.current.dailyDocId }),
    onSettled: (_data, error, _vars, ctx) => settleOptimisticDailyState(queryClient, activeContextRef, error, ctx, false),
  });

  const deleteNodeMutation = useBoundMutation<readonly OutlineNode[], Error, OutlineNodeId, DailyOutlineBoundContext, OptimisticDailyNodeContext>({
    bound,
    mutationFn: (nodeId) => client.outlineNodes.delete(nodeId),
    errorTitle: () => t("daily.nodeDeleteFailed"),
    onMutate: async () => captureOptimisticDailyState(queryClient, activeContextRef),
    onSettled: (deletedNodes, error, _nodeId, ctx) => {
      const resolvedDate = ctx?.resolvedDate ?? activeContextRef.current.activeDate;
      const targetDocId = ctx?.targetDocId ?? null;
      settleOptimisticDailyState(queryClient, activeContextRef, error, ctx, false);
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
      const rootDeleted = deletedNodes?.[0];
      if (error || !rootDeleted || !targetDocId) return;
      inkadeNotifier.withUndo?.({
        title: t("daily.nodeDeleted"),
        description: rootDeleted.contentText.slice(0, 60) || undefined,
        onUndo: async () => {
          await client.outlineNodes.create({
            documentId: targetDocId,
            parentNodeId: rootDeleted.parentNodeId,
            orderKey: rootDeleted.orderKey,
            contentMarkdown: rootDeleted.contentMarkdown,
            checked: rootDeleted.checked,
            collapsed: rootDeleted.collapsed,
          });
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(resolvedDate) });
          inkadeNotifier.success(t("daily.nodeRestored"));
        },
      });
    },
  });

  return { moveNodeMutation, deleteNodeMutation };
}

/** Daily outline CRUD & batch recovery mutations using bound invocation context. */
export function useDailyOutlineCrudMutations({
  t,
  activeDate,
  dailyDoc,
}: {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly activeDate: string;
  readonly dailyDoc: DocumentRecord | null;
}) {
  const bound: DailyOutlineBoundContext = { activeDate, dailyDocId: dailyDoc?.id ?? null };
  const activeContextRef = useRef(bound);
  useLayoutEffect(() => {
    activeContextRef.current = { activeDate, dailyDocId: dailyDoc?.id ?? null };
  }, [activeDate, dailyDoc?.id]);

  return {
    ...useDailyOutlineBatchHandlers(t, activeDate, dailyDoc),
    ...useDailyCreateAndUpdateMutations(t, bound, activeContextRef),
    ...useDailyMoveAndDeleteMutations(t, bound, activeContextRef),
  };
}
