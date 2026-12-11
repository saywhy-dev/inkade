import { isTaskCompleted, type TaskId, type TaskRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, Checkbox, cn, Input } from "@inkade/ui";
import { InboxIcon, PlusIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { formatTaskDurationLabel } from "../shared/formatters.ts";
import {
  AGENDA_CONFIG,
  getTaskPriorityLabelKey,
  getTaskPriorityStyle,
  resolveTaskDisplayTitle,
} from "../shared/task-presenters.ts";
import type { TaskSchedulePatch } from "./schedule-presets.ts";
import { TaskSchedulePopover } from "./TaskSchedulePopover.tsx";

function AnytimeTaskRow({
  task,
  todayDate,
  readonly,
  schedulePending,
  onToggleComplete,
  onUpdateSchedule,
  onOpenDetail,
}: {
  readonly task: TaskRecord;
  readonly todayDate: string;
  readonly readonly: boolean;
  readonly schedulePending: boolean;
  readonly onToggleComplete: (task: TaskRecord, nextCompleted: boolean) => void;
  readonly onUpdateSchedule: (task: TaskRecord, patch: TaskSchedulePatch) => void | Promise<void>;
  readonly onOpenDetail?: ((task: TaskRecord) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const priority = task.priority;
  const priorityStyle = priority !== "none" ? getTaskPriorityStyle(priority) : null;
  const displayTitle = resolveTaskDisplayTitle({ title: task.title }, t("common.untitled"));

  return (
    <div
      className={cn(
        "group flex items-start gap-2 rounded-lg border border-border/75 bg-card px-2.5 py-2 text-xs transition-colors duration-[var(--duration-micro)] hover:border-border",
        !readonly && "cursor-grab active:cursor-grabbing",
      )}
      data-fc-duration-min={String(task.durationMin ?? AGENDA_CONFIG.defaultDurationMin)}
      data-fc-task-id={task.id}
      data-fc-title={displayTitle}
    >
      <Checkbox
        aria-label={t("tasks.toggleTaskAria", { title: displayTitle })}
        checked={isTaskCompleted(task)}
        className="mt-0.5 shrink-0"
        disabled={readonly}
        onCheckedChange={(val) => onToggleComplete(task, val === true)}
      />
      <div className="min-w-0 flex-1">
        <button
          className="line-clamp-2 w-full cursor-pointer text-left text-xs font-medium text-foreground hover:text-primary"
          onClick={() => onOpenDetail?.(task)}
          type="button"
        >
          {task.taskKey ? (
            <span className="mr-1 font-mono text-[10px] text-muted-foreground">{task.taskKey}</span>
          ) : null}
          {displayTitle}
        </button>
        <div className="mt-1 flex flex-wrap items-center gap-1">
          {priorityStyle && priority !== "none" && (
            <Badge className={cn("h-4 px-1 text-[10px]", priorityStyle.pillClass)} size="sm" variant="secondary">
              <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", priorityStyle.dotClass)} />
              {t(getTaskPriorityLabelKey(priority))}
            </Badge>
          )}
          {task.durationMin && (
            <Badge className="h-4 px-1 font-mono text-[10px]" size="sm" variant="secondary">
              {formatTaskDurationLabel(task.durationMin, t)}
            </Badge>
          )}
        </div>
      </div>
      {!readonly && (
        <div className="shrink-0 opacity-75 group-hover:opacity-100">
          <TaskSchedulePopover
            compact
            onUpdate={(patch) => onUpdateSchedule(task, patch)}
            pending={schedulePending}
            todayDate={todayDate}
            value={{
              scheduledDate: task.scheduledDate,
              scheduledSlot: task.scheduledSlot,
              scheduledStartMin: task.scheduledStartMin,
              durationMin: task.durationMin,
              priority,
              recurrenceRule: task.recurrenceRule,
              dueDate: task.dueDate,
            }}
          />
        </div>
      )}
    </div>
  );
}

export interface AgendaAnytimeRailProps {
  readonly anytimeRef: React.RefObject<HTMLDivElement | null>;
  readonly anytimeTasks: readonly TaskRecord[];
  readonly todayDate: string;
  readonly isMdUp: boolean;
  readonly readonly: boolean;
  readonly schedulePendingTaskId: TaskId | null;
  readonly onToggleComplete: (task: TaskRecord, nextCompleted: boolean) => void;
  readonly onUpdateSchedule: (task: TaskRecord, patch: TaskSchedulePatch) => void | Promise<void>;
  readonly onOpenDetail?: ((task: TaskRecord) => void) | undefined;
  readonly onQuickAdd?: ((rawText: string) => void) | undefined;
}

export function AgendaAnytimeRail({
  anytimeRef,
  anytimeTasks,
  todayDate,
  isMdUp,
  readonly,
  schedulePendingTaskId,
  onToggleComplete,
  onUpdateSchedule,
  onOpenDetail,
  onQuickAdd,
}: AgendaAnytimeRailProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [quickDraft, setQuickDraft] = useState("");

  const handleQuickSubmit = (e: React.FormEvent): void => {
    e.preventDefault();
    const trimmed = quickDraft.trim();
    if (!trimmed || !onQuickAdd) return;
    onQuickAdd(trimmed);
    setQuickDraft("");
  };

  return (
    <div className="order-2 flex min-w-0 flex-col lg:relative lg:order-1 lg:w-72 lg:shrink-0">
      <aside
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[var(--radius-panel)] border border-border/75 bg-muted/25 lg:absolute lg:inset-0"
        data-testid="agenda-anytime-rail"
      >
        <header className="flex h-[var(--inkade-subheader-h)] shrink-0 items-center justify-between gap-2 border-b border-[var(--inkade-divider)] px-3">
          <div className="flex min-w-0 items-center gap-1.5">
            <InboxIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <h3 className="truncate text-xs font-semibold tracking-tight text-foreground">
              {t("tasks.agendaAnytimeRail")}
            </h3>
          </div>
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
            {anytimeTasks.length}
          </span>
        </header>
        <div className="flex min-h-0 flex-1 flex-col gap-2 p-3">
          <p className="hidden text-[11px] text-muted-foreground lg:block">
            {isMdUp ? t("tasks.agendaDropHint") : t("tasks.agendaTapHint")}
          </p>
          <div
            className="flex max-h-[320px] min-w-0 flex-1 flex-col gap-1.5 overflow-y-auto pr-0.5 lg:max-h-none"
            ref={anytimeRef}
          >
            {anytimeTasks.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border/70 px-3 py-5 text-center text-xs text-muted-foreground">
                {t("tasks.agendaAnytimeEmpty")}
              </p>
            ) : (
              anytimeTasks.map((task) => (
                <AnytimeTaskRow
                  key={task.id}
                  onOpenDetail={onOpenDetail}
                  onToggleComplete={onToggleComplete}
                  onUpdateSchedule={onUpdateSchedule}
                  readonly={readonly}
                  schedulePending={schedulePendingTaskId === task.id}
                  task={task}
                  todayDate={todayDate}
                />
              ))
            )}
          </div>
          {!readonly && onQuickAdd && (
            <form className="flex shrink-0 items-center gap-1.5 pt-1" onSubmit={handleQuickSubmit}>
              <Input
                className="flex-1"
                onChange={(e) => setQuickDraft(e.target.value)}
                placeholder={t("tasks.agendaQuickAddPlaceholder")}
                size="sm"
                value={quickDraft}
              />
              <Button
                aria-label={t("tasks.boardAddButton")}
                disabled={!quickDraft.trim()}
                size="icon-sm"
                type="submit"
              >
                <PlusIcon className="size-3.5" />
              </Button>
            </form>
          )}
        </div>
      </aside>
    </div>
  );
}
