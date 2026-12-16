import type { TaskId } from "@inkade/core";
import { useRef, useState } from "react";
import type { DispatchAdeTarget } from "../shell/DispatchAdeDialog.tsx";

/** All mutable UI coordinates of the Tasks workspace that no query or mutation owns. */
export function useTasksWorkspaceSelectionState() {
  const [dispatchTarget, setDispatchTarget] = useState<DispatchAdeTarget | null>(null);
  const [quickAddExpanded, setQuickAddExpanded] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState<TaskId | null>(null);
  const [detailTaskId, setDetailTaskId] = useState<TaskId | null>(null);
  const [priorityPickerTaskId, setPriorityPickerTaskId] = useState<TaskId | null>(null);
  const [selectedBatchIds, setSelectedBatchIds] = useState<ReadonlySet<TaskId>>(
    () => new Set(),
  );
  const quickAddInputRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<Map<TaskId, HTMLDivElement>>(new Map());

  return {
    dispatchTarget,
    setDispatchTarget,
    quickAddExpanded,
    setQuickAddExpanded,
    selectedTaskId,
    setSelectedTaskId,
    detailTaskId,
    setDetailTaskId,
    priorityPickerTaskId,
    setPriorityPickerTaskId,
    selectedBatchIds,
    setSelectedBatchIds,
    quickAddInputRef,
    rowRefs,
  };
}
