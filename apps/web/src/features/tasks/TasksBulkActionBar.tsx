import {
  WORKFLOW_SCOPE_TYPES,
  type BatchUpdateTasksInput,
  type ProjectId,
  type ProjectRecord,
  type SpaceId,
  type TaskId,
  type TaskRecord,
  type WorkflowStateRecord,
  TASK_SCHEDULE_SLOTS,
} from "@inkade/core";
import { buildClearTaskSchedulePatch } from "@inkade/core/pure";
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
  readonly onKeepVisibleOnly?: ((visibleIds: readonly TaskId[]) => void) | undefined;
  readonly onSelectAllVisible: () => void;
  readonly selectedAllCompleted: boolean;
  readonly selectedCount: number;
  readonly selectedIds: readonly TaskId[];
  readonly todayStr: string;
  readonly visibleOrderedTasks: readonly TaskRecord[];
  readonly workflowStates?: readonly WorkflowStateRecord[] | undefined;
  readonly projects?: readonly ProjectRecord[] | undefined;
}

export function buildBulkSchedulePresetPatch(
  preset: Pick<SchedulePresetDescriptor, "id" | "targetDate">,
): Pick<BatchUpdateTasksInput, "scheduledDate" | "scheduledSlot" | "scheduledStartMin" | "durationMin"> {
  if (preset.id !== "anytime") return { scheduledDate: preset.targetDate };
  const clear = buildClearTaskSchedulePatch();
  return {
    scheduledDate: clear.scheduledDate,
    scheduledSlot: clear.scheduledSlot,
    scheduledStartMin: clear.scheduledStartMin,
    durationMin: clear.durationMin,
  };
}

export function filterBulkMetaBySelection(
  selectedTasks: readonly TaskRecord[],
  workflowStates: readonly WorkflowStateRecord[] = [],
  projects: readonly ProjectRecord[] = [],
): {
  readonly workflowStates: readonly WorkflowStateRecord[];
  readonly projects: readonly ProjectRecord[];
} {
  if (selectedTasks.length === 0) return { workflowStates, projects };
  const spaceIds = new Set(selectedTasks.map((task) => task.spaceId));
  const projectIds = new Set(
    selectedTasks.map((task) => task.projectId).filter((id): id is ProjectId => Boolean(id)),
  );
  const singleSpaceId = spaceIds.size === 1 ? [...spaceIds][0] : null;
  const singleProjectId = projectIds.size === 1 ? [...projectIds][0] : null;
  return {
    workflowStates: workflowStates.filter((wf) => {
      if (wf.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Workspace) return true;
      if (wf.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space) {
        return singleSpaceId !== null && wf.scopeId === (singleSpaceId as SpaceId | ProjectId);
      }
      if (wf.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Project) {
        return singleProjectId !== null && wf.scopeId === singleProjectId;
      }
      return false;
    }),
    projects:
      singleSpaceId !== null
        ? projects.filter((p) => p.archivedAt === null && p.spaceId === singleSpaceId)
        : [],
  };
}

export function canSelectAllVisibleTasks(
  visibleOrderedTasks: readonly Pick<TaskRecord, "id">[],
  selectedIds: readonly TaskId[],
): boolean {
  if (visibleOrderedTasks.length === 0) return false;
  const selectedIdSet = new Set(selectedIds);
  return visibleOrderedTasks.some((item) => !selectedIdSet.has(item.id));
}

export function TasksBulkActionBar({
  isPending,
  onBatchUpdate,
  onClearSelection,
  onKeepVisibleOnly,
  onSelectAllVisible,
  selectedAllCompleted,
  selectedCount,
  selectedIds,
  todayStr,
  visibleOrderedTasks,
  workflowStates,
  projects,
}: TasksBulkActionBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const selectedIdSet = new Set(selectedIds);
  const selectedTasks = visibleOrderedTasks.filter((item) => selectedIdSet.has(item.id));
  const hiddenSelectedCount = Math.max(0, selectedIds.length - selectedTasks.length);
  const canSelectAll = canSelectAllVisibleTasks(visibleOrderedTasks, selectedIds);
  const filteredMeta = filterBulkMetaBySelection(selectedTasks, workflowStates, projects);

  return (
    <FloatingBulkActionBar
      clearLabel={t("tasks.clearSelection")}
      onClear={onClearSelection}
      selectedLabel={t("tasks.selectedCount", { count: selectedCount })}
      testId="tasks-bulk-bar"
    >
      <div className="flex flex-wrap items-center gap-1 md:flex-nowrap">
        {hiddenSelectedCount > 0 ? (
          <div className="flex items-center gap-1 rounded-md border border-warning-border bg-warning-subtle px-2 py-0.5 text-[11px] text-warning-text" data-testid="tasks-bulk-hidden-notice">
            <span>{t("entities.bulkSelectionHiddenNotice", { count: hiddenSelectedCount })}</span>
            {onKeepVisibleOnly ? (
              <Button
                onClick={() => onKeepVisibleOnly(selectedTasks.map((task) => task.id))}
                size="xs"
                type="button"
                variant="ghost"
              >
                {t("entities.bulkKeepVisibleOnly")}
              </Button>
            ) : null}
          </div>
        ) : null}
        <Button
          disabled={isPending}
          onClick={() => onBatchUpdate({ taskIds: [...selectedIds], completed: !selectedAllCompleted })}
          size="xs"
          variant="secondary"
        >
          <CheckIcon className="size-3.5" />
          <span>{selectedAllCompleted ? t("tasks.batchReopen") : t("tasks.batchComplete")}</span>
        </Button>

        <TasksBulkScheduleMenu
          isPending={isPending}
          onSchedulePreset={(preset) =>
            onBatchUpdate({ taskIds: [...selectedIds], ...buildBulkSchedulePresetPatch(preset) })
          }
          onScheduleTonight={() =>
            onBatchUpdate({
              taskIds: [...selectedIds],
              scheduledDate: todayStr,
              scheduledSlot: TASK_SCHEDULE_SLOTS.byKey.Evening,
            })
          }
          todayStr={todayStr}
        />

        <TasksBulkMoreMenu
          canSelectAll={canSelectAll}
          isPending={isPending}
          onSelectAllVisible={onSelectAllVisible}
          onSetPriority={(priority) => onBatchUpdate({ taskIds: [...selectedIds], priority })}
          onSetProjectId={(projectId) => onBatchUpdate({ taskIds: [...selectedIds], projectId })}
          onSetStatusId={(statusId) => onBatchUpdate({ taskIds: [...selectedIds], statusId })}
          projects={filteredMeta.projects}
          workflowStates={filteredMeta.workflowStates}
        />
      </div>
    </FloatingBulkActionBar>
  );
}
