import {
  analyzeTaskTiming,
  classifyTaskDateTone,
  extractInlineTags,
  type AdeThreadBinding,
  type OutlineNodeId,
  type Space,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { InkadeInlineMarkdown } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { Checkbox, cn } from "@inkade/ui";
import { CheckIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { resolveTaskDisplayTitle } from "../shared/task-presenters.ts";
import { computeDeferTargetDate } from "../shell/daily-studio.ts";
import { buildTaskContextMenuEntries } from "../shell/EntityContextMenus.tsx";
import { EntityContextMenu } from "../shell/EntityContextMenu.tsx";
import { TaskItemRowActions } from "./components/TaskItemRowActions.tsx";
import { TaskMetaBadges } from "./components/TaskMetaBadges.tsx";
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
  readonly onJumpToContext?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onOpenDetail?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onClickTag?: ((tag: string) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onMarkBindingRead?: ((binding: AdeThreadBinding) => void) | undefined;
}

function resolveTaskCardSurfaceClass({
  compact,
  recentlyCompleted,
  checkedForBatch,
  selected,
}: {
  readonly compact: boolean;
  readonly recentlyCompleted: boolean;
  readonly checkedForBatch: boolean;
  readonly selected: boolean;
}): string {
  const stateKey = recentlyCompleted ? "recent" : checkedForBatch ? "batch" : selected ? "selected" : "default";
  const surfaceByMode: Readonly<Record<"compact" | "list", Readonly<Record<typeof stateKey, string>>>> = {
    compact: {
      recent: "border-border/60 bg-background opacity-55",
      batch: "border-primary/65 bg-primary/[0.04]",
      selected: "border-primary/60 bg-surface-active",
      default: "border-border/65 bg-background hover:border-foreground/20",
    },
    list: {
      recent: "bg-transparent opacity-55",
      batch: "bg-primary/[0.05] ring-1 ring-inset ring-primary/35",
      selected: "bg-surface-active",
      default: "bg-transparent hover:bg-accent",
    },
  };
  return surfaceByMode[compact ? "compact" : "list"][stateKey];
}

function TaskLeadingBatchToggle({
  cleanTitle,
  checkedForBatch,
  nodeId,
  onToggleBatchSelect,
}: {
  readonly cleanTitle: string;
  readonly checkedForBatch: boolean;
  readonly nodeId: OutlineNodeId;
  readonly onToggleBatchSelect: (nodeId: OutlineNodeId, shiftKey: boolean) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="mt-0.5 flex shrink-0 items-center" onClick={(e) => e.stopPropagation()}>
      <button
        aria-label={t("tasks.selectTaskAria", { title: cleanTitle })}
        aria-pressed={checkedForBatch}
        className="inline-flex size-5 -m-0.5 cursor-pointer items-center justify-center rounded-[5px] focus-visible:outline-2 focus-visible:outline-ring"
        data-slot="task-batch-select"
        data-testid="task-batch-select"
        onClick={(e) => onToggleBatchSelect(nodeId, e.shiftKey)}
        type="button"
      >
        <span
          aria-hidden="true"
          className={cn(
            "inline-flex size-3.5 items-center justify-center rounded-[4px] border transition-[border-color,background-color] duration-[var(--duration-micro)]",
            checkedForBatch ? "border-primary bg-primary text-primary-foreground" : "border-dashed border-muted-foreground/60 bg-background/80 hover:border-foreground/60",
          )}
        >
          {checkedForBatch && <CheckIcon className="size-2.5 stroke-[3]" />}
        </span>
      </button>
    </div>
  );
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

export function TaskItemCard(props: TaskItemCardProps): React.ReactElement {
  const {
    item, todayDate, space, readonly = false, selected = false, checkedForBatch = false,
    selectionActive = false, recentlyCompleted = false, activeTagFilter, schedulePopoverOpen,
    onSchedulePopoverOpenChange, schedulePending = false, compact = false, showDetails = true,
    draggable = false, isDragging = false, cardRef, onSelectCard, onToggleBatchSelect,
    onToggleComplete, onToggleSubtask, onUpdateSchedule, onDispatchAde, onJumpToContext,
    onOpenDetail, onClickTag, onOpenBinding, onMarkBindingRead,
  } = props;
  const { t } = useInkadeTranslation();
  const [subtasksExpanded, setSubtasksExpanded] = useState(false);

  const effectiveScheduledDate = item.node.scheduledDate ?? null;
  const isCompleted = item.node.checked === true;
  const timing = analyzeTaskTiming(
    { checked: item.node.checked, scheduledDate: effectiveScheduledDate, dueDate: item.node.dueDate ?? null },
    todayDate,
  );
  const dateTone = classifyTaskDateTone(effectiveScheduledDate, todayDate, isCompleted);
  const isOverdue = !item.node.rolledOverToDocId && dateTone === "overdue";
  const isToday = dateTone === "today";
  const isTomorrow = effectiveScheduledDate === computeDeferTargetDate(todayDate, "tomorrow");

  const inlineTags = extractInlineTags(item.node.contentMarkdown);
  const mergedTags = [...new Set([...inlineTags, ...item.document.tags])].slice(0, compact ? 2 : 3);
  const cleanTitle = resolveTaskDisplayTitle(item.node, t("common.untitled"), { extraTags: mergedTags });
  const cleanMarkdownTitle = resolveTaskDisplayTitle(item.node, "", { preferMarkdown: true, extraTags: mergedTags });
  const subtasks = item.subtasks ?? [];
  const subtasksDone = subtasks.filter((sub) => sub.checked).length;
  const showHoverActions = !compact && !(selected || checkedForBatch || schedulePopoverOpen);
  const showLeadingBatch = !readonly && Boolean(onToggleBatchSelect) && !compact && (checkedForBatch || selectionActive);

  const contextMenuItems = buildTaskContextMenuEntries(
    {
      completed: isCompleted,
      isReadOnly: readonly,
      onToggleComplete: () => onToggleComplete(item, !isCompleted),
      onOpenDetails: () => onOpenDetail?.(item),
      onSchedulePreset: (preset) => void onUpdateSchedule(item, buildTaskCardSchedulePatch(preset, todayDate)),
      onSetPriority: (priority) => void onUpdateSchedule(item, { priority }),
      onDispatchAde: onDispatchAde ? () => onDispatchAde(item) : undefined,
    },
    t,
  );
  const metadataRow = (
    <TaskMetaBadges
      activeTagFilter={activeTagFilter} compact={compact} isOverdue={isOverdue} isToday={isToday} isTomorrow={isTomorrow}
      item={item} mergedTags={mergedTags} onClickTag={onClickTag} onJumpToContext={onJumpToContext}
      onMarkBindingRead={onMarkBindingRead} onOpenBinding={onOpenBinding}
      onToggleSubtasks={() => setSubtasksExpanded((prev) => !prev)} showDetails={showDetails} space={space}
      subtasksCount={subtasks.length} subtasksDone={subtasksDone} subtasksExpanded={subtasksExpanded} timing={timing}
    />
  );
  const subtasksList = subtasksExpanded && subtasks.length > 0
    ? <TaskSubtasksList onToggleSubtask={onToggleSubtask} readonly={readonly} subtasks={subtasks} />
    : null;

  return (
    <EntityContextMenu items={contextMenuItems}>
      <div
        className={cn(
          "group relative flex flex-col gap-1.5 transition-[border-color,background-color,opacity] duration-[var(--duration-micro)] focus:outline-none",
          compact ? "overflow-hidden rounded-lg border p-2.5" : "overflow-visible min-h-[44px] justify-center rounded-md border-b border-border/45 px-2.5 py-2",
          resolveTaskCardSurfaceClass({ compact, recentlyCompleted, checkedForBatch, selected }),
          draggable && !readonly && "cursor-grab active:cursor-grabbing",
          isDragging && "border-primary/60 opacity-45",
        )}
        data-batch-selected={checkedForBatch ? "true" : undefined}
        data-selected={selected ? "true" : undefined}
        data-slot="task-item-card"
        onClick={onSelectCard}
        onDoubleClick={onOpenDetail ? () => onOpenDetail(item) : undefined}
        ref={cardRef}
        tabIndex={onSelectCard ? -1 : undefined}
      >
        <div className="relative flex items-start gap-2">
          {showLeadingBatch && onToggleBatchSelect && (
            <TaskLeadingBatchToggle checkedForBatch={checkedForBatch} cleanTitle={cleanTitle} nodeId={item.node.id} onToggleBatchSelect={onToggleBatchSelect} />
          )}
          <div className="mt-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
            <Checkbox
              aria-label={t("tasks.toggleTaskAria", { title: cleanTitle })}
              checked={isCompleted}
              {...(readonly ? { className: "cursor-not-allowed opacity-45" } : {})}
              disabled={readonly}
              onCheckedChange={(checked) => onToggleComplete(item, Boolean(checked))}
            />
          </div>
          <div className={cn("flex min-w-0 flex-1", compact ? "items-start justify-between gap-1.5" : "flex-col gap-2 sm:flex-row sm:items-start sm:justify-between")}>
            <div className="min-w-0 flex-1">
              <p className={cn("break-words text-sm leading-snug", isCompleted ? "text-muted-foreground line-through" : "font-medium text-foreground")}>
                {cleanMarkdownTitle ? <InkadeInlineMarkdown hideTags text={cleanMarkdownTitle} /> : cleanTitle}
              </p>
              {item.node.noteMarkdown && (
                <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground"><InkadeInlineMarkdown text={item.node.noteMarkdown} /></p>
              )}
              {!compact && metadataRow}
              {!compact && subtasksList}
            </div>
            <TaskItemRowActions
              checkedForBatch={checkedForBatch} cleanTitle={cleanTitle} compact={compact} isCompleted={isCompleted}
              item={item} onDispatchAde={onDispatchAde} onJumpToContext={onJumpToContext} onOpenDetail={onOpenDetail}
              onSchedulePopoverOpenChange={onSchedulePopoverOpenChange} onToggleBatchSelect={onToggleBatchSelect}
              onUpdateSchedule={onUpdateSchedule} readonly={readonly} schedulePending={schedulePending}
              schedulePopoverOpen={schedulePopoverOpen} selectionActive={selectionActive}
              showHoverActions={showHoverActions} todayDate={todayDate}
            />
          </div>
        </div>
        {compact && metadataRow}
        {compact && subtasksList}
      </div>
    </EntityContextMenu>
  );
}
