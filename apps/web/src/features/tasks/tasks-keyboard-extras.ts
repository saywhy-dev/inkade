import type { OutlineNodeId, WorkspaceTaskItem } from "@inkade/core";
import { useEventListener } from "usehooks-ts";
import { hasActiveOverlayInDom, isEditableEventTarget, isImeEvent } from "../../lib/shortcuts.ts";

export interface UseTasksKeyboardExtrasOptions {
  readonly enabled: boolean;
  readonly isReadOnly: boolean;
  readonly dispatchOpen: boolean;
  readonly visibleOrderedTasks: readonly WorkspaceTaskItem[];
  readonly activeNodeId: OutlineNodeId | null;
  readonly onOpenDetail: (item: WorkspaceTaskItem) => void;
  readonly onCyclePriority: (item: WorkspaceTaskItem) => void;
}

/**
 * Capture-phase single-key extras for the Tasks list. Registered in the capture phase so it can
 * own `Enter` (→ detail drawer) and `P` (→ priority cycle) before the shared navigation handler
 * turns `Enter` into a context jump. Space / X / S / D / J / K stay in the shared handler.
 */
export function useTasksKeyboardExtras({
  enabled,
  isReadOnly,
  dispatchOpen,
  visibleOrderedTasks,
  activeNodeId,
  onOpenDetail,
  onCyclePriority,
}: UseTasksKeyboardExtrasOptions): void {
  useEventListener(
    "keydown",
    (event: KeyboardEvent) => {
      if (!enabled || isReadOnly) return;
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        isImeEvent(event) ||
        dispatchOpen ||
        isEditableEventTarget(event.target) ||
        hasActiveOverlayInDom()
      ) {
        return;
      }

      const activeItem = activeNodeId
        ? visibleOrderedTasks.find((item) => item.node.id === activeNodeId)
        : undefined;
      if (!activeItem) return;

      if (event.key === "Enter") {
        event.preventDefault();
        onOpenDetail(activeItem);
        return;
      }
      if (event.key.toLowerCase() === "p") {
        event.preventDefault();
        onCyclePriority(activeItem);
      }
    },
    undefined,
    { capture: true },
  );
}
