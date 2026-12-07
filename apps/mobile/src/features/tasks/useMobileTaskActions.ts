import type { TaskPriority, UpdateTaskInput, WorkspaceTaskItem } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, inkadeQueryKeys } from "@inkade/sdk";
import {
  useLocalFirstMarkdownTaskPatch,
  useLocalFirstOutlineBatch,
} from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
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

function patchCachedTaskItem(
  item: WorkspaceTaskItem,
  patch: UpdateTaskInput,
): WorkspaceTaskItem {
  const nextChecked = patch.checked ?? patch.completed;
  const nowIso = new Date().toISOString();
  return {
    ...item,
    node: {
      ...item.node,
      ...(nextChecked !== undefined
        ? {
            checked: nextChecked,
            completedAt: nextChecked ? nowIso : null,
          }
        : {}),
      ...(patch.scheduledDate !== undefined ? { scheduledDate: patch.scheduledDate } : {}),
      ...(patch.dueDate !== undefined ? { dueDate: patch.dueDate } : {}),
      ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
      ...(patch.noteMarkdown !== undefined ? { noteMarkdown: patch.noteMarkdown } : {}),
      updatedAt: nowIso,
    },
  };
}

export function useMobileTaskActions() {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const markdownPatch = useLocalFirstMarkdownTaskPatch();
  const outlineBatch = useLocalFirstOutlineBatch();
  const [undoToast, setUndoToast] = useState<TaskUndoToastState | null>(null);

  const dismissUndoToast = useCallback(() => {
    setUndoToast(null);
  }, []);

  const applyTaskPatch = useCallback(
    async (task: WorkspaceTaskItem, patch: UpdateTaskInput): Promise<boolean> => {
      const targetRowKey = getMobileTaskRowKey(task);
      const target = buildTaskPatchTarget(task);

      queryClient.setQueriesData<readonly WorkspaceTaskItem[]>(
        { queryKey: inkadeQueryKeys.tasksPrefix() },
        (prev) =>
          prev
            ? prev.map((entry) =>
                getMobileTaskRowKey(entry) === targetRowKey
                  ? patchCachedTaskItem(entry, patch)
                  : entry,
              )
            : prev,
      );

      try {
        if (target.engine === "markdown") {
          await markdownPatch.mutateAsync({
            documentId: target.documentId,
            selector: target.selector,
            patch,
            ...(target.taskId ? { taskId: target.taskId } : {}),
          });
        } else {
          const checkedVal = patch.checked ?? patch.completed;
          await outlineBatch.mutateAsync({
            documentId: target.documentId,
            ...(target.dailyDate ? { dailyDate: target.dailyDate } : {}),
            operations: [
              {
                op: "update",
                nodeId: target.nodeId,
                ...(checkedVal !== undefined ? { checked: checkedVal } : {}),
                ...(patch.scheduledDate !== undefined
                  ? { scheduledDate: patch.scheduledDate }
                  : {}),
                ...(patch.dueDate !== undefined ? { dueDate: patch.dueDate } : {}),
                ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
                ...(patch.noteMarkdown !== undefined ? { noteMarkdown: patch.noteMarkdown } : {}),
              },
            ],
          });
        }

        void Promise.all(inkadeInvalidations.taskChanged(queryClient)).catch(() => {
          /* Best-effort task query refresh after local-first enqueue */
        });
        return true;
      } catch {
        void Promise.all(inkadeInvalidations.taskChanged(queryClient)).catch(() => {
          /* Best-effort rollback refresh */
        });
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        setUndoToast({
          message: t("tasks.toggleFailed"),
          tone: "error",
        });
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

      const ok = await applyTaskPatch(task, {
        checked: nextChecked,
        completed: nextChecked,
      });
      if (!ok) return;

      const label = (task.node.contentText || task.node.contentMarkdown).trim();
      setUndoToast({
        message: nextChecked
          ? t("tasks.completedUndoToast", { title: label })
          : t("tasks.batchReopen"),
        tone: nextChecked ? "success" : "default",
        onUndo: () => {
          setUndoToast(null);
          void applyTaskPatch(task, {
            checked: prevChecked,
            completed: prevChecked,
          });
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

  return {
    undoToast,
    dismissUndoToast,
    toggleTaskDone,
    deferTaskToTomorrow,
    updateTaskPriority,
    isMutating: markdownPatch.isPending || outlineBatch.isPending,
  };
}
