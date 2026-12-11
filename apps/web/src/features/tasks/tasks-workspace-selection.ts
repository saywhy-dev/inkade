import type { OutlineNodeId } from "@inkade/core";
import { useRef, useState } from "react";
import type { DispatchAdeTarget } from "../shell/DispatchAdeDialog.tsx";

/** All mutable UI coordinates of the Tasks workspace that no query or mutation owns. */
export function useTasksWorkspaceSelectionState() {
  const [dispatchTarget, setDispatchTarget] = useState<DispatchAdeTarget | null>(null);
  const [quickAddExpanded, setQuickAddExpanded] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<OutlineNodeId | null>(null);
  const [detailNodeId, setDetailNodeId] = useState<OutlineNodeId | null>(null);
  const [priorityPickerNodeId, setPriorityPickerNodeId] = useState<OutlineNodeId | null>(null);
  const [selectedBatchIds, setSelectedBatchIds] = useState<ReadonlySet<OutlineNodeId>>(
    () => new Set(),
  );
  const quickAddInputRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<Map<OutlineNodeId, HTMLDivElement>>(new Map());

  return {
    dispatchTarget,
    setDispatchTarget,
    quickAddExpanded,
    setQuickAddExpanded,
    selectedNodeId,
    setSelectedNodeId,
    detailNodeId,
    setDetailNodeId,
    priorityPickerNodeId,
    setPriorityPickerNodeId,
    selectedBatchIds,
    setSelectedBatchIds,
    quickAddInputRef,
    rowRefs,
  };
}
