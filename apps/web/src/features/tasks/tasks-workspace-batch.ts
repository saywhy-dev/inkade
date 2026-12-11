import type { TaskRecord } from "@inkade/core";
import {
  useTasksBatchAndKeyboard,
  type UseTasksBatchAndKeyboardOptions,
} from "./hooks/useTasksBatchAndKeyboard.ts";

type BatchHooks = Pick<
  UseTasksBatchAndKeyboardOptions,
  | "isReadOnly"
  | "scrollToTaskIdRef"
  | "detailTaskId"
  | "clearBatchSelection"
  | "quickAddInputRef"
  | "rowRefs"
  | "selectedBatchIds"
  | "setSelectedBatchIds"
  | "selectedTaskId"
  | "setSelectedTaskId"
  | "dispatchTarget"
  | "setDispatchTarget"
  | "setQuickAddExpanded"
>;

export interface TasksWorkspaceBatchOptions extends BatchHooks {
  readonly allTasks: readonly TaskRecord[];
  readonly visibleOrderedTasks: readonly TaskRecord[];
  readonly whenOpenTaskId: UseTasksBatchAndKeyboardOptions["whenOpenTaskId"];
  readonly setWhenOpenTaskId: UseTasksBatchAndKeyboardOptions["setWhenOpenTaskId"];
  readonly onToggleComplete: (task: TaskRecord, nextCompleted: boolean) => void;
  readonly onJumpToContext: (task: TaskRecord) => void;
  readonly onOpenDetail?: ((task: TaskRecord) => void) | undefined;
}

export function useTasksWorkspaceBatch(options: TasksWorkspaceBatchOptions) {
  return useTasksBatchAndKeyboard({
    isReadOnly: options.isReadOnly,
    allTasks: options.allTasks,
    visibleOrderedTasks: options.visibleOrderedTasks,
    dispatchTarget: options.dispatchTarget,
    whenOpenTaskId: options.whenOpenTaskId,
    selectedTaskId: options.selectedTaskId,
    setSelectedTaskId: options.setSelectedTaskId,
    selectedBatchIds: options.selectedBatchIds,
    setSelectedBatchIds: options.setSelectedBatchIds,
    detailTaskId: options.detailTaskId,
    clearBatchSelection: options.clearBatchSelection,
    quickAddInputRef: options.quickAddInputRef,
    rowRefs: options.rowRefs,
    scrollToTaskIdRef: options.scrollToTaskIdRef,
    setDispatchTarget: options.setDispatchTarget,
    setQuickAddExpanded: options.setQuickAddExpanded,
    setWhenOpenTaskId: options.setWhenOpenTaskId,
    onToggleComplete: options.onToggleComplete,
    onJumpToContext: options.onJumpToContext,
    onOpenDetail: options.onOpenDetail,
  });
}
