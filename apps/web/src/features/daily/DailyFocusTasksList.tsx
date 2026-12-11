import {
  isTaskCompleted,
  type AdeThreadBinding,
  type TaskRecord,
} from "@inkade/core";
import { AdeThreadChip } from "@inkade/editor/core";
import { InkadeInlineMarkdown } from "@inkade/editor/render";
import {
  Badge,
  Button,
  Checkbox,
  cn,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Input,
} from "@inkade/ui";
import {
  ArrowRightIcon,
  CalendarIcon,
  CheckSquareIcon,
  FlagIcon,
  PlusIcon,
  RepeatIcon,
  SendIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { formatTaskDurationLabel } from "../shared/formatters.ts";
import {
  getTaskPriorityLabelKey,
  getTaskPriorityStyle,
  getTaskRecurrenceLabelKey,
} from "../shared/task-presenters.ts";
import { resolveWidthContainerClass } from "../shell/geometry.ts";
import { TaskSchedulePopover } from "../tasks/TaskSchedulePopover.tsx";
import { getDailyScheduleSlotLabelKey } from "./selectors.ts";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";

function DailyFocusTaskMetaRow({
  task,
  bindings,
  activeDate,
  state,
}: {
  readonly task: TaskRecord;
  readonly bindings: readonly AdeThreadBinding[];
  readonly activeDate: string;
  readonly state: DailyWorkspaceState;
}): React.ReactElement | null {
  const { t, markBindingReadMutation, openBindingTarget } = state;
  const priority = task.priority;
  const priorityStyle = getTaskPriorityStyle(priority);
  const effectiveSlot = task.scheduledSlot;
  const effectiveDuration = task.durationMin;
  const hasDifferentDate = task.scheduledDate !== null && task.scheduledDate !== activeDate;
  const hasAnyMeta =
    priority !== "none" ||
    hasDifferentDate ||
    effectiveSlot !== null ||
    effectiveDuration !== null ||
    task.recurrenceRule !== null ||
    bindings.length > 0;

  if (!hasAnyMeta) return null;

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
      {priority !== "none" && (
        <span className={cn("inline-flex h-4.5 items-center gap-1 rounded-sm px-1.5 text-[11px] font-medium", priorityStyle.pillClass)}>
          <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", priorityStyle.dotClass)} />
          <FlagIcon className={cn("size-2.5", priorityStyle.iconClass)} />
          <span>{t(getTaskPriorityLabelKey(priority, true))}</span>
        </span>
      )}
      {hasDifferentDate && task.scheduledDate && (
        <Badge size="sm" variant="outline">
          <CalendarIcon className="size-3" />
          <span className="font-mono">{task.scheduledDate}</span>
        </Badge>
      )}
      {effectiveSlot && (
        <Badge size="sm" variant="secondary">
          {t(getDailyScheduleSlotLabelKey(effectiveSlot))}
        </Badge>
      )}
      {effectiveDuration !== null && effectiveDuration > 0 && (
        <Badge className="font-mono tabular-nums" size="sm" variant="outline">
          {formatTaskDurationLabel(effectiveDuration, t)}
        </Badge>
      )}
      {task.recurrenceRule && (
        <Badge size="sm" variant="outline">
          <RepeatIcon className="size-3" />
          <span>{t(getTaskRecurrenceLabelKey(task.recurrenceRule))}</span>
        </Badge>
      )}
      {bindings.map((b) => (
        <AdeThreadChip
          binding={b}
          compact
          key={b.id}
          onMarkRead={(binding) => markBindingReadMutation.mutate(binding.id)}
          onOpenInAde={openBindingTarget}
        />
      ))}
    </div>
  );
}

function DailyFocusTaskRow({
  task,
  bindings,
  state,
}: {
  readonly task: TaskRecord;
  readonly bindings: readonly AdeThreadBinding[];
  readonly state: DailyWorkspaceState;
}): React.ReactElement {
  const {
    t,
    navigation,
    isReadOnly,
    activeDate,
    todayStr,
    openDispatch,
    toggleFocusTaskMutation,
    updateTaskScheduleMutation,
  } = state;
  const completed = isTaskCompleted(task);

  return (
    <div className="flex items-start gap-3 px-3.5 py-2.5 transition-colors hover:bg-muted/35" data-testid={`daily-focus-task-${task.id}`}>
      <div className="mt-0.5 shrink-0">
        <Checkbox
          checked={completed}
          disabled={isReadOnly}
          onCheckedChange={(checked) => toggleFocusTaskMutation.mutate({ task, nextCompleted: Boolean(checked) })}
        />
      </div>
      <div className="min-w-0 flex-1">
        <p className={cn("text-sm leading-snug", completed ? "text-muted-foreground line-through" : "font-medium text-foreground")}>
          {task.taskKey ? (
            <span className="mr-1.5 font-mono text-[11px] text-muted-foreground">{task.taskKey}</span>
          ) : null}
          {task.title ? <InkadeInlineMarkdown text={task.title} /> : t("common.untitled")}
        </p>
        {task.descriptionMarkdown && (
          <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
            <InkadeInlineMarkdown text={task.descriptionMarkdown} />
          </p>
        )}
        <DailyFocusTaskMetaRow
          activeDate={activeDate}
          bindings={bindings}
          state={state}
          task={task}
        />
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {!isReadOnly && !completed && (
          <TaskSchedulePopover
            compact
            onUpdate={(patch) =>
              updateTaskScheduleMutation.mutate({ taskId: task.id, patch, baseVersion: task.version })
            }
            pending={
              updateTaskScheduleMutation.isPending &&
              updateTaskScheduleMutation.variables?.taskId === task.id
            }
            todayDate={todayStr}
            value={{
              scheduledDate: task.scheduledDate,
              scheduledStartMin: task.scheduledStartMin,
              scheduledSlot: task.scheduledSlot,
              durationMin: task.durationMin,
              priority: task.priority,
              recurrenceRule: task.recurrenceRule,
              dueDate: task.dueDate,
            }}
          />
        )}
        <Button
          onClick={() =>
            openDispatch({
              target: { entityType: "task", entityId: task.id },
              spaceId: task.spaceId,
              title: task.title,
              excerpt: task.descriptionText || task.descriptionMarkdown || task.title,
            })
          }
          size="xs"
          variant="ghost"
        >
          <SendIcon className="size-3.5" />
        </Button>
        <Button
          onClick={() => (task.projectId ? navigation.openProject(task.projectId) : navigation.openTasks())}
          size="xs"
          variant="ghost"
        >
          <ArrowRightIcon className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}

export function DailyFocusTasksList({
  state,
}: {
  readonly state: DailyWorkspaceState;
}): React.ReactElement {
  const { t, readerMeasure, isReadOnly, focusTasks, bindingsByTaskId, quickCreateDailyTaskMutation } = state;
  const [quickTitle, setQuickTitle] = useState("");

  const handleQuickAdd = (event: React.FormEvent): void => {
    event.preventDefault();
    const trimmed = quickTitle.trim();
    if (!trimmed) return;
    void quickCreateDailyTaskMutation
      .mutateAsync(trimmed)
      .then((created) => {
        if (created) setQuickTitle("");
      })
      .catch(() => undefined);
  };

  return (
    <div
      className={cn(
        "flex w-full flex-col gap-3",
        resolveWidthContainerClass({ kind: "reader", measure: readerMeasure }),
      )}
    >
      {!isReadOnly ? (
        <form className="flex items-center gap-2" onSubmit={handleQuickAdd}>
          <Input
            aria-label={t("tasks.quickAddPlaceholderCompact")}
            className="min-w-0 flex-1"
            data-testid="daily-tasks-quick-add"
            onChange={(e) => setQuickTitle(e.target.value)}
            placeholder={t("tasks.quickAddPlaceholderCompact")}
            size="sm"
            value={quickTitle}
          />
          <Button
            disabled={!quickTitle.trim()}
            loading={quickCreateDailyTaskMutation.isPending}
            size="sm"
            type="submit"
            variant="secondary"
          >
            <PlusIcon className="size-3.5" />
            <span>{t("tasks.quickAddSubmit")}</span>
          </Button>
        </form>
      ) : null}

      {focusTasks.length === 0 ? (
        <Empty className="py-6" density="compact">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CheckSquareIcon />
            </EmptyMedia>
            <EmptyTitle>{t("daily.viewModeTasks")}</EmptyTitle>
            <EmptyDescription>{t("daily.focusTasksEmpty")}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="flex w-full flex-col divide-y divide-border/70 rounded-lg border border-border bg-background">
          {focusTasks.map((task) => (
            <DailyFocusTaskRow
              bindings={bindingsByTaskId.get(task.id) ?? []}
              key={task.id}
              state={state}
              task={task}
            />
          ))}
        </div>
      )}
    </div>
  );
}
