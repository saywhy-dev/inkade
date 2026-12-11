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
  readonly onJumpToContext: (item: WorkspaceTaskItem) => void;
  readonly onOpenPriorityPicker: (item: WorkspaceTaskItem) => void;
}

/**
 * Capture-phase single-key extras for Tasks (list & board). Owns `Enter` (→ detail drawer),
 * `Shift+Enter` (→ jump to source document context), and `P` (→ open priority picker popover).
 */
export function useTasksKeyboardExtras({
  enabled,
  isReadOnly,
  dispatchOpen,
  visibleOrderedTasks,
  activeNodeId,
  onOpenDetail,
  onJumpToContext,
  onOpenPriorityPicker,
}: UseTasksKeyboardExtrasOptions): void {
  useEventListener(
    "keydown",
    (event: KeyboardEvent) => {
      if (!enabled) return;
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

      const activeItem =
        (activeNodeId
          ? visibleOrderedTasks.find((item) => item.node.id === activeNodeId)
          : undefined) ?? visibleOrderedTasks[0];
      if (!activeItem) return;

      if (event.key === "Enter") {
        event.preventDefault();
        if (event.shiftKey) onJumpToContext(activeItem);
        else onOpenDetail(activeItem);
        return;
      }
      if (!isReadOnly && !event.shiftKey && event.key.toLowerCase() === "p") {
        event.preventDefault();
        onOpenPriorityPicker(activeItem);
      }
    },
    undefined,
    { capture: true },
  );
}
