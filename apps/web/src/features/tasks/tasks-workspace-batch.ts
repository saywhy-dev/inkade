import type { OutlineNode, WorkspaceTaskItem } from "@inkade/core";
import {
  useTasksBatchAndKeyboard,
  type UseTasksBatchAndKeyboardOptions,
} from "./hooks/useTasksBatchAndKeyboard.ts";

type BatchHooks = Pick<
  UseTasksBatchAndKeyboardOptions,
  | "isReadOnly"
  | "scrollToNodeIdRef"
  | "detailNodeId"
  | "clearBatchSelection"
  | "quickAddInputRef"
  | "rowRefs"
  | "selectedBatchIds"
  | "setSelectedBatchIds"
  | "selectedNodeId"
  | "setSelectedNodeId"
  | "dispatchTarget"
  | "setDispatchTarget"
  | "setQuickAddExpanded"
>;

export interface TasksWorkspaceBatchOptions extends BatchHooks {
  readonly allTasks: readonly WorkspaceTaskItem[];
  readonly visibleOrderedTasks: readonly WorkspaceTaskItem[];
  readonly whenOpenNodeId: UseTasksBatchAndKeyboardOptions["whenOpenNodeId"];
  readonly setWhenOpenNodeId: UseTasksBatchAndKeyboardOptions["setWhenOpenNodeId"];
  readonly onToggleTodo: (node: OutlineNode, nextChecked: boolean, item?: WorkspaceTaskItem) => void;
  readonly onJumpToContext: (item: WorkspaceTaskItem) => void;
  readonly onOpenDetail?: ((item: WorkspaceTaskItem) => void) | undefined;
}

/** Bind the generic batch/keyboard primitive to the workspace's own selection state. */
export function useTasksWorkspaceBatch(options: TasksWorkspaceBatchOptions) {
  return useTasksBatchAndKeyboard({
    isReadOnly: options.isReadOnly,
    allTasks: options.allTasks,
    visibleOrderedTasks: options.visibleOrderedTasks,
    dispatchTarget: options.dispatchTarget,
    whenOpenNodeId: options.whenOpenNodeId,
    selectedNodeId: options.selectedNodeId,
    setSelectedNodeId: options.setSelectedNodeId,
    selectedBatchIds: options.selectedBatchIds,
    setSelectedBatchIds: options.setSelectedBatchIds,
    detailNodeId: options.detailNodeId,
    clearBatchSelection: options.clearBatchSelection,
    quickAddInputRef: options.quickAddInputRef,
    rowRefs: options.rowRefs,
    scrollToNodeIdRef: options.scrollToNodeIdRef,
    setDispatchTarget: options.setDispatchTarget,
    setQuickAddExpanded: options.setQuickAddExpanded,
    setWhenOpenNodeId: options.setWhenOpenNodeId,
    onToggleTodo: options.onToggleTodo,
    onJumpToContext: options.onJumpToContext,
    onOpenDetail: options.onOpenDetail,
  });
}
