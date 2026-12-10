import {
  type BatchUpdateTasksInput,
  type OutlineNodeId,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, FloatingBulkActionBar } from "@inkade/ui";
import { CheckIcon } from "@inkade/ui/icons";
import type React from "react";
import { TasksBulkMoreMenu } from "./components/TasksBulkMoreMenu.tsx";
import { TasksBulkScheduleMenu } from "./components/TasksBulkScheduleMenu.tsx";
import type { SchedulePresetDescriptor } from "./schedule-presets.ts";

export interface TasksBulkActionBarProps {
  readonly isPending: boolean;
  readonly onBatchUpdate: (input: BatchUpdateTasksInput) => void;
  readonly onClearSelection: () => void;
  readonly onSelectAllVisible: () => void;
  readonly selectedAllCompleted: boolean;
  readonly selectedCount: number;
  readonly selectedIds: readonly OutlineNodeId[];
  readonly todayStr: string;
  readonly visibleOrderedTasks: readonly WorkspaceTaskItem[];
}

/**
 * Bulk schedule preset patch. "Anytime" must clear the start minute too: leaving a stale
 * `scheduledStartMin` behind shows a time without a date and can resurface as an unintended block.
 */
export function buildBulkSchedulePresetPatch(
  preset: Pick<SchedulePresetDescriptor, "id" | "targetDate">,
): Pick<BatchUpdateTasksInput, "scheduledDate" | "scheduledSlot" | "scheduledStartMin"> {
  if (preset.id !== "anytime") return { scheduledDate: preset.targetDate };
  return { scheduledDate: preset.targetDate, scheduledSlot: null, scheduledStartMin: null };
}

/**
 * Linear-grade bulk bar: exactly three affordances — `Complete / Reopen`, `Schedule`, and a
 * `More` menu that absorbs every remaining batch action (priority, select-all, clear).
 */
export function TasksBulkActionBar({
  isPending,
  onBatchUpdate,
  onClearSelection,
  onSelectAllVisible,
  selectedAllCompleted,
  selectedCount,
  selectedIds,
  todayStr,
  visibleOrderedTasks,
}: TasksBulkActionBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <FloatingBulkActionBar
      clearLabel={t("tasks.clearSelection")}
      onClear={onClearSelection}
      selectedLabel={t("tasks.selectedCount", { count: selectedCount })}
      testId="tasks-bulk-bar"
    >
      <div className="flex flex-wrap items-center gap-1 md:flex-nowrap">
        <Button
          disabled={isPending}
          onClick={() => onBatchUpdate({ nodeIds: [...selectedIds], checked: !selectedAllCompleted })}
          size="xs"
          variant="secondary"
        >
          <CheckIcon className="size-3.5" />
          <span>{selectedAllCompleted ? t("tasks.batchReopen") : t("tasks.batchComplete")}</span>
        </Button>

        <TasksBulkScheduleMenu
          isPending={isPending}
          onSchedulePreset={(preset) =>
            onBatchUpdate({ nodeIds: [...selectedIds], ...buildBulkSchedulePresetPatch(preset) })
          }
          onScheduleTonight={() =>
            onBatchUpdate({
              nodeIds: [...selectedIds],
              scheduledDate: todayStr,
              scheduledSlot: "evening",
            })
          }
          todayStr={todayStr}
        />

        <TasksBulkMoreMenu
          canSelectAll={visibleOrderedTasks.length > selectedCount}
          isPending={isPending}
          onSelectAllVisible={onSelectAllVisible}
          onSetPriority={(priority) => onBatchUpdate({ nodeIds: [...selectedIds], priority })}
        />
      </div>
    </FloatingBulkActionBar>
  );
}
