import {
  type BatchUpdateTasksInput,
  type OutlineNodeId,
  TASK_PRIORITIES,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  FloatingBulkActionBar,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
} from "@inkade/ui";
import { getTaskPriorityLabelKey, TASK_PRIORITY_STYLES } from "../kanban/task-styles.ts";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { CheckIcon } from "@solar-icons/react/linear/check";
import { FlagIcon } from "@solar-icons/react/linear/flag";
import { InboxIcon } from "@solar-icons/react/linear/inbox";
import { SunIcon } from "@solar-icons/react/linear/sun";
import type React from "react";

export interface TasksBulkActionBarProps {
  readonly isPending: boolean;
  readonly onBatchUpdate: (input: BatchUpdateTasksInput) => void;
  readonly onClearSelection: () => void;
  readonly onSelectAllVisible: () => void;
  readonly selectedAllCompleted: boolean;
  readonly selectedCount: number;
  readonly selectedIds: readonly OutlineNodeId[];
  readonly todayStr: string;
  readonly tomorrowStr: string;
  readonly visibleOrderedTasks: readonly WorkspaceTaskItem[];
}

export function TasksBulkActionBar({
  isPending,
  onBatchUpdate,
  onClearSelection,
  onSelectAllVisible,
  selectedAllCompleted,
  selectedCount,
  selectedIds,
  todayStr,
  tomorrowStr,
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
        {visibleOrderedTasks.length > selectedCount && (
          <Button onClick={onSelectAllVisible} size="xs" variant="ghost">
            {t("tasks.selectAllVisible")}
          </Button>
        )}

        <Button
          disabled={isPending}
          onClick={() =>
            onBatchUpdate({
              nodeIds: [...selectedIds],
              checked: !selectedAllCompleted,
            })
          }
          size="xs"
          variant="secondary"
        >
          <CheckIcon className="size-3.5" />
          <span>
            {selectedAllCompleted ? t("tasks.batchReopen") : t("tasks.batchComplete")}
          </span>
        </Button>

        <Button
          disabled={isPending}
          onClick={() =>
            onBatchUpdate({
              nodeIds: [...selectedIds],
              scheduledDate: todayStr,
            })
          }
          size="xs"
          variant="outline"
        >
          <SunIcon className="size-3.5 text-amber-500" />
          <span>{t("tasks.batchMoveToday")}</span>
        </Button>

        <Button
          disabled={isPending}
          onClick={() =>
            onBatchUpdate({
              nodeIds: [...selectedIds],
              scheduledDate: tomorrowStr,
            })
          }
          size="xs"
          variant="outline"
        >
          <CalendarIcon className="size-3.5 text-sky-500" />
          <span>{t("tasks.batchMoveTomorrow")}</span>
        </Button>

        <Button
          disabled={isPending}
          onClick={() =>
            onBatchUpdate({
              nodeIds: [...selectedIds],
              scheduledDate: null,
              scheduledSlot: null,
            })
          }
          size="xs"
          variant="outline"
        >
          <InboxIcon className="size-3.5" />
          <span>{t("tasks.batchMoveAnytime")}</span>
        </Button>

        <Menu>
          <MenuTrigger
            render={
              <Button disabled={isPending} size="xs" variant="outline" />
            }
          >
            <FlagIcon className="size-3.5" />
            <span>{t("tasks.batchPriority")}</span>
          </MenuTrigger>
          <MenuPopup align="end">
            {TASK_PRIORITIES.map((priority) => (
              <MenuItem
                key={priority}
                onClick={() =>
                  onBatchUpdate({
                    nodeIds: [...selectedIds],
                    priority,
                  })
                }
              >
                <span
                  className={cn(
                    "size-2 shrink-0 rounded-full",
                    TASK_PRIORITY_STYLES[priority].dotClass,
                  )}
                />
                <span>{t(getTaskPriorityLabelKey(priority, false))}</span>
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      </div>
    </FloatingBulkActionBar>
  );
}
