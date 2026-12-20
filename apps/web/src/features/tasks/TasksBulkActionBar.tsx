import {
  isTaskCompleted,
  WORKFLOW_SCOPE_TYPES,
  type BatchUpdateTasksInput,
  type ProjectId,
  type ProjectRecord,
  type SpaceId,
  type TaskId,
  type TaskRecord,
  type WorkflowStateRecord,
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
  return { scheduledDate: preset.targetDate, scheduledSlot: null, scheduledStartMin: null, durationMin: null };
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
  workflowStates,
  projects,
}: TasksBulkActionBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const visibleNotCompleted = visibleOrderedTasks.filter((item) => !isTaskCompleted(item)).length;
  const selectedIdSet = new Set(selectedIds);
  const selectedTasks = visibleOrderedTasks.filter((item) => selectedIdSet.has(item.id));
  const filteredMeta = filterBulkMetaBySelection(selectedTasks, workflowStates, projects);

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
              scheduledSlot: "evening",
            })
          }
          todayStr={todayStr}
        />

        <TasksBulkMoreMenu
          canSelectAll={visibleOrderedTasks.length > selectedCount && visibleNotCompleted >= 0}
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
