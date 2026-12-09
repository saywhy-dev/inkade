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
import { CalendarIcon, CheckIcon, FlagIcon, InboxIcon, SunIcon } from "@inkade/ui/icons";
import type React from "react";
import { getTaskPriorityLabelKey, TASK_PRIORITY_STYLES } from "../shared/task-presenters.ts";
import {
  buildQuickSchedulePresets,
  type SchedulePresetDescriptor,
} from "./schedule-presets.ts";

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

const BULK_PRESET_ICONS: Readonly<
  Record<"today" | "tomorrow" | "anytime", React.ReactElement>
> = {
  today: <SunIcon className="size-3.5 text-amber-500" />,
  tomorrow: <CalendarIcon className="size-3.5 text-sky-500" />,
  anytime: <InboxIcon className="size-3.5" />,
};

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
  const quickPresets = buildQuickSchedulePresets(todayStr, null).filter(
    (p): p is typeof p & { readonly id: "today" | "tomorrow" | "anytime" } => p.id !== "next_week",
  );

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
          onClick={() => onBatchUpdate({ nodeIds: [...selectedIds], checked: !selectedAllCompleted })}
          size="xs"
          variant="secondary"
        >
          <CheckIcon className="size-3.5" />
          <span>{selectedAllCompleted ? t("tasks.batchReopen") : t("tasks.batchComplete")}</span>
        </Button>

        {quickPresets.map((preset) => (
          <Button
            disabled={isPending}
            key={preset.id}
            onClick={() =>
              onBatchUpdate({
                nodeIds: [...selectedIds],
                ...buildBulkSchedulePresetPatch(preset),
              })
            }
            size="xs"
            variant="outline"
          >
            {BULK_PRESET_ICONS[preset.id]}
            <span>{t(preset.batchLabelKey)}</span>
          </Button>
        ))}

        <Menu>
          <MenuTrigger render={<Button disabled={isPending} size="xs" variant="outline" />}>
            <FlagIcon className="size-3.5" />
            <span>{t("tasks.batchPriority")}</span>
          </MenuTrigger>
          <MenuPopup align="end">
            {TASK_PRIORITIES.map((priority) => (
              <MenuItem
                key={priority}
                onClick={() => onBatchUpdate({ nodeIds: [...selectedIds], priority })}
              >
                <span className={cn("size-2 shrink-0 rounded-full", TASK_PRIORITY_STYLES[priority].dotClass)} />
                <span>{t(getTaskPriorityLabelKey(priority, false))}</span>
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      </div>
    </FloatingBulkActionBar>
  );
}
