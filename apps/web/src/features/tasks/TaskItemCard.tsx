import {
  type AdeThreadBinding,
  type ProjectRecord,
  type Space,
  type TaskId,
  type TaskRecord,
  type TasksQuickAddPreset,
  type WorkflowStateRecord,
  type WorkspaceMember,
} from "@inkade/core";
import { buildClearTaskSchedulePatch, TASKS_QUICK_ADD_PRESETS } from "@inkade/core/pure";
import { cn } from "@inkade/ui";
import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { useState } from "react";
import { computeDeferTargetDate } from "../shell/daily-studio.ts";
import { buildTaskContextMenuEntries } from "../shell/EntityContextMenus.tsx";
import { EntityContextMenu } from "../shell/EntityContextMenu.tsx";
import {
  resolveTaskCardDerivations,
  resolveTaskCardShellClass,
} from "./task-card-derivations.ts";
import { TaskCardBody } from "./components/TaskCardBody.tsx";
import { TaskMetaBadges } from "./components/TaskMetaBadges.tsx";
import { TaskPriorityPickerPopover } from "./components/TaskPriorityPickerPopover.tsx";
import { TaskSubtasksList } from "./components/TaskSubtasksList.tsx";
import type { TaskSyncIssue } from "./hooks/useTaskSyncIssues.ts";
import type { TaskSchedulePatch } from "./schedule-presets.ts";
import { TASK_SCHEDULE_SLOTS } from "@inkade/core";

export interface TaskItemCardProps {
  readonly task: TaskRecord;
  readonly todayDate: string;
  readonly space?: Space | undefined;
  readonly project?: ProjectRecord | undefined;
  readonly workflowState?: WorkflowStateRecord | undefined;
  readonly assignee?: WorkspaceMember | undefined;
  readonly subtasks?: readonly TaskRecord[] | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly syncIssue?: TaskSyncIssue | undefined;
  readonly readonly?: boolean | undefined;
  readonly selected?: boolean | undefined;
  readonly checkedForBatch?: boolean | undefined;
  readonly selectionActive?: boolean | undefined;
  readonly recentlyCompleted?: boolean | undefined;
  readonly activeTagFilter?: string | undefined;
  readonly schedulePopoverOpen?: boolean | undefined;
  readonly onSchedulePopoverOpenChange?: ((open: boolean) => void) | undefined;
  readonly priorityPickerOpen?: boolean | undefined;
  readonly onPriorityPickerOpenChange?: ((open: boolean) => void) | undefined;
  readonly onRestoreCardFocus?: (() => void) | undefined;
  readonly schedulePending?: boolean | undefined;
  readonly compact?: boolean | undefined;
  readonly showDetails?: boolean | undefined;
  readonly hideRepeatedDate?: boolean | undefined;
  readonly hideRepeatedStatus?: boolean | undefined;
  readonly hideRepeatedProject?: boolean | undefined;
  readonly hideRepeatedPriority?: boolean | undefined;
  readonly showTaskKey?: boolean | undefined;
  readonly draggable?: boolean | undefined;
  readonly isDragging?: boolean | undefined;
  readonly cardRef?: ((el: HTMLDivElement | null) => void) | undefined;
  readonly onSelectCard?: ((e: React.MouseEvent<HTMLDivElement>) => void) | undefined;
  readonly onToggleBatchSelect?: ((taskId: TaskId, shiftKey: boolean) => void) | undefined;
  readonly onToggleComplete: (task: TaskRecord, nextCompleted: boolean) => void;
  readonly onToggleSubtask?: ((subtaskId: TaskId, nextCompleted: boolean) => void) | undefined;
  readonly onUpdateSchedule: (task: TaskRecord, patch: TaskSchedulePatch) => void | Promise<void>;
  readonly onDispatchAde?: ((task: TaskRecord) => void) | undefined;
  readonly onConvertToDoc?: ((task: TaskRecord) => void) | undefined;
  readonly onDeleteTask?: ((task: TaskRecord) => void) | undefined;
  readonly onJumpToContext?: ((task: TaskRecord) => void) | undefined;
  readonly onOpenDetail?: ((task: TaskRecord) => void) | undefined;
  readonly onClickTag?: ((tag: string) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onMarkBindingRead?: ((binding: AdeThreadBinding) => void) | undefined;
}

function buildTaskCardSchedulePatch(
  preset: TasksQuickAddPreset,
  todayDate: string,
): TaskSchedulePatch {
  if (preset === TASKS_QUICK_ADD_PRESETS.byKey.Anytime) return buildClearTaskSchedulePatch();
  if (preset === TASKS_QUICK_ADD_PRESETS.byKey.Tonight) return { scheduledDate: todayDate, scheduledSlot: TASK_SCHEDULE_SLOTS.byKey.Evening };
  return {
    scheduledDate: preset === TASKS_QUICK_ADD_PRESETS.byKey.Tomorrow ? computeDeferTargetDate(todayDate, "tomorrow") : todayDate,
    scheduledSlot: null,
  };
}

function TaskCardDetails({
  task,
  model,
  compact,
  readonly,
  showDetails,
  hideRepeatedDate,
  hideRepeatedStatus,
  hideRepeatedProject,
  hideRepeatedPriority,
  singleLine,
  space,
  project,
  workflowState,
  assignee,
  syncIssue,
  activeTagFilter,
  subtasksExpanded,
  onToggleSubtasks,
  onToggleSubtask,
  onClickTag,
  onJumpToContext,
  onOpenBinding,
  onMarkBindingRead,
}: {
  readonly task: TaskRecord;
  readonly model: ReturnType<typeof resolveTaskCardDerivations>;
  readonly compact: boolean;
  readonly readonly: boolean;
  readonly showDetails: boolean;
  readonly hideRepeatedDate?: boolean | undefined;
  readonly hideRepeatedStatus?: boolean | undefined;
  readonly hideRepeatedProject?: boolean | undefined;
  readonly hideRepeatedPriority?: boolean | undefined;
  readonly singleLine: boolean;
  readonly space: Space | undefined;
  readonly project: ProjectRecord | undefined;
  readonly workflowState: WorkflowStateRecord | undefined;
  readonly assignee: WorkspaceMember | undefined;
  readonly syncIssue?: TaskSyncIssue | undefined;
  readonly activeTagFilter: string | undefined;
  readonly subtasksExpanded: boolean;
  readonly onToggleSubtasks: () => void;
  readonly onToggleSubtask: TaskItemCardProps["onToggleSubtask"];
  readonly onClickTag: TaskItemCardProps["onClickTag"];
  readonly onJumpToContext: TaskItemCardProps["onJumpToContext"];
  readonly onOpenBinding: TaskItemCardProps["onOpenBinding"];
  readonly onMarkBindingRead: TaskItemCardProps["onMarkBindingRead"];
}): React.ReactElement {
  return (
    <>
      <TaskMetaBadges
        activeTagFilter={activeTagFilter}
        assignee={assignee}
        bindings={model.bindings}
        compact={compact}
        hideRepeatedDate={hideRepeatedDate}
        hideRepeatedStatus={hideRepeatedStatus}
        hideRepeatedProject={hideRepeatedProject}
        hideRepeatedPriority={hideRepeatedPriority}
        isOverdue={model.isOverdue}
        isToday={model.isToday}
        isTomorrow={model.isTomorrow}
        mergedTags={model.mergedTags}
        onClickTag={onClickTag}
        onJumpToContext={onJumpToContext}
        onMarkBindingRead={onMarkBindingRead}
        onOpenBinding={onOpenBinding}
        onToggleSubtasks={onToggleSubtasks}
        project={project}
        showDetails={showDetails}
        singleLine={singleLine}
        space={space}
        subtasksCount={model.subtasks.length}
        subtasksDone={model.subtasksDone}
        subtasksExpanded={subtasksExpanded}
        syncIssue={syncIssue}
        task={task}
        timing={model.timing}
        workflowState={workflowState}
      />
      {subtasksExpanded ? (
        <TaskSubtasksList
          onToggleSubtask={onToggleSubtask}
          readonly={readonly}
          subtasks={model.subtasks}
        />
      ) : null}
    </>
  );
}

function syncIssueKindAttr(syncIssue: TaskSyncIssue | undefined): string | undefined {
  return syncIssue ? syncIssue.kind : undefined;
}

export function TaskItemCard(props: TaskItemCardProps): React.ReactElement {
  const { task, todayDate, space, project, workflowState, assignee, subtasks, bindings, readonly = false, compact = false } = props;
  const checkedForBatch = props.checkedForBatch ?? false;
  const selected = props.selected ?? false;
  const selectionActive = props.selectionActive ?? false;
  const showDetails = props.showDetails ?? true;
  const { t } = useInkadeTranslation();
  const [subtasksExpanded, setSubtasksExpanded] = useState(false);
  const model = resolveTaskCardDerivations({
    task, todayDate, untitledLabel: t("common.untitled"), space, project, workflowState, subtasks, bindings,
    readonly, selected, checkedForBatch, selectionActive, schedulePopoverOpen: props.schedulePopoverOpen,
    compact, hasToggleBatchSelect: Boolean(props.onToggleBatchSelect),
  });
  const contextMenuItems = buildTaskContextMenuEntries(
    {
      completed: model.isCompleted, isReadOnly: readonly,
      onToggleComplete: () => props.onToggleComplete(task, !model.isCompleted),
      onOpenDetails: () => props.onOpenDetail?.(task),
      onSchedulePreset: (preset) => void props.onUpdateSchedule(task, buildTaskCardSchedulePatch(preset, todayDate)),
      onSetPriority: (priority) => void props.onUpdateSchedule(task, { priority }),
      onDispatchAde: props.onDispatchAde ? () => props.onDispatchAde?.(task) : undefined,
      onConvertToDoc: props.onConvertToDoc ? () => props.onConvertToDoc?.(task) : undefined,
      onDelete: props.onDeleteTask ? () => props.onDeleteTask?.(task) : undefined,
    },
    t,
  );
  const details = (
    <TaskCardDetails
      activeTagFilter={props.activeTagFilter} assignee={assignee} compact={compact} model={model}
      onClickTag={props.onClickTag} onJumpToContext={props.onJumpToContext} onMarkBindingRead={props.onMarkBindingRead}
      onOpenBinding={props.onOpenBinding} onToggleSubtask={props.onToggleSubtask}
      onToggleSubtasks={() => setSubtasksExpanded((prev) => !prev)} project={project} readonly={readonly}
      hideRepeatedDate={props.hideRepeatedDate} hideRepeatedStatus={props.hideRepeatedStatus}
      hideRepeatedProject={props.hideRepeatedProject} hideRepeatedPriority={props.hideRepeatedPriority}
      showDetails={showDetails} singleLine={!compact && !showDetails} space={space} subtasksExpanded={subtasksExpanded}
      syncIssue={props.syncIssue}
      task={task} workflowState={workflowState}
    />
  );

  const cardNode = (
    <EntityContextMenu items={contextMenuItems}>
      <div
        className={resolveTaskCardShellClass({ compact, showDetails, recentlyCompleted: props.recentlyCompleted ?? false, checkedForBatch, selected, draggable: props.draggable ?? false, readonly, isDragging: props.isDragging ?? false })}
        data-batch-selected={checkedForBatch ? "true" : undefined} data-selected={selected ? "true" : undefined}
        data-slot="task-item-card" data-task-id={task.id} data-task-sync-issue={syncIssueKindAttr(props.syncIssue)} onClick={props.onSelectCard}
        onDoubleClick={props.onOpenDetail ? () => props.onOpenDetail?.(task) : undefined}
        ref={props.cardRef} tabIndex={props.onSelectCard ? -1 : undefined}
      >
        {!readonly && props.priorityPickerOpen && props.onPriorityPickerOpenChange ? (
          <TaskPriorityPickerPopover currentPriority={task.priority} onOpenChange={props.onPriorityPickerOpenChange} onRestoreFocus={props.onRestoreCardFocus} onSelectPriority={(priority) => void props.onUpdateSchedule(task, { priority })} open={props.priorityPickerOpen} />
        ) : null}
        <TaskCardBody
          checkedForBatch={checkedForBatch} compact={compact} details={details} model={model}
          onOpenDetail={props.onOpenDetail} onSchedulePopoverOpenChange={props.onSchedulePopoverOpenChange}
          onToggleBatchSelect={props.onToggleBatchSelect} onToggleComplete={props.onToggleComplete}
          onUpdateSchedule={props.onUpdateSchedule} readonly={readonly} schedulePending={props.schedulePending ?? false}
          schedulePopoverOpen={props.schedulePopoverOpen} selectionActive={selectionActive}
          showDetails={showDetails}
          showTaskKey={props.showTaskKey}
          task={task}
          todayDate={todayDate}
        />
        {compact ? details : null}
      </div>
    </EntityContextMenu>
  );

  if (compact) return cardNode;

  return (
    <div className={cn("border-b border-border/45", showDetails ? "py-1" : "py-0.5")}>
      {cardNode}
    </div>
  );
}
