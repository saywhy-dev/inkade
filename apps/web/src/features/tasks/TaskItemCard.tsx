import {
  type AdeThreadBinding,
  type OutlineNodeId,
  type Space,
  type WorkspaceTaskItem,
} from "@inkade/core";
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
import type { TaskSchedulePatch } from "./schedule-presets.ts";

export interface TaskItemCardProps {
  readonly item: WorkspaceTaskItem;
  readonly todayDate: string;
  readonly space?: Space | undefined;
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
  readonly draggable?: boolean | undefined;
  readonly isDragging?: boolean | undefined;
  readonly cardRef?: ((el: HTMLDivElement | null) => void) | undefined;
  readonly onSelectCard?: ((e: React.MouseEvent<HTMLDivElement>) => void) | undefined;
  readonly onToggleBatchSelect?: ((nodeId: OutlineNodeId, shiftKey: boolean) => void) | undefined;
  readonly onToggleComplete: (item: WorkspaceTaskItem, nextChecked: boolean) => void;
  readonly onToggleSubtask?: ((subtaskId: OutlineNodeId, nextChecked: boolean) => void) | undefined;
  readonly onUpdateSchedule: (item: WorkspaceTaskItem, patch: TaskSchedulePatch) => void | Promise<void>;
  readonly onDispatchAde?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onConvertToDoc?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onDeleteTask?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onJumpToContext?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onOpenDetail?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onClickTag?: ((tag: string) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onMarkBindingRead?: ((binding: AdeThreadBinding) => void) | undefined;
}

function buildTaskCardSchedulePatch(
  preset: "today" | "tonight" | "tomorrow" | "anytime",
  todayDate: string,
): TaskSchedulePatch {
  if (preset === "anytime") return { scheduledDate: null, scheduledSlot: null };
  if (preset === "tonight") return { scheduledDate: todayDate, scheduledSlot: "evening" };
  return {
    scheduledDate: preset === "tomorrow" ? computeDeferTargetDate(todayDate, "tomorrow") : todayDate,
    scheduledSlot: null,
  };
}

/** Metadata + subtasks block; rendered inline in list mode and below the row in compact mode. */
function TaskCardDetails({
  item,
  model,
  compact,
  readonly,
  showDetails,
  singleLine,
  space,
  activeTagFilter,
  subtasksExpanded,
  onToggleSubtasks,
  onToggleSubtask,
  onClickTag,
  onJumpToContext,
  onOpenBinding,
  onMarkBindingRead,
}: {
  readonly item: WorkspaceTaskItem;
  readonly model: ReturnType<typeof resolveTaskCardDerivations>;
  readonly compact: boolean;
  readonly readonly: boolean;
  readonly showDetails: boolean;
  readonly singleLine: boolean;
  readonly space: Space | undefined;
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
        compact={compact}
        isOverdue={model.isOverdue}
        isToday={model.isToday}
        isTomorrow={model.isTomorrow}
        item={item}
        mergedTags={model.mergedTags}
        onClickTag={onClickTag}
        onJumpToContext={onJumpToContext}
        onMarkBindingRead={onMarkBindingRead}
        onOpenBinding={onOpenBinding}
        onToggleSubtasks={onToggleSubtasks}
        showDetails={showDetails}
        singleLine={singleLine}
        space={space}
        subtasksCount={model.subtasks.length}
        subtasksDone={model.subtasksDone}
        subtasksExpanded={subtasksExpanded}
        timing={model.timing}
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

export function TaskItemCard(props: TaskItemCardProps): React.ReactElement {
  const { item, todayDate, space, readonly = false, compact = false } = props;
  const checkedForBatch = props.checkedForBatch ?? false;
  const selected = props.selected ?? false;
  const selectionActive = props.selectionActive ?? false;
  const recentlyCompleted = props.recentlyCompleted ?? false;
  const schedulePending = props.schedulePending ?? false;
  const showDetails = props.showDetails ?? true;
  const draggable = props.draggable ?? false;
  const isDragging = props.isDragging ?? false;
  const { t } = useInkadeTranslation();
  const [subtasksExpanded, setSubtasksExpanded] = useState(false);
  const model = resolveTaskCardDerivations({
    item,
    todayDate,
    untitledLabel: t("common.untitled"),
    space,
    readonly,
    selected,
    checkedForBatch,
    selectionActive,
    schedulePopoverOpen: props.schedulePopoverOpen,
    compact,
    hasToggleBatchSelect: Boolean(props.onToggleBatchSelect),
  });

  const contextMenuItems = buildTaskContextMenuEntries(
    {
      completed: model.isCompleted,
      isReadOnly: readonly,
      onToggleComplete: () => props.onToggleComplete(item, !model.isCompleted),
      onOpenDetails: () => props.onOpenDetail?.(item),
      onSchedulePreset: (preset) =>
        void props.onUpdateSchedule(item, buildTaskCardSchedulePatch(preset, todayDate)),
      onSetPriority: (priority) => void props.onUpdateSchedule(item, { priority }),
      onDispatchAde: props.onDispatchAde ? () => props.onDispatchAde?.(item) : undefined,
      onConvertToDoc: props.onConvertToDoc ? () => props.onConvertToDoc?.(item) : undefined,
      onDelete: props.onDeleteTask ? () => props.onDeleteTask?.(item) : undefined,
    },
    t,
  );

  const isSingleLineList = !compact && !showDetails;
  const details = (
    <TaskCardDetails
      activeTagFilter={props.activeTagFilter}
      compact={compact}
      item={item}
      model={model}
      onClickTag={props.onClickTag}
      onJumpToContext={props.onJumpToContext}
      onMarkBindingRead={props.onMarkBindingRead}
      onOpenBinding={props.onOpenBinding}
      onToggleSubtask={props.onToggleSubtask}
      onToggleSubtasks={() => setSubtasksExpanded((prev) => !prev)}
      readonly={readonly}
      showDetails={showDetails}
      singleLine={isSingleLineList}
      space={space}
      subtasksExpanded={subtasksExpanded}
    />
  );

  return (
    <EntityContextMenu items={contextMenuItems}>
      <div
        className={resolveTaskCardShellClass({
          compact,
          showDetails,
          recentlyCompleted,
          checkedForBatch,
          selected,
          draggable,
          readonly,
          isDragging,
        })}
        data-batch-selected={checkedForBatch ? "true" : undefined}
        data-selected={selected ? "true" : undefined}
        data-slot="task-item-card"
        onClick={props.onSelectCard}
        onDoubleClick={props.onOpenDetail ? () => props.onOpenDetail?.(item) : undefined}
        ref={props.cardRef}
        tabIndex={props.onSelectCard ? -1 : undefined}
      >
        {!readonly && props.priorityPickerOpen && props.onPriorityPickerOpenChange ? (
          <TaskPriorityPickerPopover
            currentPriority={item.node.priority ?? "none"}
            onOpenChange={props.onPriorityPickerOpenChange}
            onRestoreFocus={props.onRestoreCardFocus}
            onSelectPriority={(priority) => void props.onUpdateSchedule(item, { priority })}
            open={props.priorityPickerOpen}
          />
        ) : null}
        <TaskCardBody
          checkedForBatch={checkedForBatch}
          compact={compact}
          details={details}
          item={item}
          model={model}
          onOpenDetail={props.onOpenDetail}
          onSchedulePopoverOpenChange={props.onSchedulePopoverOpenChange}
          onToggleBatchSelect={props.onToggleBatchSelect}
          onToggleComplete={props.onToggleComplete}
          onUpdateSchedule={props.onUpdateSchedule}
          readonly={readonly}
          schedulePending={schedulePending}
          schedulePopoverOpen={props.schedulePopoverOpen}
          selectionActive={selectionActive}
          showDetails={showDetails}
          todayDate={todayDate}
        />
        {compact ? details : null}
      </div>
    </EntityContextMenu>
  );
}
