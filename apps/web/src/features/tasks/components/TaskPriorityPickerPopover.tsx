import type { TaskPriority } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Popover, PopoverAnchor, PopoverPopup, SelectPopoverList, StatusDot } from "@inkade/ui";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import {
  getTaskPriorityLabelKey,
  TASK_PRIORITY_STYLES,
} from "../../shared/task-presenters.ts";
import { TASK_PRIORITY_PICKER_OPTIONS } from "../tasks-priority.ts";
import { isImeReactKeyEvent } from "../../../lib/shortcuts.ts";

export interface TaskPriorityPickerPopoverProps {
  readonly open: boolean;
  readonly currentPriority: TaskPriority;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSelectPriority: (priority: TaskPriority) => void;
  readonly onRestoreFocus?: (() => void) | undefined;
}

const SHORTCUT_TO_PRIORITY: Readonly<Record<string, TaskPriority>> = {
  "1": "p1",
  "2": "p2",
  "3": "p3",
  "4": "p4",
  "0": "none",
};

type PickerKeyResult =
  | { readonly kind: "select"; readonly priority: TaskPriority }
  | { readonly kind: "move"; readonly delta: 1 | -1 }
  | { readonly kind: "confirm" }
  | { readonly kind: "close" }
  | null;

function resolvePriorityPickerKeyAction(key: string): PickerKeyResult {
  const quickPriority = SHORTCUT_TO_PRIORITY[key];
  if (quickPriority) return { kind: "select", priority: quickPriority };
  const lower = key.toLowerCase();
  if (key === "ArrowDown" || lower === "j") return { kind: "move", delta: 1 };
  if (key === "ArrowUp" || lower === "k") return { kind: "move", delta: -1 };
  if (key === "Enter") return { kind: "confirm" };
  if (key === "Escape") return { kind: "close" };
  return null;
}

/** Linear-style keyboard-driven priority picker anchored directly over the focused task row/card. */
export function TaskPriorityPickerPopover({
  open,
  currentPriority,
  onOpenChange,
  onSelectPriority,
  onRestoreFocus,
}: TaskPriorityPickerPopoverProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const listRef = useRef<HTMLDivElement | null>(null);
  const initialIndex = TASK_PRIORITY_PICKER_OPTIONS.findIndex(
    (entry) => entry.priority === currentPriority,
  );
  const [highlightedIndex, setHighlightedIndex] = useState(
    initialIndex >= 0 ? initialIndex : 0,
  );

  useEffect(() => {
    if (!open) return;
    const matched = TASK_PRIORITY_PICKER_OPTIONS.findIndex(
      (entry) => entry.priority === currentPriority,
    );
    setHighlightedIndex(matched >= 0 ? matched : 0);
    const frame = window.requestAnimationFrame(() => listRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [currentPriority, open]);

  if (!open) return null;

  const commitPriority = (priority: TaskPriority): void => {
    onSelectPriority(priority);
    onOpenChange(false);
    window.requestAnimationFrame(() => onRestoreFocus?.());
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (isImeReactKeyEvent(event)) return;
    const action = resolvePriorityPickerKeyAction(event.key);
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (action.kind === "select") {
      commitPriority(action.priority);
    } else if (action.kind === "move") {
      const len = TASK_PRIORITY_PICKER_OPTIONS.length;
      setHighlightedIndex((prev) => (prev + action.delta + len) % len);
    } else if (action.kind === "confirm") {
      const target = TASK_PRIORITY_PICKER_OPTIONS[highlightedIndex];
      if (target) commitPriority(target.priority);
    } else {
      onOpenChange(false);
      window.requestAnimationFrame(() => onRestoreFocus?.());
    }
  };

  return (
    <Popover onOpenChange={onOpenChange} open={open}>
      <PopoverAnchor>
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-6 h-full w-40"
        />
      </PopoverAnchor>
      <PopoverPopup
        align="start"
        className="w-56"
        onClick={(e) => e.stopPropagation()}
        sideOffset={6}
        viewportClassName="p-1.5"
      >
        <SelectPopoverList
          activeIndex={highlightedIndex}
          ariaLabel={t("tasks.priorityPickerTitle")}
          listRef={listRef}
          onActiveIndexChange={setHighlightedIndex}
          onKeyDown={handleKeyDown}
          onSelect={(opt) => commitPriority(opt.value)}
          options={TASK_PRIORITY_PICKER_OPTIONS.map((option) => ({
            value: option.priority,
            label: t(getTaskPriorityLabelKey(option.priority)),
            shortcut: option.shortcut,
            leading: (
              <StatusDot
                className={TASK_PRIORITY_STYLES[option.priority].dotClass}
                size="sm"
              />
            ),
            dataAttributes: { "data-priority-option": option.priority },
          }))}
          scrollable={false}
          selectedValue={currentPriority}
          tabIndex={0}
          testId="task-priority-picker"
          title={t("tasks.priorityPickerTitle")}
        />
      </PopoverPopup>
    </Popover>
  );
}
