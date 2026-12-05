import {
  analyzeTaskTiming,
  extractInlineTags,
  formatScheduledStartMin,
  resolveDocumentDisplayTitle,
  type AdeThreadBinding,
  type OutlineNodeId,
  type Space,
  type TaskPriority,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { AdeThreadChip } from "@inkade/editor/core";
import { InkadeInlineMarkdown } from "@inkade/editor/render";
import { Button, Checkbox, cn, SpaceIcon, TagList } from "@inkade/ui";
import {
  formatTaskDurationLabel,
  getTaskPriorityLabelKey,
  getTaskRecurrenceLabelKey,
  getTaskSlotLabelKey,
  getTaskSourceEngineBadgeKey,
  TASK_PRIORITY_STYLES,
} from "../kanban/task-styles.ts";
import { AltArrowDownIcon } from "@solar-icons/react/linear/alt-arrow-down";
import { ArrowRightIcon } from "@solar-icons/react/linear/arrow-right";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { CheckIcon } from "@solar-icons/react/linear/check";
import { CircleDashedIcon } from "@solar-icons/react/linear/circle-dashed";
import { ClockCircleIcon } from "@solar-icons/react/linear/clock-circle";
import { FileTextIcon } from "@solar-icons/react/linear/file-text";
import { ListCheckMinimalisticIcon } from "@solar-icons/react/linear/list-check-minimalistic";
import { MoonIcon } from "@solar-icons/react/linear/moon";
import { PanelRightOpenIcon } from "@solar-icons/react/linear/panel-right-open";
import { PlaneIcon } from "@solar-icons/react/linear/plane";
import { RepeatIcon } from "@solar-icons/react/linear/repeat";
import { SunIcon } from "@solar-icons/react/linear/sun";
import type React from "react";
import { useState } from "react";
import { computeDeferTargetDate } from "../shell/daily-studio.ts";
import {
  TaskSchedulePopover,
  type TaskSchedulePatch,
} from "./TaskSchedulePopover.tsx";

export function stripTrailingHashTags(text: string, tags: readonly string[]): string {
  if (!text || tags.length === 0) return text;
  const tagSet = new Set(tags.map((tag) => tag.toLowerCase()));
  let result = text.trimEnd();
  while (result.length > 0) {
    const match = result.match(/(?:\s+|^)#([\p{L}\p{N}_/-]+)$/u);
    if (!match) break;
    const matchedTag = match[1];
    if (!matchedTag || !tagSet.has(matchedTag.toLowerCase())) break;
    result = result.slice(0, result.length - match[0].length).trimEnd();
  }
  return result.length > 0 ? result : text;
}

export function resolveItemScheduledDate(item: WorkspaceTaskItem): string | null {
  return item.node.scheduledDate ?? null;
}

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
  readonly onUpdateSchedule: (
    item: WorkspaceTaskItem,
    patch: TaskSchedulePatch,
  ) => void | Promise<void>;
  readonly onDispatchAde?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onJumpToContext?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onOpenDetail?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onClickTag?: ((tag: string) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onMarkBindingRead?: ((binding: AdeThreadBinding) => void) | undefined;
}

export function TaskItemCard({
  item,
  todayDate,
  space,
  readonly = false,
  selected = false,
  checkedForBatch = false,
  selectionActive = false,
  recentlyCompleted = false,
  activeTagFilter,
  schedulePopoverOpen,
  onSchedulePopoverOpenChange,
  schedulePending = false,
  compact = false,
  showDetails = true,
  draggable = false,
  isDragging = false,
  cardRef,
  onSelectCard,
  onToggleBatchSelect,
  onToggleComplete,
  onToggleSubtask,
  onUpdateSchedule,
  onDispatchAde,
  onJumpToContext,
  onOpenDetail,
  onClickTag,
  onOpenBinding,
  onMarkBindingRead,
}: TaskItemCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [subtasksExpanded, setSubtasksExpanded] = useState(false);

  const effectivePriority: TaskPriority = item.node.priority ?? "none";
  const priorityStyle = TASK_PRIORITY_STYLES[effectivePriority];
  const effectiveScheduledDate = resolveItemScheduledDate(item);
  const effectiveStartMin = item.node.scheduledStartMin ?? null;
  const effectiveSlot = item.node.scheduledSlot ?? null;
  const effectiveDuration = item.node.durationMin ?? null;

  const isCompleted = item.node.checked === true;
  const timing = analyzeTaskTiming(
    {
      checked: item.node.checked,
      scheduledDate: effectiveScheduledDate,
      dueDate: item.node.dueDate ?? null,
    },
    todayDate,
  );
  const isOverdue =
    !isCompleted &&
    !item.node.rolledOverToDocId &&
    effectiveScheduledDate !== null &&
    effectiveScheduledDate < todayDate;
  const isToday = effectiveScheduledDate === todayDate;
  const tomorrowDate = computeDeferTargetDate(todayDate, "tomorrow");
  const isTomorrow = effectiveScheduledDate === tomorrowDate;

  const isDailyDoc = Boolean(item.document.dailyDate);
  const sourceBadgeKey = getTaskSourceEngineBadgeKey(
    item.sourceEngine,
    item.document.kind,
  );

  const inlineTags = extractInlineTags(item.node.contentMarkdown);
  const mergedTags = [...new Set([...inlineTags, ...item.document.tags])].slice(
    0,
    compact ? 2 : 3,
  );
  const rawTitle =
    item.node.contentText || item.node.contentMarkdown || t("common.untitled");
  const cleanTitle = stripTrailingHashTags(rawTitle, mergedTags);
  const rawMarkdownTitle =
    item.node.contentMarkdown || item.node.contentText || "";
  const cleanMarkdownTitle = stripTrailingHashTags(rawMarkdownTitle, mergedTags);

  const subtasks = item.subtasks ?? [];
  const subtasksDone = subtasks.filter((sub) => sub.checked).length;

  const showHoverActions = !compact && !(selected || checkedForBatch || schedulePopoverOpen);

  const metadataRow = (
    <div
      className={cn(
        "flex min-w-0 max-w-full flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-muted-foreground",
        compact ? "mt-0.5" : "mt-1",
      )}
    >
      {effectivePriority !== "none" && (
        <span className="inline-flex items-center gap-1 font-medium text-foreground/85">
          <span
            aria-hidden="true"
            className={cn("size-1.5 shrink-0 rounded-full", priorityStyle.dotClass)}
          />
          <span>{t(getTaskPriorityLabelKey(effectivePriority, true))}</span>
        </span>
      )}

      {effectiveScheduledDate ? (
        <span
          className={cn(
            "inline-flex items-center gap-1",
            isOverdue
              ? "font-medium text-warning-text"
              : isToday
                ? "font-medium text-primary"
                : "text-muted-foreground",
          )}
        >
          <CalendarIcon className="size-3 shrink-0" />
          <span className="font-mono tabular-nums">{effectiveScheduledDate}</span>
          {isToday && <span>· {t("tasks.todayBadge")}</span>}
          {isTomorrow && <span>· {t("tasks.tomorrowBadge")}</span>}
        </span>
      ) : (
        <span className="inline-flex items-center gap-1 text-muted-foreground">
          <CircleDashedIcon className="size-3 shrink-0" />
          <span>{t("tasks.anytimeBadge")}</span>
        </span>
      )}

      {effectiveStartMin !== null && (
        <span className="inline-flex items-center gap-1 font-mono text-foreground/80 tabular-nums">
          <ClockCircleIcon className="size-3 shrink-0 text-primary" />
          <span>{formatScheduledStartMin(effectiveStartMin)}</span>
        </span>
      )}

      {effectiveSlot && effectiveSlot !== "today" && (
        <span className="inline-flex items-center gap-1 text-muted-foreground">
          {effectiveSlot === "morning" ? (
            <SunIcon className="size-3 shrink-0 text-amber-500" />
          ) : effectiveSlot === "evening" ? (
            <MoonIcon className="size-3 shrink-0 text-indigo-500" />
          ) : (
            <ClockCircleIcon className="size-3 shrink-0 text-sky-500" />
          )}
          <span>
            {effectiveSlot === "evening" && isToday
              ? t("tasks.eveningBadge")
              : t(getTaskSlotLabelKey(effectiveSlot))}
          </span>
        </span>
      )}

      {effectiveDuration !== null && effectiveDuration > 0 && (
        <span className="inline-flex items-center gap-1 font-mono tabular-nums">
          <ClockCircleIcon className="size-3 shrink-0" />
          <span>{formatTaskDurationLabel(effectiveDuration, t)}</span>
        </span>
      )}

      {item.node.recurrenceRule && (
        <span className="inline-flex items-center gap-1">
          <RepeatIcon className="size-3 shrink-0" />
          <span>{t(getTaskRecurrenceLabelKey(item.node.recurrenceRule))}</span>
        </span>
      )}

      {item.node.dueDate && (
        <span
          className={cn(
            "inline-flex items-center font-mono tabular-nums",
            timing.deadlineStatus === "overdue"
              ? "font-medium text-destructive-text"
              : timing.deadlineStatus === "due_today"
                ? "font-medium text-warning-text"
                : timing.deadlineStatus === "due_soon"
                  ? "text-info-text"
                  : "text-muted-foreground",
          )}
        >
          {timing.deadlineStatus === "overdue" && timing.daysUntilDue !== null
            ? t("tasks.dueOverdueDays", { days: Math.abs(timing.daysUntilDue) })
            : timing.deadlineStatus === "due_today"
              ? t("tasks.dueTodayBadge")
              : timing.deadlineStatus === "due_soon" && timing.daysUntilDue !== null
                ? t("tasks.dueInDays", { days: timing.daysUntilDue })
                : t("tasks.dueBadge", { date: item.node.dueDate })}
        </span>
      )}

      {subtasks.length > 0 && (
        <button
          aria-expanded={subtasksExpanded}
          aria-label={t("tasks.expandSubtasksAria")}
          className="inline-flex cursor-pointer items-center gap-1 rounded px-1 py-0.5 font-mono text-[11px] font-medium text-foreground/80 tabular-nums transition-colors hover:bg-muted/60 hover:text-foreground"
          onClick={(e) => {
            e.stopPropagation();
            setSubtasksExpanded((prev) => !prev);
          }}
          type="button"
        >
          <ListCheckMinimalisticIcon className="size-3 shrink-0" />
          <span>
            {t("tasks.subtasksProgress", {
              done: subtasksDone,
              total: subtasks.length,
            })}
          </span>
          <AltArrowDownIcon
            className={cn(
              "size-3 transition-transform duration-[var(--duration-micro)]",
              subtasksExpanded && "rotate-180",
            )}
          />
        </button>
      )}

      {showDetails && space && !compact && !isDailyDoc && (
        <span className="inline-flex items-center gap-1 text-foreground/75">
          <SpaceIcon color={space.color} icon={space.icon} size="xs" />
          <span className="max-w-28 truncate">{space.name}</span>
        </span>
      )}

      {showDetails && (
        <button
          className={cn(
            "inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 overflow-hidden rounded px-1 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground",
            !compact && "sm:max-w-56",
          )}
          onClick={(e) => {
            e.stopPropagation();
            onJumpToContext?.(item);
          }}
          title={t("tasks.jumpToContext")}
          type="button"
        >
          <FileTextIcon className="size-3 shrink-0 opacity-75" />
          {!isDailyDoc && (
            <span className="shrink-0 whitespace-nowrap text-[10px] text-muted-foreground">
              {t(sourceBadgeKey)} ·
            </span>
          )}
          <span className="min-w-0 flex-1 truncate">
            {resolveDocumentDisplayTitle(item.document, t("common.untitled"))}
          </span>
        </button>
      )}

      {item.node.rolledOverToDocId && (
        <span className="text-[11px] text-muted-foreground">
          {t("tasks.rescheduledBadge")}
        </span>
      )}

      {showDetails && mergedTags.length > 0 && (
        <span
          className="min-w-12 max-w-full"
          onClick={(e) => e.stopPropagation()}
        >
          <TagList
            activeTag={activeTagFilter || undefined}
            formatOverflow={(count) => t("library.moreTagsCount", { count })}
            maxFallbackVisible={1}
            onTagClick={(tag) => onClickTag?.(tag)}
            size="sm"
            tags={mergedTags}
          />
        </span>
      )}

      {item.bindings.map((binding) => (
        <AdeThreadChip
          binding={binding}
          compact
          key={binding.id}
          onMarkRead={onMarkBindingRead}
          onOpenInAde={onOpenBinding}
        />
      ))}
    </div>
  );

  const subtasksList =
    subtasksExpanded && subtasks.length > 0 ? (
      <div
        className="mt-2 ml-0.5 flex flex-col gap-1 border-l-2 border-border/70 pl-3"
        onClick={(e) => e.stopPropagation()}
      >
        {subtasks.map((sub) => (
          <button
            aria-pressed={sub.checked}
            className="flex cursor-pointer items-start gap-2 rounded-md px-1.5 py-1 text-left text-xs transition-colors hover:bg-muted/50 disabled:cursor-default"
            disabled={readonly || !onToggleSubtask}
            key={sub.id}
            onClick={() => onToggleSubtask?.(sub.id, !sub.checked)}
            type="button"
          >
            <span
              aria-hidden="true"
              className={cn(
                "mt-0.5 inline-flex size-3.5 shrink-0 items-center justify-center rounded-sm border",
                sub.checked
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-input bg-background",
              )}
            >
              {sub.checked && <CheckIcon className="size-2.5 stroke-[3]" />}
            </span>
            <span
              className={cn(
                "min-w-0 flex-1 break-words",
                sub.checked ? "text-muted-foreground line-through" : "text-foreground/90",
              )}
            >
              {sub.contentMarkdown || sub.contentText ? (
                <InkadeInlineMarkdown
                  interactive={false}
                  text={sub.contentMarkdown || sub.contentText}
                />
              ) : (
                t("common.untitled")
              )}
            </span>
          </button>
        ))}
      </div>
    ) : null;

  return (
    <div
      className={cn(
        "group relative flex flex-col gap-1.5 transition-[border-color,background-color,opacity] duration-[var(--duration-micro)] focus:outline-none",
        compact
          ? "overflow-hidden rounded-lg border p-2.5"
          : "overflow-visible min-h-[44px] justify-center rounded-md border-b border-border/45 px-2.5 py-2",
        recentlyCompleted
          ? compact
            ? "border-border/60 bg-background opacity-55"
            : "bg-transparent opacity-55"
          : checkedForBatch
            ? compact
              ? "border-primary/65 bg-primary/[0.04]"
              : "bg-primary/[0.05] ring-1 ring-inset ring-primary/35"
            : selected
              ? compact
                ? "border-primary/60 bg-surface-active"
                : "bg-surface-active"
              : compact
                ? "border-border/65 bg-background hover:border-foreground/20"
                : "bg-transparent hover:bg-accent",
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
        {/* Leading batch multi-select toggle — appears inline only while multi-select is active so resting rows stay flush-left with zero phantom indent and zero negative-margin clipping */}
        {!readonly && onToggleBatchSelect && !compact && (checkedForBatch || selectionActive) && (
          <div className="mt-0.5 flex shrink-0 items-center" onClick={(e) => e.stopPropagation()}>
            <button
              aria-label={t("tasks.selectTaskAria", { title: cleanTitle })}
              aria-pressed={checkedForBatch}
              className="inline-flex size-5 -m-0.5 cursor-pointer items-center justify-center rounded-[5px] focus-visible:outline-2 focus-visible:outline-ring"
              data-slot="task-batch-select"
              data-testid="task-batch-select"
              onClick={(e) => onToggleBatchSelect(item.node.id, e.shiftKey)}
              type="button"
            >
              <span
                aria-hidden="true"
                className={cn(
                  "inline-flex size-3.5 items-center justify-center rounded-[4px] border transition-[border-color,background-color] duration-[var(--duration-micro)]",
                  checkedForBatch
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-dashed border-muted-foreground/60 bg-background/80 hover:border-foreground/60",
                )}
              >
                {checkedForBatch && <CheckIcon className="size-2.5 stroke-[3]" />}
              </span>
            </button>
          </div>
        )}

        {/* Completion Checkbox */}
        <div className="mt-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
          <Checkbox
            aria-label={t("tasks.toggleTaskAria", { title: cleanTitle })}
            checked={isCompleted}
            disabled={readonly}
            onCheckedChange={(checked) => onToggleComplete(item, Boolean(checked))}
          />
        </div>

          {/* Main Content + Right Actions */}
        <div
          className={cn(
            "flex min-w-0 flex-1",
            compact
              ? "items-start justify-between gap-1.5"
              : "flex-col gap-2 sm:flex-row sm:items-start sm:justify-between",
          )}
        >
          <div className="min-w-0 flex-1">
          <p
            className={cn(
              "break-words text-sm leading-snug",
              isCompleted
                ? "text-muted-foreground line-through"
                : "font-medium text-foreground",
            )}
          >
            {cleanMarkdownTitle ? (
              <InkadeInlineMarkdown hideTags text={cleanMarkdownTitle} />
            ) : (
              cleanTitle
            )}
          </p>
          {item.node.noteMarkdown && (
            <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
              <InkadeInlineMarkdown text={item.node.noteMarkdown} />
            </p>
          )}

          {!compact && metadataRow}
          {!compact && subtasksList}
        </div>

        {/* Right Actions */}
        <div
          className={cn(
            "flex shrink-0 flex-wrap items-center justify-end gap-1 self-end sm:self-start",
            showHoverActions &&
              "sm:opacity-0 sm:transition-opacity sm:duration-[var(--duration-micro)] sm:group-hover:opacity-100 sm:group-focus-within:opacity-100",
          )}
          onClick={(e) => e.stopPropagation()}
        >
          {!readonly && onToggleBatchSelect && !compact && !(checkedForBatch || selectionActive) && (
            <button
              aria-label={t("tasks.selectTaskAria", { title: cleanTitle })}
              aria-pressed={false}
              className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              data-slot="task-batch-select"
              data-testid="task-batch-select"
              onClick={(e) => onToggleBatchSelect(item.node.id, e.shiftKey)}
              title={t("tasks.selectTaskAria", { title: cleanTitle })}
              type="button"
            >
              <span
                aria-hidden="true"
                className="inline-flex size-3.5 items-center justify-center rounded-[4px] border border-dashed border-muted-foreground/65 bg-background/80"
              />
            </button>
          )}
          {!readonly && !isCompleted && !item.node.rolledOverToDocId && (
            <TaskSchedulePopover
              compact={compact}
              disabled={readonly}
              onOpenChange={onSchedulePopoverOpenChange}
              onUpdate={(patch) => onUpdateSchedule(item, patch)}
              open={schedulePopoverOpen}
              pending={schedulePending}
              todayDate={todayDate}
              value={{
                scheduledDate: effectiveScheduledDate,
                scheduledSlot: effectiveSlot,
                scheduledStartMin: effectiveStartMin,
                durationMin: effectiveDuration,
                priority: item.node.priority ?? null,
                recurrenceRule: item.node.recurrenceRule ?? null,
                dueDate: item.node.dueDate ?? null,
              }}
            />
          )}

          {onOpenDetail && !compact && (
            <Button
              aria-label={t("tasks.openDetailAria")}
              className="hidden sm:inline-flex"
              onClick={() => onOpenDetail(item)}
              size="xs"
              title={t("tasks.openDetailAria")}
              variant="ghost"
            >
              <PanelRightOpenIcon className="size-3.5" />
            </Button>
          )}

          {!readonly && onDispatchAde && !compact && (
            <Button
              aria-label={t("tasks.dispatchAde")}
              className="hidden sm:inline-flex"
              onClick={() => onDispatchAde(item)}
              size="xs"
              title={t("tasks.dispatchAde")}
              variant="ghost"
            >
              <PlaneIcon className="size-3.5" />
              <span className="hidden md:inline">{t("tasks.dispatchAde")}</span>
            </Button>
          )}

          {onJumpToContext && !compact && (
            <Button
              aria-label={t("tasks.jumpToContext")}
              onClick={() => onJumpToContext(item)}
              size="xs"
              title={t("tasks.jumpToContext")}
              variant="ghost"
            >
              <span className="hidden sm:inline">{t("tasks.jumpToContext")}</span>
              <ArrowRightIcon className="size-3.5" />
            </Button>
          )}
        </div>
        </div>
      </div>

      {compact && metadataRow}
      {compact && subtasksList}
    </div>
  );
}
