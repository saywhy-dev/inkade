import {
  type AdeThreadBinding,
  type AgentApprovalDecision,
  type AgentSteeringMode,
  asOutlineNodeId,
  type BatchOutlineNodesResult,
  type CreateOutlineNodeInput,
  createOrderKeyBetween,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type MoveOutlineNodeInput,
  type OutlineBatchOperation,
  type OutlineNode,
  type OutlineNodeId,
  type TemplateId,
  type ThreadBindingId,
  type UpdateOutlineNodeInput,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { type DailyOutlineResponse, OutlineBatchChunkError, inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import type { OutlineDeferTarget } from "@inkade/editor";
import type { AgentComposerSubmitPayload } from "../agents/AgentComposerPanel.tsx";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useMemo } from "react";
import type { TaskSchedulePatch } from "../tasks/TaskSchedulePopover.tsx";
import { inkadeNotifier } from "../shell/notifier.ts";
import {
  buildClonedSubtreesBatchOps,
  computeDeferTargetDate,
  runDailyOutlineBatchWithRecovery,
  withDailyReviewedAt,
} from "../shell/daily-studio.ts";

export interface UseDailyMutationsOptions {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly activeDate: string;
  readonly dailyDoc: DocumentRecord | null;
  readonly docsById: ReadonlyMap<DocumentId, DocumentSummary>;
  readonly prevOutlineDocId: DocumentId | null;
  readonly rolloverTodos: readonly OutlineNode[];
  readonly dismissRollover: () => void;
  readonly quotingDocId: DocumentId | null;
  readonly setQuotingDocId: React.Dispatch<React.SetStateAction<DocumentId | null>>;
  readonly setExtraRolloverDatesById: React.Dispatch<React.SetStateAction<Map<DocumentId, string>>>;
  readonly setSchedulePopoverTaskId: React.Dispatch<React.SetStateAction<OutlineNodeId | null>>;
  readonly setRecentApprovalIds: React.Dispatch<
    React.SetStateAction<ReadonlySet<ThreadBindingId>>
  >;
  readonly setSteeringDraftById: React.Dispatch<
    React.SetStateAction<Readonly<Record<ThreadBindingId, string>>>
  >;
}

export function useDailyMutations({
  t,
  activeDate,
  dailyDoc,
  docsById,
  prevOutlineDocId,
  rolloverTodos,
  dismissRollover,
  quotingDocId,
  setQuotingDocId,
  setExtraRolloverDatesById,
  setSchedulePopoverTaskId,
  setRecentApprovalIds,
  setSteeringDraftById,
}: UseDailyMutationsOptions) {
  const client = useInkadeClient();
  const queryClient = useQueryClient();

  const toggleReviewedBase = useMutation({
    mutationFn: async (vars: {
      readonly nextReviewed: boolean;
      readonly date: string;
      readonly targetDoc: DocumentRecord | null;
    }) => {
      if (!vars.targetDoc) return null;
      const nextValue = vars.nextReviewed ? new Date().toISOString() : null;
      return client.documents.update(vars.targetDoc.id, {
        properties: withDailyReviewedAt(vars.targetDoc.properties, nextValue),
      });
    },
    onSuccess: (updated, vars) => {
      if (updated) {
        queryClient.setQueryData<DailyOutlineResponse>(
          inkadeQueryKeys.dailyOutline(vars.date),
          (prev) => (prev ? { ...prev, document: updated } : prev),
        );
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documents() });
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.document(updated.id) });
      }
      inkadeNotifier.success(
        vars.nextReviewed ? t("daily.reviewedToast") : t("daily.unreviewedToast"),
      );
    },
    onError: (err) => inkadeNotifier.error(t("daily.reviewedUpdateFailed"), err),
  });

  const { mutate: toggleReviewedBaseMutate, mutateAsync: toggleReviewedBaseMutateAsync } =
    toggleReviewedBase;
  const toggleReviewedMutate = useCallback(
    (
      nextReviewed: boolean,
      options?: Parameters<typeof toggleReviewedBaseMutate>[1],
    ) => {
      toggleReviewedBaseMutate({ nextReviewed, date: activeDate, targetDoc: dailyDoc }, options);
    },
    [activeDate, dailyDoc, toggleReviewedBaseMutate],
  );
  const toggleReviewedMutateAsync = useCallback(
    (
      nextReviewed: boolean,
      options?: Parameters<typeof toggleReviewedBaseMutateAsync>[1],
    ) =>
      toggleReviewedBaseMutateAsync(
        { nextReviewed, date: activeDate, targetDoc: dailyDoc },
        options,
      ),
    [activeDate, dailyDoc, toggleReviewedBaseMutateAsync],
  );
  const toggleReviewedMutation = useMemo(
    () => ({
      ...toggleReviewedBase,
      mutate: toggleReviewedMutate,
      mutateAsync: toggleReviewedMutateAsync,
    }),
    [toggleReviewedBase, toggleReviewedMutate, toggleReviewedMutateAsync],
  );

  const handleDeferNode = useCallback(
    async (
      sourceDocumentId: DocumentId,
      sourceDate: string,
      sourceNodes: readonly OutlineNode[],
      node: OutlineNode,
      target: OutlineDeferTarget,
    ): Promise<{ readonly targetDocId: DocumentId; readonly targetDate: string } | void> => {
      const targetDate = computeDeferTargetDate(sourceDate, target);
      const invalidateTargetAndWorkspace = () => {
        void queryClient.invalidateQueries({
          queryKey: inkadeQueryKeys.dailyOutline(targetDate),
        });
        void queryClient.invalidateQueries({
          queryKey: inkadeQueryKeys.documents({ kind: "outline" }),
        });
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
        void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "tasks"] });
      };

      let targetDocId: DocumentId;
      let clonedSourceNodeIds: readonly OutlineNodeId[];
      try {
        const latestSourceNodes =
          queryClient.getQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(sourceDate))
            ?.nodes ?? sourceNodes;
        const targetDaily = await client.documents.getDaily(targetDate);
        targetDocId = targetDaily.document.id;
        const cloned = buildClonedSubtreesBatchOps(latestSourceNodes, [node], {
          targetScheduledDate: targetDate,
          tempIdPrefix: "defer",
        });
        clonedSourceNodeIds = cloned.clonedSourceNodeIds;
        if (cloned.operations.length > 0) {
          await client.outlineNodes.batch({
            documentId: targetDocId,
            operations: [...cloned.operations],
          });
        }
      } catch (err) {
        if (err instanceof OutlineBatchChunkError && err.partialResult.documentId !== null) {
          queryClient.setQueryData<DailyOutlineResponse>(
            inkadeQueryKeys.dailyOutline(targetDate),
            (prev) => (prev ? { ...prev, nodes: err.partialResult.nodes } : prev),
          );
          invalidateTargetAndWorkspace();
          inkadeNotifier.error(
            t("daily.batchPartialSaveFailed", {
              committed: err.failedChunkIndex,
              total: err.totalChunks,
            }),
            err,
          );
          return undefined;
        }
        inkadeNotifier.error(t("outline.deferFailedToast"), err);
        return undefined;
      }

      const idsToMark = clonedSourceNodeIds.length > 0 ? clonedSourceNodeIds : [node.id];
      try {
        const sourceResult = await client.outlineNodes.batch({
          documentId: sourceDocumentId,
          operations: idsToMark.map((nodeId) => ({
            op: "update" as const,
            nodeId,
            rolledOverToDocId: targetDocId,
          })),
        });
        setExtraRolloverDatesById((prev) => {
          const next = new Map(prev);
          next.set(targetDocId, targetDate);
          return next;
        });
        queryClient.setQueryData<DailyOutlineResponse>(
          inkadeQueryKeys.dailyOutline(sourceDate),
          (prev) => (prev ? { ...prev, nodes: sourceResult.nodes } : prev),
        );
        invalidateTargetAndWorkspace();
        void queryClient.invalidateQueries({
          queryKey: inkadeQueryKeys.dailyOutline(sourceDate),
        });
        inkadeNotifier.success(t("outline.deferredSuccessToast", { date: targetDate }));
        return { targetDocId, targetDate };
      } catch (err) {
        setExtraRolloverDatesById((prev) => {
          const next = new Map(prev);
          next.set(targetDocId, targetDate);
          return next;
        });
        invalidateTargetAndWorkspace();
        if (err instanceof OutlineBatchChunkError && err.partialResult.documentId !== null) {
          queryClient.setQueryData<DailyOutlineResponse>(
            inkadeQueryKeys.dailyOutline(sourceDate),
            (prev) => (prev ? { ...prev, nodes: err.partialResult.nodes } : prev),
          );
          inkadeNotifier.error(
            t("daily.batchPartialSaveFailed", {
              committed: err.failedChunkIndex,
              total: err.totalChunks,
            }),
            err,
          );
        } else {
          void queryClient.invalidateQueries({
            queryKey: inkadeQueryKeys.dailyOutline(sourceDate),
          });
          inkadeNotifier.error(t("outline.deferFailedToast"), err);
        }
        return undefined;
      }
    },
    [client.documents, client.outlineNodes, queryClient, setExtraRolloverDatesById, t],
  );

  const applyTemplateBase = useMutation({
    mutationFn: async (vars: {
      readonly templateId: TemplateId;
      readonly date: string;
      readonly targetDocId: DocumentId | null;
    }) => {
      return client.templates.apply(vars.templateId, { dailyDate: vars.date });
    },
    onSuccess: (res, vars) => {
      if (vars.targetDocId) {
        try {
          window.localStorage.setItem(`inkade:daily-tpl-applied:${vars.targetDocId}`, "1");
        } catch {
          // ignore
        }
      }
      const queryKey = inkadeQueryKeys.dailyOutline(vars.date);
      if (res.nodes) {
        queryClient.setQueryData<DailyOutlineResponse>(queryKey, (prev) =>
          prev ? { ...prev, nodes: res.nodes ?? prev.nodes } : prev,
        );
      }
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
      inkadeNotifier.success(t("daily.templateApplied"));
    },
    onError: (err) => inkadeNotifier.error(t("daily.templateApplyFailed"), err),
  });

  const { mutate: applyTemplateBaseMutate, mutateAsync: applyTemplateBaseMutateAsync } =
    applyTemplateBase;
  const applyTemplateMutate = useCallback(
    (
      templateId: TemplateId,
      options?: Parameters<typeof applyTemplateBaseMutate>[1],
    ) => {
      applyTemplateBaseMutate(
        { templateId, date: activeDate, targetDocId: dailyDoc?.id ?? null },
        options,
      );
    },
    [activeDate, applyTemplateBaseMutate, dailyDoc?.id],
  );
  const applyTemplateMutateAsync = useCallback(
    (
      templateId: TemplateId,
      options?: Parameters<typeof applyTemplateBaseMutateAsync>[1],
    ) =>
      applyTemplateBaseMutateAsync(
        { templateId, date: activeDate, targetDocId: dailyDoc?.id ?? null },
        options,
      ),
    [activeDate, applyTemplateBaseMutateAsync, dailyDoc?.id],
  );
  const applyTemplateMutation = useMemo(
    () => ({
      ...applyTemplateBase,
      mutate: applyTemplateMutate,
      mutateAsync: applyTemplateMutateAsync,
    }),
    [applyTemplateBase, applyTemplateMutate, applyTemplateMutateAsync],
  );

  const handleBatchMutate = useCallback(
    async (
      operations: readonly OutlineBatchOperation[],
    ): Promise<BatchOutlineNodesResult | void> => {
      const targetDoc = dailyDoc;
      const targetQueryKey = inkadeQueryKeys.dailyOutline(targetDoc?.dailyDate ?? activeDate);
      if (!targetDoc) return;
      return runDailyOutlineBatchWithRecovery({
        execute: () =>
          client.outlineNodes.batch({
            documentId: targetDoc.id,
            operations: [...operations],
          }),
        applyNodesToCache: (nodes) => {
          queryClient.setQueryData<DailyOutlineResponse>(targetQueryKey, (prev) =>
            prev ? { ...prev, nodes } : prev,
          );
        },
        onPartialOrSuccessInvalidate: () => {
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
          void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "tasks"] });
        },
        onFullFailureInvalidate: () => {
          void queryClient.invalidateQueries({ queryKey: targetQueryKey });
        },
        onErrorToast: (message, err) => inkadeNotifier.error(message, err),
        t,
      });
    },
    [activeDate, client.outlineNodes, dailyDoc, queryClient, t],
  );

  const handleBatchCollapseChange = async (
    collapsed: boolean,
    scopeNodeIds: readonly OutlineNodeId[],
  ): Promise<void> => {
    if (!dailyDoc || scopeNodeIds.length === 0) return;
    await handleBatchMutate(
      scopeNodeIds.map((nodeId) => ({
        op: "update",
        nodeId,
        collapsed,
      })),
    );
  };

  const createNodeBase = useMutation({
    mutationFn: (vars: CreateOutlineNodeInput & { readonly date: string }) => {
      const { date: _date, ...input } = vars;
      return client.outlineNodes.create(input);
    },
    onMutate: async (vars) => {
      const queryKey = inkadeQueryKeys.dailyOutline(vars.date);
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<DailyOutlineResponse>(queryKey);
      if (previous) {
        const siblings = previous.nodes
          .filter((n) => n.deletedAt === null && n.parentNodeId === (vars.parentNodeId ?? null))
          .sort((a, b) => (a.orderKey < b.orderKey ? -1 : a.orderKey > b.orderKey ? 1 : 0));
        const afterNode = vars.afterNodeId
          ? siblings.find((s) => s.id === vars.afterNodeId) ?? null
          : null;
        const beforeNode = vars.beforeNodeId
          ? siblings.find((s) => s.id === vars.beforeNodeId) ?? null
          : null;
        const tempOrder =
          vars.orderKey ??
          createOrderKeyBetween(afterNode?.orderKey ?? null, beforeNode?.orderKey ?? null);
        const now = new Date().toISOString();
        const optimisticNode: OutlineNode = {
          id: asOutlineNodeId(
            `temp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          ),
          documentId: vars.documentId,
          parentNodeId: vars.parentNodeId ?? null,
          orderKey: tempOrder,
          contentMarkdown: vars.contentMarkdown,
          contentText: vars.contentMarkdown,
          checked: vars.checked ?? null,
          collapsed: vars.collapsed ?? false,
          authorType: vars.authorType ?? "human",
          authorId: null,
          sourceBindingId: vars.sourceBindingId ?? null,
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
        };
        queryClient.setQueryData<DailyOutlineResponse>(queryKey, {
          ...previous,
          nodes: [...previous.nodes, optimisticNode],
        });
      }
      return { previous };
    },
    onError: (err, vars, context) => {
      const queryKey = inkadeQueryKeys.dailyOutline(vars.date);
      if (context?.previous) queryClient.setQueryData(queryKey, context.previous);
      inkadeNotifier.error(t("daily.nodeCreateFailed"), err);
    },
    onSettled: (_data, _err, vars) => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(vars.date) });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "tasks"] });
    },
  });

  const { mutate: createNodeBaseMutate, mutateAsync: createNodeBaseMutateAsync } = createNodeBase;
  const createNodeMutate = useCallback(
    (
      input: CreateOutlineNodeInput & { readonly date?: string | undefined },
      options?: Parameters<typeof createNodeBaseMutate>[1],
    ) => {
      createNodeBaseMutate({ ...input, date: input.date ?? activeDate }, options);
    },
    [activeDate, createNodeBaseMutate],
  );
  const createNodeMutateAsync = useCallback(
    (
      input: CreateOutlineNodeInput & { readonly date?: string | undefined },
      options?: Parameters<typeof createNodeBaseMutateAsync>[1],
    ) => createNodeBaseMutateAsync({ ...input, date: input.date ?? activeDate }, options),
    [activeDate, createNodeBaseMutateAsync],
  );
  const createNodeMutation = useMemo(
    () => ({
      ...createNodeBase,
      mutate: createNodeMutate,
      mutateAsync: createNodeMutateAsync,
    }),
    [createNodeBase, createNodeMutate, createNodeMutateAsync],
  );

  const updateNodeBase = useMutation({
    mutationFn: async (vars: {
      readonly nodeId: OutlineNodeId;
      readonly patch: UpdateOutlineNodeInput;
      readonly date: string;
    }): Promise<{
      readonly node: OutlineNode;
      readonly spawnedNextNode?: OutlineNode | null | undefined;
    }> => {
      const canUseTaskEndpoint =
        vars.patch.checked !== null &&
        vars.patch.collapsed === undefined &&
        vars.patch.sourceBindingId === undefined &&
        vars.patch.rolledOverToDocId === undefined &&
        vars.patch.spawnedNextNodeId === undefined;
      if (canUseTaskEndpoint) {
        return client.tasks.update(vars.nodeId, {
          ...(vars.patch.contentMarkdown !== undefined
            ? { contentMarkdown: vars.patch.contentMarkdown }
            : {}),
          ...(vars.patch.noteMarkdown !== undefined
            ? { noteMarkdown: vars.patch.noteMarkdown }
            : {}),
          ...(typeof vars.patch.checked === "boolean"
            ? { checked: vars.patch.checked }
            : {}),
          ...(vars.patch.priority !== undefined ? { priority: vars.patch.priority } : {}),
          ...(vars.patch.scheduledDate !== undefined
            ? { scheduledDate: vars.patch.scheduledDate }
            : {}),
          ...(vars.patch.scheduledSlot !== undefined
            ? { scheduledSlot: vars.patch.scheduledSlot }
            : {}),
          ...(vars.patch.scheduledStartMin !== undefined
            ? { scheduledStartMin: vars.patch.scheduledStartMin }
            : {}),
          ...(vars.patch.durationMin !== undefined
            ? { durationMin: vars.patch.durationMin }
            : {}),
          ...(vars.patch.recurrenceRule !== undefined
            ? { recurrenceRule: vars.patch.recurrenceRule }
            : {}),
          ...(vars.patch.dueDate !== undefined ? { dueDate: vars.patch.dueDate } : {}),
        });
      }
      const node = await client.outlineNodes.update(vars.nodeId, vars.patch);
      return { node };
    },
    onMutate: async (vars) => {
      const queryKey = inkadeQueryKeys.dailyOutline(vars.date);
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<DailyOutlineResponse>(queryKey);
      if (previous) {
        queryClient.setQueryData<DailyOutlineResponse>(queryKey, {
          ...previous,
          nodes: previous.nodes.map((n) =>
            n.id === vars.nodeId
              ? {
                  ...n,
                  ...(vars.patch.contentMarkdown !== undefined
                    ? {
                        contentMarkdown: vars.patch.contentMarkdown,
                        contentText: vars.patch.contentMarkdown,
                      }
                    : {}),
                  ...(vars.patch.checked !== undefined ? { checked: vars.patch.checked } : {}),
                  ...(vars.patch.collapsed !== undefined
                    ? { collapsed: vars.patch.collapsed }
                    : {}),
                  ...(vars.patch.priority !== undefined ? { priority: vars.patch.priority } : {}),
                  ...(vars.patch.scheduledDate !== undefined
                    ? { scheduledDate: vars.patch.scheduledDate }
                    : {}),
                  ...(vars.patch.scheduledSlot !== undefined
                    ? { scheduledSlot: vars.patch.scheduledSlot }
                    : {}),
                  ...(vars.patch.durationMin !== undefined
                    ? { durationMin: vars.patch.durationMin }
                    : {}),
                  ...(vars.patch.recurrenceRule !== undefined
                    ? { recurrenceRule: vars.patch.recurrenceRule }
                    : {}),
                  ...(vars.patch.dueDate !== undefined ? { dueDate: vars.patch.dueDate } : {}),
                  updatedAt: new Date().toISOString(),
                }
              : n,
          ),
        });
      }
      return { previous };
    },
    onSuccess: (res, vars) => {
      if (vars.patch.checked === true && res.spawnedNextNode) {
        const cleanTitle = res.node.contentText || res.node.contentMarkdown || t("common.untitled");
        inkadeNotifier.withUndo?.({
          title: t("tasks.recurringSpawnedToast", {
            title: cleanTitle,
            date: res.spawnedNextNode.scheduledDate ?? vars.date,
          }),
          onUndo: async () => {
            await client.tasks.update(res.node.id, { checked: false });
            void queryClient.invalidateQueries({
              queryKey: inkadeQueryKeys.dailyOutline(vars.date),
            });
            void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "tasks"] });
          },
        });
      }
    },
    onError: (err, vars, context) => {
      const queryKey = inkadeQueryKeys.dailyOutline(vars.date);
      if (context?.previous) queryClient.setQueryData(queryKey, context.previous);
      inkadeNotifier.error(t("daily.nodeUpdateFailed"), err);
    },
    onSettled: (_data, _err, vars) => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(vars.date) });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "tasks"] });
    },
  });

  const { mutate: updateNodeBaseMutate, mutateAsync: updateNodeBaseMutateAsync } = updateNodeBase;
  const updateNodeMutate = useCallback(
    (
      vars: {
        readonly nodeId: OutlineNodeId;
        readonly patch: UpdateOutlineNodeInput;
        readonly date?: string | undefined;
      },
      options?: Parameters<typeof updateNodeBaseMutate>[1],
    ) => {
      updateNodeBaseMutate({ ...vars, date: vars.date ?? activeDate }, options);
    },
    [activeDate, updateNodeBaseMutate],
  );
  const updateNodeMutateAsync = useCallback(
    (
      vars: {
        readonly nodeId: OutlineNodeId;
        readonly patch: UpdateOutlineNodeInput;
        readonly date?: string | undefined;
      },
      options?: Parameters<typeof updateNodeBaseMutateAsync>[1],
    ) => updateNodeBaseMutateAsync({ ...vars, date: vars.date ?? activeDate }, options),
    [activeDate, updateNodeBaseMutateAsync],
  );
  const updateNodeMutation = useMemo(
    () => ({
      ...updateNodeBase,
      mutate: updateNodeMutate,
      mutateAsync: updateNodeMutateAsync,
    }),
    [updateNodeBase, updateNodeMutate, updateNodeMutateAsync],
  );

  const moveNodeBase = useMutation({
    mutationFn: (vars: {
      readonly nodeId: OutlineNodeId;
      readonly move: MoveOutlineNodeInput;
      readonly date: string;
    }) => client.outlineNodes.move(vars.nodeId, vars.move),
    onError: (err) => inkadeNotifier.error(t("daily.nodeMoveFailed"), err),
    onSettled: (_data, _err, vars) => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(vars.date) });
    },
  });

  const { mutate: moveNodeBaseMutate, mutateAsync: moveNodeBaseMutateAsync } = moveNodeBase;
  const moveNodeMutate = useCallback(
    (
      vars: {
        readonly nodeId: OutlineNodeId;
        readonly move: MoveOutlineNodeInput;
        readonly date?: string | undefined;
      },
      options?: Parameters<typeof moveNodeBaseMutate>[1],
    ) => {
      moveNodeBaseMutate({ ...vars, date: vars.date ?? activeDate }, options);
    },
    [activeDate, moveNodeBaseMutate],
  );
  const moveNodeMutateAsync = useCallback(
    (
      vars: {
        readonly nodeId: OutlineNodeId;
        readonly move: MoveOutlineNodeInput;
        readonly date?: string | undefined;
      },
      options?: Parameters<typeof moveNodeBaseMutateAsync>[1],
    ) => moveNodeBaseMutateAsync({ ...vars, date: vars.date ?? activeDate }, options),
    [activeDate, moveNodeBaseMutateAsync],
  );
  const moveNodeMutation = useMemo(
    () => ({
      ...moveNodeBase,
      mutate: moveNodeMutate,
      mutateAsync: moveNodeMutateAsync,
    }),
    [moveNodeBase, moveNodeMutate, moveNodeMutateAsync],
  );

  const deleteNodeBase = useMutation({
    mutationFn: (vars: {
      readonly nodeId: OutlineNodeId;
      readonly date: string;
      readonly targetDocId: DocumentId | null;
    }) => client.outlineNodes.delete(vars.nodeId),
    onSuccess: (deletedNodes, vars) => {
      const rootDeleted = deletedNodes[0];
      if (!rootDeleted || !vars.targetDocId) return;
      const targetDocId = vars.targetDocId;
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
          void queryClient.invalidateQueries({
            queryKey: inkadeQueryKeys.dailyOutline(vars.date),
          });
          inkadeNotifier.success(t("daily.nodeRestored"));
        },
      });
    },
    onError: (err) => inkadeNotifier.error(t("daily.nodeDeleteFailed"), err),
    onSettled: (_data, _err, vars) => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(vars.date) });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
    },
  });

  const { mutate: deleteNodeBaseMutate, mutateAsync: deleteNodeBaseMutateAsync } = deleteNodeBase;
  const deleteNodeMutate = useCallback(
    (
      nodeId: OutlineNodeId,
      options?: Parameters<typeof deleteNodeBaseMutate>[1],
    ) => {
      deleteNodeBaseMutate(
        { nodeId, date: activeDate, targetDocId: dailyDoc?.id ?? null },
        options,
      );
    },
    [activeDate, dailyDoc?.id, deleteNodeBaseMutate],
  );
  const deleteNodeMutateAsync = useCallback(
    (
      nodeId: OutlineNodeId,
      options?: Parameters<typeof deleteNodeBaseMutateAsync>[1],
    ) =>
      deleteNodeBaseMutateAsync(
        { nodeId, date: activeDate, targetDocId: dailyDoc?.id ?? null },
        options,
      ),
    [activeDate, dailyDoc?.id, deleteNodeBaseMutateAsync],
  );
  const deleteNodeMutation = useMemo(
    () => ({
      ...deleteNodeBase,
      mutate: deleteNodeMutate,
      mutateAsync: deleteNodeMutateAsync,
    }),
    [deleteNodeBase, deleteNodeMutate, deleteNodeMutateAsync],
  );

  const rolloverAllBase = useMutation({
    mutationFn: async (vars: {
      readonly date: string;
      readonly targetDocId: DocumentId | null;
      readonly sourceDocId: DocumentId | null;
    }) => {
      if (!vars.sourceDocId || !vars.targetDocId) return [];
      return client.outlineNodes.rollover(vars.sourceDocId, vars.targetDocId);
    },
    onSuccess: (rolled, vars) => {
      if (vars.targetDocId && vars.targetDocId === dailyDoc?.id) {
        dismissRollover();
      } else if (vars.targetDocId) {
        try {
          window.localStorage.setItem(`inkade:rollover-dismissed:${vars.targetDocId}`, "1");
        } catch {
          // ignore
        }
      }
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(vars.date) });
      if (vars.sourceDocId) {
        void queryClient.invalidateQueries({
          queryKey: inkadeQueryKeys.outlineNodes(vars.sourceDocId),
        });
      }
      inkadeNotifier.success(t("daily.rolledOverCount", { count: rolled.length }));
    },
    onError: (err) => inkadeNotifier.error(t("daily.rolloverFailed"), err),
  });

  const { mutate: rolloverAllBaseMutate, mutateAsync: rolloverAllBaseMutateAsync } = rolloverAllBase;
  const rolloverAllMutate = useCallback(
    (options?: Parameters<typeof rolloverAllBaseMutate>[1]) => {
      rolloverAllBaseMutate(
        {
          date: activeDate,
          targetDocId: dailyDoc?.id ?? null,
          sourceDocId: prevOutlineDocId,
        },
        options,
      );
    },
    [activeDate, dailyDoc?.id, prevOutlineDocId, rolloverAllBaseMutate],
  );
  const rolloverAllMutateAsync = useCallback(
    (options?: Parameters<typeof rolloverAllBaseMutateAsync>[1]) =>
      rolloverAllBaseMutateAsync(
        {
          date: activeDate,
          targetDocId: dailyDoc?.id ?? null,
          sourceDocId: prevOutlineDocId,
        },
        options,
      ),
    [activeDate, dailyDoc?.id, prevOutlineDocId, rolloverAllBaseMutateAsync],
  );
  const rolloverAllMutation = useMemo(
    () => ({
      ...rolloverAllBase,
      mutate: rolloverAllMutate,
      mutateAsync: rolloverAllMutateAsync,
    }),
    [rolloverAllBase, rolloverAllMutate, rolloverAllMutateAsync],
  );

  const rolloverSelectedBase = useMutation({
    mutationFn: async (vars: {
      readonly nodeIds: readonly OutlineNodeId[];
      readonly date: string;
      readonly targetDocId: DocumentId | null;
      readonly sourceDocId: DocumentId | null;
      readonly todos: readonly OutlineNode[];
    }) => {
      if (!vars.targetDocId || vars.nodeIds.length === 0) return;
      const cachedOutlineNodes = vars.sourceDocId
        ? queryClient.getQueryData<readonly OutlineNode[]>(
            inkadeQueryKeys.outlineNodes(vars.sourceDocId),
          )
        : undefined;
      const cachedDailyNodes = vars.sourceDocId
        ? queryClient
            .getQueriesData<DailyOutlineResponse>({ queryKey: [...inkadeQueryKeys.all, "daily"] })
            .find(([, data]) => data?.document.id === vars.sourceDocId)?.[1]?.nodes
        : undefined;
      const mergedById = new Map<OutlineNodeId, OutlineNode>();
      for (const node of cachedOutlineNodes ?? cachedDailyNodes ?? []) {
        mergedById.set(node.id, node);
      }
      for (const todo of vars.todos) {
        if (!mergedById.has(todo.id)) {
          mergedById.set(todo.id, todo);
        }
      }

      // Preserve subtree hierarchy, task schedule/priority/recurrence metadata, and sourceBindingId.
      // Note: updateThreadBindingInputSchema does not permit rebinding documentId/nodeId on
      // existing AdeThreadBinding rows, so sourceBindingId is faithfully preserved on cloned nodes.
      const { operations, clonedSourceNodeIds } = buildClonedSubtreesBatchOps(
        [...mergedById.values()],
        vars.nodeIds,
        {
          targetScheduledDate: vars.date,
          tempIdPrefix: "rollover",
        },
      );
      if (operations.length === 0) return;

      await client.outlineNodes.batch({
        documentId: vars.targetDocId,
        operations: [...operations],
      });

      if (vars.sourceDocId && clonedSourceNodeIds.length > 0) {
        await client.outlineNodes.batch({
          documentId: vars.sourceDocId,
          operations: clonedSourceNodeIds.map((nodeId) => ({
            op: "update" as const,
            nodeId,
            rolledOverToDocId: vars.targetDocId!,
          })),
        });
      }
    },
    onSuccess: (_data, vars) => {
      if (vars.targetDocId && vars.targetDocId === dailyDoc?.id) {
        dismissRollover();
      } else if (vars.targetDocId) {
        try {
          window.localStorage.setItem(`inkade:rollover-dismissed:${vars.targetDocId}`, "1");
        } catch {
          // ignore
        }
      }
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(vars.date) });
      if (vars.sourceDocId) {
        void queryClient.invalidateQueries({
          queryKey: inkadeQueryKeys.outlineNodes(vars.sourceDocId),
        });
      }
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "tasks"] });
      inkadeNotifier.success(t("daily.carriedOverCount", { count: new Set(vars.nodeIds).size }));
    },
    onError: (err, vars) => {
      if (err instanceof OutlineBatchChunkError && err.partialResult.documentId !== null) {
        if (err.partialResult.documentId === vars.targetDocId) {
          queryClient.setQueryData<DailyOutlineResponse>(
            inkadeQueryKeys.dailyOutline(vars.date),
            (prev) => (prev ? { ...prev, nodes: err.partialResult.nodes } : prev),
          );
        } else if (vars.sourceDocId && err.partialResult.documentId === vars.sourceDocId) {
          queryClient.setQueryData(
            inkadeQueryKeys.outlineNodes(vars.sourceDocId),
            err.partialResult.nodes,
          );
        }
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(vars.date) });
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
        void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "tasks"] });
        inkadeNotifier.error(
          t("daily.batchPartialSaveFailed", {
            committed: err.failedChunkIndex,
            total: err.totalChunks,
          }),
          err,
        );
        return;
      }
      inkadeNotifier.error(t("daily.carryOverFailed"), err);
    },
  });

  const { mutate: rolloverSelectedBaseMutate, mutateAsync: rolloverSelectedBaseMutateAsync } =
    rolloverSelectedBase;
  const rolloverSelectedMutate = useCallback(
    (
      nodeIds: readonly OutlineNodeId[],
      options?: Parameters<typeof rolloverSelectedBaseMutate>[1],
    ) => {
      rolloverSelectedBaseMutate(
        {
          nodeIds,
          date: activeDate,
          targetDocId: dailyDoc?.id ?? null,
          sourceDocId: prevOutlineDocId,
          todos: rolloverTodos,
        },
        options,
      );
    },
    [activeDate, dailyDoc?.id, prevOutlineDocId, rolloverSelectedBaseMutate, rolloverTodos],
  );
  const rolloverSelectedMutateAsync = useCallback(
    (
      nodeIds: readonly OutlineNodeId[],
      options?: Parameters<typeof rolloverSelectedBaseMutateAsync>[1],
    ) =>
      rolloverSelectedBaseMutateAsync(
        {
          nodeIds,
          date: activeDate,
          targetDocId: dailyDoc?.id ?? null,
          sourceDocId: prevOutlineDocId,
          todos: rolloverTodos,
        },
        options,
      ),
    [activeDate, dailyDoc?.id, prevOutlineDocId, rolloverSelectedBaseMutateAsync, rolloverTodos],
  );
  const rolloverSelectedMutation = useMemo(
    () => ({
      ...rolloverSelectedBase,
      mutate: rolloverSelectedMutate,
      mutateAsync: rolloverSelectedMutateAsync,
    }),
    [rolloverSelectedBase, rolloverSelectedMutate, rolloverSelectedMutateAsync],
  );

  const markBindingReadMutation = useMutation({
    mutationFn: (bindingId: ThreadBindingId) =>
      client.threadBindings.update(bindingId, { unreadResult: false }),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: [...inkadeQueryKeys.all, "thread-bindings"],
      });
    },
    onError: (err) => inkadeNotifier.error(t("daily.markReadFailed"), err),
  });

  const unbindMutation = useMutation({
    mutationFn: (bindingId: ThreadBindingId) => client.threadBindings.delete(bindingId),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: [...inkadeQueryKeys.all, "thread-bindings"],
      });
      inkadeNotifier.success(t("daily.unboundAde"));
    },
    onError: (err) => inkadeNotifier.error(t("daily.unbindFailed"), err),
  });

  const invalidateControlRoomQueries = useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: [...inkadeQueryKeys.all, "thread-bindings"],
    });
    void queryClient.invalidateQueries({
      queryKey: inkadeQueryKeys.workspaceSummary(),
    });
  }, [queryClient]);

  const approveBindingMutation = useMutation({
    mutationFn: (vars: {
      readonly bindingId: ThreadBindingId;
      readonly approvalId?: string | undefined;
      readonly decision: AgentApprovalDecision;
      readonly note?: string | undefined;
    }) =>
      client.threadBindings.approve(vars.bindingId, {
        ...(vars.approvalId ? { approvalId: vars.approvalId } : {}),
        decision: vars.decision,
        ...(vars.note ? { note: vars.note } : {}),
      }),
    onSuccess: (updated, vars) => {
      queryClient.setQueriesData<readonly AdeThreadBinding[]>(
        { queryKey: [...inkadeQueryKeys.all, "thread-bindings"] },
        (prev) => (prev ? prev.map((b) => (b.id === updated.id ? updated : b)) : prev),
      );
      setRecentApprovalIds((prev) => {
        const next = new Set(prev);
        next.add(vars.bindingId);
        return next;
      });
      invalidateControlRoomQueries();
      inkadeNotifier.success(t("agentControl.approvalSuccessToast"));
    },
    onError: (err) => inkadeNotifier.error(t("agentControl.approvalFailedToast"), err),
  });

  const undoApprovalMutation = useMutation({
    mutationFn: async (binding: AdeThreadBinding) => {
      if (!binding.pendingApproval) return binding;
      return client.threadBindings.update(binding.id, {
        status: "waiting_input",
        pendingApproval: {
          ...binding.pendingApproval,
          decision: null,
          decisionNote: null,
          decidedAt: null,
        },
      });
    },
    onSuccess: (updated, binding) => {
      queryClient.setQueriesData<readonly AdeThreadBinding[]>(
        { queryKey: [...inkadeQueryKeys.all, "thread-bindings"] },
        (prev) => (prev ? prev.map((b) => (b.id === updated.id ? updated : b)) : prev),
      );
      setRecentApprovalIds((prev) => {
        const next = new Set(prev);
        next.delete(binding.id);
        return next;
      });
      invalidateControlRoomQueries();
      inkadeNotifier.success(t("agentControl.approvalUndoToast"));
    },
    onError: (err) => inkadeNotifier.error(t("agentControl.approvalFailedToast"), err),
  });

  const steerBindingMutation = useMutation({
    mutationFn: (vars: {
      readonly bindingId: ThreadBindingId;
      readonly text: string;
      readonly mode: AgentSteeringMode;
    }) =>
      client.threadBindings.steer(vars.bindingId, {
        text: vars.text,
        mode: vars.mode,
      }),
    onSuccess: (_data, vars) => {
      setSteeringDraftById((prev) => ({ ...prev, [vars.bindingId]: "" }));
      invalidateControlRoomQueries();
      inkadeNotifier.success(t("agentControl.steeringSentToast"));
    },
    onError: (err) => inkadeNotifier.error(t("agentControl.steeringFailedToast"), err),
  });

  const quickDispatchMutation = useMutation({
    mutationFn: async (payload: AgentComposerSubmitPayload) => {
      if (!dailyDoc) throw new Error("No active daily document");
      const targetDocId = payload.mentionedDocIds[0] ?? dailyDoc.id;
      const docTitle = docsById.get(targetDocId)?.title ?? dailyDoc.title;
      const mentionSuffix =
        payload.mentionedDocIds.length > 0
          ? payload.mentionedDocIds
              .map((docId) => `[[${docsById.get(docId)?.title ?? docId}]]`)
              .join(" ")
          : "";
      const summary = [
        payload.prompt.trim(),
        mentionSuffix ? `@${mentionSuffix}` : "",
        payload.suggestionMode ? "[Track Changes]" : "",
      ]
        .filter(Boolean)
        .join(" ")
        .trim();

      return client.threadBindings.upsert({
        documentId: targetDocId,
        nodeId: null,
        adeKind: payload.adeKind,
        externalThreadId: `thr_pending_${Date.now().toString(36)}`,
        title: payload.prompt.trim().slice(0, 80) || docTitle,
        status: "queued",
        lastSummary: summary || null,
        unreadResult: false,
      });
    },
    onSuccess: () => {
      invalidateControlRoomQueries();
      inkadeNotifier.success(
        t("agentControl.composerDispatchedToast"),
        t("agentControl.composerDispatchedDesc"),
      );
    },
    onError: (err) => inkadeNotifier.error(t("dialogs.dispatchFailed"), err),
  });

  const updateTaskScheduleBase = useMutation({
    mutationFn: async (vars: {
      readonly nodeId: OutlineNodeId;
      readonly patch: TaskSchedulePatch;
      readonly date: string;
    }) => {
      return client.tasks.update(vars.nodeId, {
        ...(vars.patch.scheduledDate !== undefined
          ? { scheduledDate: vars.patch.scheduledDate }
          : {}),
        ...(vars.patch.scheduledStartMin !== undefined
          ? { scheduledStartMin: vars.patch.scheduledStartMin }
          : {}),
        ...(vars.patch.scheduledSlot !== undefined
          ? { scheduledSlot: vars.patch.scheduledSlot }
          : {}),
        ...(vars.patch.durationMin !== undefined
          ? { durationMin: vars.patch.durationMin }
          : {}),
        ...(vars.patch.priority !== undefined ? { priority: vars.patch.priority } : {}),
        ...(vars.patch.recurrenceRule !== undefined
          ? { recurrenceRule: vars.patch.recurrenceRule }
          : {}),
        ...(vars.patch.dueDate !== undefined ? { dueDate: vars.patch.dueDate } : {}),
      });
    },
    onSuccess: (res, vars) => {
      setSchedulePopoverTaskId(null);
      const queryKey = inkadeQueryKeys.dailyOutline(vars.date);
      queryClient.setQueryData<DailyOutlineResponse>(queryKey, (prev) =>
        prev
          ? {
              ...prev,
              nodes: prev.nodes.map((n) => (n.id === res.node.id ? res.node : n)),
            }
          : prev,
      );
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "tasks"] });
      inkadeNotifier.success(t("daily.scheduleUpdatedToast"));
    },
    onError: (err) => inkadeNotifier.error(t("tasks.rescheduleFailed"), err),
  });

  const { mutate: updateTaskScheduleBaseMutate, mutateAsync: updateTaskScheduleBaseMutateAsync } =
    updateTaskScheduleBase;
  const updateTaskScheduleMutate = useCallback(
    (
      vars: {
        readonly nodeId: OutlineNodeId;
        readonly patch: TaskSchedulePatch;
        readonly date?: string | undefined;
      },
      options?: Parameters<typeof updateTaskScheduleBaseMutate>[1],
    ) => {
      updateTaskScheduleBaseMutate({ ...vars, date: vars.date ?? activeDate }, options);
    },
    [activeDate, updateTaskScheduleBaseMutate],
  );
  const updateTaskScheduleMutateAsync = useCallback(
    (
      vars: {
        readonly nodeId: OutlineNodeId;
        readonly patch: TaskSchedulePatch;
        readonly date?: string | undefined;
      },
      options?: Parameters<typeof updateTaskScheduleBaseMutateAsync>[1],
    ) => updateTaskScheduleBaseMutateAsync({ ...vars, date: vars.date ?? activeDate }, options),
    [activeDate, updateTaskScheduleBaseMutateAsync],
  );
  const updateTaskScheduleMutation = useMemo(
    () => ({
      ...updateTaskScheduleBase,
      mutate: updateTaskScheduleMutate,
      mutateAsync: updateTaskScheduleMutateAsync,
    }),
    [updateTaskScheduleBase, updateTaskScheduleMutate, updateTaskScheduleMutateAsync],
  );

  const handleQuoteToToday = useCallback(
    async (doc: { readonly id: DocumentId; readonly title: string }): Promise<void> => {
      if (!dailyDoc || quotingDocId) return;
      setQuotingDocId(doc.id);
      try {
        await createNodeMutation.mutateAsync({
          documentId: dailyDoc.id,
          parentNodeId: null,
          contentMarkdown: `[[${doc.title}]]`,
          checked: null,
          collapsed: false,
          authorType: "human",
        });
        inkadeNotifier.success(t("daily.serendipityQuotedToast", { title: doc.title }));
      } catch {
        // toast already handled by createNodeMutation
      } finally {
        setQuotingDocId(null);
      }
    },
    [createNodeMutation, dailyDoc, quotingDocId, setQuotingDocId, t],
  );

  return {
    toggleReviewedMutation,
    handleDeferNode,
    applyTemplateMutation,
    handleBatchMutate,
    handleBatchCollapseChange,
    createNodeMutation,
    updateNodeMutation,
    moveNodeMutation,
    deleteNodeMutation,
    rolloverAllMutation,
    rolloverSelectedMutation,
    markBindingReadMutation,
    unbindMutation,
    approveBindingMutation,
    undoApprovalMutation,
    steerBindingMutation,
    quickDispatchMutation,
    updateTaskScheduleMutation,
    handleQuoteToToday,
  };
}
