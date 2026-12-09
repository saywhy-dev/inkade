import type {
  PaginatedTaskListResponse,
  TaskPriority,
  UpdateTaskInput,
  WorkspaceTaskItem,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, inkadeQueryKeys } from "@inkade/sdk";
import {
  useLocalFirstMarkdownTaskPatch,
  useLocalFirstOutlineBatch,
  type LocalFirstMarkdownTaskPatchInput,
  type LocalFirstOutlineBatchInput,
} from "@inkade/sdk/react";
import { useQueryClient, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { triggerImpactHaptic, triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import {
  buildTaskPatchTarget,
  computeTomorrowIsoDate,
  getMobileTaskRowKey,
} from "./task-helpers.ts";

export interface TaskUndoToastState {
  readonly message: string;
  readonly tone: "default" | "success" | "warning" | "error";
  readonly onUndo?: (() => void | Promise<void>) | undefined;
}

type CachedTasksData =
  | readonly WorkspaceTaskItem[]
  | InfiniteData<PaginatedTaskListResponse, number>;

function patchCachedTaskItem(item: WorkspaceTaskItem, patch: UpdateTaskInput): WorkspaceTaskItem {
  const nextChecked = patch.checked ?? patch.completed;
  const nowIso = new Date().toISOString();
  return {
    ...item,
    node: {
      ...item.node,
      ...(nextChecked !== undefined ? { checked: nextChecked, completedAt: nextChecked ? nowIso : null } : {}),
      ...(patch.scheduledDate !== undefined ? { scheduledDate: patch.scheduledDate } : {}),
      ...(patch.dueDate !== undefined ? { dueDate: patch.dueDate } : {}),
      ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
      ...(patch.noteMarkdown !== undefined ? { noteMarkdown: patch.noteMarkdown } : {}),
      updatedAt: nowIso,
    },
  };
}

function isInfiniteTasksData(data: unknown): data is InfiniteData<PaginatedTaskListResponse, number> {
  return Boolean(data && typeof data === "object" && "pages" in data && Array.isArray((data as { pages?: unknown }).pages));
}

function applyOptimisticTaskCachePatch(
  queryClient: QueryClient,
  targetRowKey: string,
  patch: UpdateTaskInput,
): void {
  const patchList = (list: readonly WorkspaceTaskItem[]) =>
    list.map((entry) =>
      getMobileTaskRowKey(entry) === targetRowKey ? patchCachedTaskItem(entry, patch) : entry,
    );

  queryClient.setQueriesData<CachedTasksData>(
    { queryKey: inkadeQueryKeys.tasksPrefix() },
    (prev) => {
      if (!prev) return prev;
      if (Array.isArray(prev)) return patchList(prev);
      if (isInfiniteTasksData(prev)) {
        return {
          ...prev,
          pages: prev.pages.map((page) => ({ ...page, tasks: patchList(page.tasks) })),
        };
      }
      return prev;
    },
  );
}

async function dispatchTaskPatchMutation(
  task: WorkspaceTaskItem,
  patch: UpdateTaskInput,
  markdownPatch: (vars: LocalFirstMarkdownTaskPatchInput) => Promise<unknown>,
  outlineBatch: (vars: LocalFirstOutlineBatchInput) => Promise<unknown>,
): Promise<void> {
  const target = buildTaskPatchTarget(task);
  if (target.engine === "markdown") {
    await markdownPatch({
      documentId: target.documentId,
      selector: target.selector,
      patch,
      ...(target.taskId ? { taskId: target.taskId } : {}),
    });
    return;
  }
  const checkedVal = patch.checked ?? patch.completed;
  await outlineBatch({
    documentId: target.documentId,
    ...(target.dailyDate ? { dailyDate: target.dailyDate } : {}),
    operations: [
      {
        op: "update",
        nodeId: target.nodeId,
        ...(checkedVal !== undefined ? { checked: checkedVal } : {}),
        ...(patch.scheduledDate !== undefined ? { scheduledDate: patch.scheduledDate } : {}),
        ...(patch.dueDate !== undefined ? { dueDate: patch.dueDate } : {}),
        ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
        ...(patch.noteMarkdown !== undefined ? { noteMarkdown: patch.noteMarkdown } : {}),
      },
    ],
  });
}

export function useMobileTaskActions() {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const markdownPatch = useLocalFirstMarkdownTaskPatch();
  const outlineBatch = useLocalFirstOutlineBatch();
  const [undoToast, setUndoToast] = useState<TaskUndoToastState | null>(null);

  const dismissUndoToast = useCallback(() => setUndoToast(null), []);

  const applyTaskPatch = useCallback(
    async (task: WorkspaceTaskItem, patch: UpdateTaskInput): Promise<boolean> => {
      applyOptimisticTaskCachePatch(queryClient, getMobileTaskRowKey(task), patch);
      try {
        await dispatchTaskPatchMutation(
          task,
          patch,
          (vars) => markdownPatch.mutateAsync(vars),
          (vars) => outlineBatch.mutateAsync(vars),
        );
        void Promise.all(inkadeInvalidations.taskChanged(queryClient)).catch(() => {
          /* Best-effort task query refresh after local-first enqueue */
        });
        return true;
      } catch {
        void Promise.all(inkadeInvalidations.taskChanged(queryClient)).catch(() => {
          /* Best-effort rollback refresh */
        });
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        setUndoToast({ message: t("tasks.toggleFailed"), tone: "error" });
        return false;
      }
    },
    [hapticsEnabled, markdownPatch, outlineBatch, queryClient, t],
  );

  const toggleTaskDone = useCallback(
    async (task: WorkspaceTaskItem): Promise<void> => {
      const prevChecked = task.node.checked === true;
      const nextChecked = !prevChecked;
      void triggerImpactHaptic(hapticsEnabled, "light");
      const ok = await applyTaskPatch(task, { checked: nextChecked, completed: nextChecked });
      if (!ok) return;

      const label = (task.node.contentText || task.node.contentMarkdown).trim();
      setUndoToast({
        message: nextChecked ? t("tasks.completedUndoToast", { title: label }) : t("tasks.batchReopen"),
        tone: nextChecked ? "success" : "default",
        onUndo: () => {
          setUndoToast(null);
          void applyTaskPatch(task, { checked: prevChecked, completed: prevChecked });
        },
      });
    },
    [applyTaskPatch, hapticsEnabled, t],
  );

  const deferTaskToTomorrow = useCallback(
    async (task: WorkspaceTaskItem): Promise<void> => {
      const tomorrowIso = computeTomorrowIsoDate();
      const prevScheduled = task.node.scheduledDate ?? null;
      void triggerImpactHaptic(hapticsEnabled, "medium");
      const ok = await applyTaskPatch(task, { scheduledDate: tomorrowIso });
      if (!ok) return;

      setUndoToast({
        message: t("tasks.whenRescheduledToast", { date: tomorrowIso }),
        tone: "default",
        onUndo: () => {
          setUndoToast(null);
          void applyTaskPatch(task, { scheduledDate: prevScheduled });
        },
      });
    },
    [applyTaskPatch, hapticsEnabled, t],
  );

  const updateTaskPriority = useCallback(
    async (task: WorkspaceTaskItem, priority: TaskPriority | null): Promise<void> => {
      void triggerImpactHaptic(hapticsEnabled, "light");
      await applyTaskPatch(task, { priority });
    },
    [applyTaskPatch, hapticsEnabled],
  );

  return useMemo(
    () => ({
      undoToast,
      dismissUndoToast,
      toggleTaskDone,
      deferTaskToTomorrow,
      updateTaskPriority,
      isMutating: markdownPatch.isPending || outlineBatch.isPending,
    }),
    [
      deferTaskToTomorrow,
      dismissUndoToast,
      markdownPatch.isPending,
      outlineBatch.isPending,
      toggleTaskDone,
      undoToast,
      updateTaskPriority,
    ],
  );
}
