import type { OutlineNode, OutlineNodeId, WorkspaceTaskItem } from "@inkade/core";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useEventListener } from "usehooks-ts";
import { hasActiveOverlayInDom, isEditableEventTarget, isImeEvent } from "../../../lib/shortcuts.ts";
import type { DispatchAdeTarget } from "../../shell/DispatchAdeDialog.tsx";
import { dispatchOrOpenThreadDialog } from "../../shell/embed-host-bridge.ts";

export interface UseTasksBatchAndKeyboardOptions {
  readonly isReadOnly: boolean;
  readonly allTasks: readonly WorkspaceTaskItem[];
  readonly visibleOrderedTasks: readonly WorkspaceTaskItem[];
  readonly dispatchTarget: DispatchAdeTarget | null;
  readonly whenOpenNodeId: OutlineNodeId | null;
  readonly selectedNodeId: OutlineNodeId | null;
  readonly setSelectedNodeId: (id: OutlineNodeId | null) => void;
  readonly selectedBatchIds: ReadonlySet<OutlineNodeId>;
  readonly setSelectedBatchIds: React.Dispatch<React.SetStateAction<ReadonlySet<OutlineNodeId>>>;
  readonly detailNodeId: OutlineNodeId | null;
  readonly clearBatchSelection: () => void;
  readonly quickAddInputRef: React.RefObject<HTMLInputElement | null>;
  readonly rowRefs: React.RefObject<Map<OutlineNodeId, HTMLDivElement>>;
  readonly scrollToNodeIdRef: React.RefObject<((nodeId: OutlineNodeId) => void) | null>;
  readonly setDispatchTarget: (target: DispatchAdeTarget | null) => void;
  readonly setQuickAddExpanded: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setWhenOpenNodeId: React.Dispatch<React.SetStateAction<OutlineNodeId | null>>;
  readonly onToggleTodo: (node: OutlineNode, nextChecked: boolean) => void;
  readonly onJumpToContext: (item: WorkspaceTaskItem) => void;
}

export function useTasksBatchAndKeyboard({
  isReadOnly,
  allTasks,
  visibleOrderedTasks,
  dispatchTarget,
  whenOpenNodeId,
  selectedNodeId,
  setSelectedNodeId,
  selectedBatchIds,
  setSelectedBatchIds,
  detailNodeId,
  clearBatchSelection,
  quickAddInputRef,
  rowRefs,
  scrollToNodeIdRef,
  setDispatchTarget,
  setQuickAddExpanded,
  setWhenOpenNodeId,
  onToggleTodo,
  onJumpToContext,
}: UseTasksBatchAndKeyboardOptions) {
  const lastBatchAnchorRef = useRef<OutlineNodeId | null>(null);
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (focusTimerRef.current !== null) {
        clearTimeout(focusTimerRef.current);
      }
    };
  }, []);

  const effectiveSelectedNodeId = useMemo(
    () =>
      selectedNodeId && visibleOrderedTasks.some((item) => item.node.id === selectedNodeId)
        ? selectedNodeId
        : null,
    [selectedNodeId, visibleOrderedTasks],
  );

  const handleToggleBatchSelect = useCallback(
    (nodeId: OutlineNodeId, shiftKey: boolean): void => {
      if (isReadOnly) return;
      setSelectedBatchIds((prev) => {
        const next = new Set(prev);
        if (shiftKey && lastBatchAnchorRef.current) {
          const anchorIdx = visibleOrderedTasks.findIndex(
            (item) => item.node.id === lastBatchAnchorRef.current,
          );
          const currentIdx = visibleOrderedTasks.findIndex((item) => item.node.id === nodeId);
          if (anchorIdx >= 0 && currentIdx >= 0) {
            const start = Math.min(anchorIdx, currentIdx);
            const end = Math.max(anchorIdx, currentIdx);
            for (let i = start; i <= end; i += 1) {
              const target = visibleOrderedTasks[i];
              if (target) next.add(target.node.id);
            }
            return next;
          }
        }
        if (next.has(nodeId)) next.delete(nodeId);
        else next.add(nodeId);
        return next;
      });
      lastBatchAnchorRef.current = nodeId;
    },
    [isReadOnly, setSelectedBatchIds, visibleOrderedTasks],
  );

  const scrollRowIntoView = useCallback(
    (nodeId: OutlineNodeId): void => {
      if (scrollToNodeIdRef.current) {
        scrollToNodeIdRef.current(nodeId);
      } else {
        rowRefs.current.get(nodeId)?.scrollIntoView({ block: "nearest" });
      }
    },
    [rowRefs, scrollToNodeIdRef],
  );

  useEventListener("keydown", (event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      hasActiveOverlayInDom() ||
      isImeEvent(event) ||
      isEditableEventTarget(event.target) ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      dispatchTarget !== null
    ) {
      return;
    }

    if (event.key === "Escape" && selectedBatchIds.size > 0) {
      event.preventDefault();
      clearBatchSelection();
      return;
    }

    const lower = event.key.toLowerCase();
    if (lower === "n") {
      event.preventDefault();
      setQuickAddExpanded(true);
      if (focusTimerRef.current !== null) clearTimeout(focusTimerRef.current);
      focusTimerRef.current = setTimeout(() => {
        focusTimerRef.current = null;
        quickAddInputRef.current?.focus();
      }, 0);
      return;
    }

    if (visibleOrderedTasks.length === 0) return;

    const currentIndex = effectiveSelectedNodeId
      ? visibleOrderedTasks.findIndex((item) => item.node.id === effectiveSelectedNodeId)
      : 0;
    const activeItem = visibleOrderedTasks[Math.max(0, currentIndex)] ?? visibleOrderedTasks[0];

    if (lower === "j" || event.key === "ArrowDown" || lower === "k" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = lower === "j" || event.key === "ArrowDown" ? 1 : -1;
      const baseIndex = currentIndex < 0 ? 0 : currentIndex + delta;
      const nextIdx = Math.max(0, Math.min(visibleOrderedTasks.length - 1, baseIndex));
      const nextItem = visibleOrderedTasks[nextIdx];
      if (nextItem) {
        setSelectedNodeId(nextItem.node.id);
        scrollRowIntoView(nextItem.node.id);
      }
      return;
    }

    if (!activeItem) return;

    if (event.key === " " && !isReadOnly) {
      event.preventDefault();
      onToggleTodo(activeItem.node, activeItem.node.checked !== true);
    } else if (lower === "x" && !isReadOnly) {
      event.preventDefault();
      handleToggleBatchSelect(activeItem.node.id, event.shiftKey);
    } else if (lower === "s" && !isReadOnly) {
      event.preventDefault();
      setWhenOpenNodeId((prev) => (prev === activeItem.node.id ? null : activeItem.node.id));
    } else if (lower === "d" && !isReadOnly) {
      event.preventDefault();
      dispatchOrOpenThreadDialog(
        {
          documentId: activeItem.document.id,
          documentTitle: activeItem.document.title,
          nodeId: activeItem.node.id,
          excerpt: activeItem.node.contentText || activeItem.node.contentMarkdown,
        },
        setDispatchTarget,
      );
    } else if (event.key === "Enter" && whenOpenNodeId === null) {
      event.preventDefault();
      onJumpToContext(activeItem);
    }
  });

  const selectedItemsList = useMemo(
    () => allTasks.filter((item) => selectedBatchIds.has(item.node.id)),
    [allTasks, selectedBatchIds],
  );
  const selectedAllCompleted =
    selectedItemsList.length > 0 &&
    selectedItemsList.every((item) => item.node.checked === true);
  const selectedIdsArray = useMemo(() => [...selectedBatchIds], [selectedBatchIds]);
  const detailItem = useMemo(
    () => (detailNodeId ? allTasks.find((tItem) => tItem.node.id === detailNodeId) ?? null : null),
    [allTasks, detailNodeId],
  );

  return {
    selectedNodeId: effectiveSelectedNodeId,
    detailItem,
    selectedAllCompleted,
    selectedIdsArray,
    handleToggleBatchSelect,
  };
}
