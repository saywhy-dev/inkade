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
  readonly onToggleTodo: (node: OutlineNode, nextChecked: boolean, item?: WorkspaceTaskItem) => void;
  readonly onJumpToContext: (item: WorkspaceTaskItem) => void;
  readonly onOpenDetail?: ((item: WorkspaceTaskItem) => void) | undefined;
}

function computeNextBatchSelection(
  prev: ReadonlySet<OutlineNodeId>,
  nodeId: OutlineNodeId,
  shiftKey: boolean,
  lastAnchor: OutlineNodeId | null,
  visibleOrderedTasks: readonly WorkspaceTaskItem[],
): Set<OutlineNodeId> {
  const next = new Set(prev);
  if (shiftKey && lastAnchor) {
    const anchorIdx = visibleOrderedTasks.findIndex((item) => item.node.id === lastAnchor);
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
}

function handleTasksKeydownShortcut(
  event: KeyboardEvent,
  ctx: {
    readonly isReadOnly: boolean;
    readonly visibleOrderedTasks: readonly WorkspaceTaskItem[];
    readonly dispatchTarget: DispatchAdeTarget | null;
    readonly whenOpenNodeId: OutlineNodeId | null;
    readonly effectiveSelectedNodeId: OutlineNodeId | null;
    readonly selectedBatchSize: number;
    readonly clearBatchSelection: () => void;
    readonly focusQuickAdd: () => void;
    readonly setSelectedNodeId: (id: OutlineNodeId | null) => void;
    readonly scrollRowIntoView: (id: OutlineNodeId) => void;
    readonly onToggleTodo: (node: OutlineNode, nextChecked: boolean, item?: WorkspaceTaskItem) => void;
    readonly handleToggleBatchSelect: (nodeId: OutlineNodeId, shiftKey: boolean) => void;
    readonly setWhenOpenNodeId: React.Dispatch<React.SetStateAction<OutlineNodeId | null>>;
    readonly setDispatchTarget: (target: DispatchAdeTarget | null) => void;
    readonly onJumpToContext: (item: WorkspaceTaskItem) => void;
    readonly onOpenDetail?: ((item: WorkspaceTaskItem) => void) | undefined;
  },
): void {
  if (
    event.defaultPrevented ||
    hasActiveOverlayInDom() ||
    isImeEvent(event) ||
    isEditableEventTarget(event.target) ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    ctx.dispatchTarget !== null
  ) {
    return;
  }

  if (event.key === "Escape" && ctx.selectedBatchSize > 0) {
    event.preventDefault();
    ctx.clearBatchSelection();
    return;
  }

  const lower = event.key.toLowerCase();
  if (lower === "n") {
    event.preventDefault();
    ctx.focusQuickAdd();
    return;
  }

  if (ctx.visibleOrderedTasks.length === 0) return;

  const currentIndex = ctx.effectiveSelectedNodeId
    ? ctx.visibleOrderedTasks.findIndex((item) => item.node.id === ctx.effectiveSelectedNodeId)
    : 0;
  const activeItem = ctx.visibleOrderedTasks[Math.max(0, currentIndex)] ?? ctx.visibleOrderedTasks[0];

  if (lower === "j" || event.key === "ArrowDown" || lower === "k" || event.key === "ArrowUp") {
    event.preventDefault();
    const isForward = lower === "j" || event.key === "ArrowDown";
    const nextIdx =
      ctx.effectiveSelectedNodeId === null
        ? isForward
          ? 0
          : ctx.visibleOrderedTasks.length - 1
        : Math.max(
            0,
            Math.min(ctx.visibleOrderedTasks.length - 1, (currentIndex < 0 ? 0 : currentIndex) + (isForward ? 1 : -1)),
          );
    const nextItem = ctx.visibleOrderedTasks[nextIdx];
    if (nextItem) {
      ctx.setSelectedNodeId(nextItem.node.id);
      ctx.scrollRowIntoView(nextItem.node.id);
    }
    return;
  }

  if (!activeItem) return;

  if (event.key === " " && !ctx.isReadOnly) {
    event.preventDefault();
    ctx.onToggleTodo(activeItem.node, activeItem.node.checked !== true, activeItem);
  } else if (lower === "x" && !ctx.isReadOnly) {
    event.preventDefault();
    ctx.handleToggleBatchSelect(activeItem.node.id, event.shiftKey);
  } else if (lower === "s" && !ctx.isReadOnly) {
    event.preventDefault();
    ctx.setWhenOpenNodeId((prev) => (prev === activeItem.node.id ? null : activeItem.node.id));
  } else if (lower === "d" && !ctx.isReadOnly) {
    event.preventDefault();
    dispatchOrOpenThreadDialog(
      {
        documentId: activeItem.document.id,
        documentTitle: activeItem.document.title,
        nodeId: activeItem.node.id,
        excerpt: activeItem.node.contentText || activeItem.node.contentMarkdown,
      },
      ctx.setDispatchTarget,
    );
  } else if (event.key === "Enter" && ctx.whenOpenNodeId === null) {
    event.preventDefault();
    if (event.shiftKey || !ctx.onOpenDetail) ctx.onJumpToContext(activeItem);
    else ctx.onOpenDetail(activeItem);
  }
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
  onOpenDetail,
}: UseTasksBatchAndKeyboardOptions) {
  const lastBatchAnchorRef = useRef<OutlineNodeId | null>(null);
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (focusTimerRef.current !== null) clearTimeout(focusTimerRef.current);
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
      setSelectedBatchIds((prev) =>
        computeNextBatchSelection(prev, nodeId, shiftKey, lastBatchAnchorRef.current, visibleOrderedTasks),
      );
      lastBatchAnchorRef.current = nodeId;
    },
    [isReadOnly, setSelectedBatchIds, visibleOrderedTasks],
  );

  const scrollRowIntoView = useCallback(
    (nodeId: OutlineNodeId): void => {
      if (scrollToNodeIdRef.current) scrollToNodeIdRef.current(nodeId);
      else rowRefs.current.get(nodeId)?.scrollIntoView({ block: "nearest" });
    },
    [rowRefs, scrollToNodeIdRef],
  );

  const focusQuickAdd = useCallback((): void => {
    setQuickAddExpanded(true);
    if (focusTimerRef.current !== null) clearTimeout(focusTimerRef.current);
    focusTimerRef.current = setTimeout(() => {
      focusTimerRef.current = null;
      quickAddInputRef.current?.focus();
    }, 0);
  }, [quickAddInputRef, setQuickAddExpanded]);

  useEventListener("keydown", (event: KeyboardEvent) =>
    handleTasksKeydownShortcut(event, {
      isReadOnly,
      visibleOrderedTasks,
      dispatchTarget,
      whenOpenNodeId,
      effectiveSelectedNodeId,
      selectedBatchSize: selectedBatchIds.size,
      clearBatchSelection,
      focusQuickAdd,
      setSelectedNodeId,
      scrollRowIntoView,
      onToggleTodo,
      handleToggleBatchSelect,
      setWhenOpenNodeId,
      setDispatchTarget,
      onJumpToContext,
      onOpenDetail,
    }),
  );

  const selectedItemsList = useMemo(
    () => allTasks.filter((item) => selectedBatchIds.has(item.node.id)),
    [allTasks, selectedBatchIds],
  );
  const selectedAllCompleted =
    selectedItemsList.length > 0 && selectedItemsList.every((item) => item.node.checked === true);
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
