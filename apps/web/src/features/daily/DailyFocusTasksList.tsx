import {
  isTaskCompleted,
  TASK_PRIORITIES,
  type AdeThreadBinding,
  type TaskRecord,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { detectPlatform } from "@tanstack/react-hotkeys";
import { AdeThreadChip } from "@inkade/editor/core";
import { InkadeInlineMarkdown } from "@inkade/editor/render";
import {
  Badge,
  Button,
  Checkbox,
  cn,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  StatusDot,
} from "@inkade/ui";
import {
  ArrowRightIcon,
  CalendarIcon,
  CheckSquareIcon,
  PlusIcon,
  RepeatIcon,
  SendIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { formatTaskDurationLabel } from "../shared/formatters.ts";
import {
  getTaskPriorityLabelKey,
  getTaskPriorityStyle,
  getTaskRecurrenceLabelKey,
} from "../shared/task-presenters.ts";
import type { QuickCapturePrefill } from "../../components/quick-capture/quick-capture-types.ts";
import { resolveWidthContainerClass } from "../shell/geometry.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { TaskComposer } from "../tasks/composer/TaskComposer.tsx";
import type { TaskComposerExpandPayload } from "../tasks/composer/useTaskComposerState.ts";
import { TaskSchedulePopover } from "../tasks/TaskSchedulePopover.tsx";
import { getDailyScheduleSlotLabelKey } from "./selectors.ts";
import { useUserPreferences } from "../shell/preferences-store.ts";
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
  const { t, isReadOnly, markBindingReadMutation, openBindingTarget } = state;
  const priority = task.priority;
  const priorityStyle = getTaskPriorityStyle(priority);
  const effectiveSlot = task.scheduledSlot;
  const effectiveDuration = task.durationMin;
  const hasDifferentDate = task.scheduledDate !== null && task.scheduledDate !== activeDate;
  const hasAnyMeta =
    priority !== TASK_PRIORITIES.byKey.None ||
    hasDifferentDate ||
    effectiveSlot !== null ||
    effectiveDuration !== null ||
    task.recurrenceRule !== null ||
    bindings.length > 0;

  if (!hasAnyMeta) return null;

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
      {priority !== TASK_PRIORITIES.byKey.None && (
        <Badge className={priorityStyle.pillClass} size="sm" variant="secondary">
          <StatusDot className={priorityStyle.dotClass} size="xs" />
          <span>{t(getTaskPriorityLabelKey(priority, true))}</span>
        </Badge>
      )}
      {hasDifferentDate && task.scheduledDate && (
        <Badge size="sm" variant="outline">
          <CalendarIcon className="size-3" />
          <span className="tabular-nums">{task.scheduledDate}</span>
        </Badge>
      )}
      {effectiveSlot && (
        <Badge size="sm" variant="secondary">
          {t(getDailyScheduleSlotLabelKey(effectiveSlot))}
        </Badge>
      )}
      {effectiveDuration !== null && effectiveDuration > 0 && (
        <Badge className="tabular-nums" size="sm" variant="outline">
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
          onMarkRead={!isReadOnly ? (binding) => markBindingReadMutation.mutate(binding.id) : undefined}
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
    openTaskDetail,
    projectsById,
    toggleFocusTaskMutation,
    updateTaskScheduleMutation,
  } = state;
  const { preferences } = useUserPreferences();
  const completed = isTaskCompleted(task);
  const project = task.projectId ? projectsById?.get(task.projectId) : undefined;
  const handleOpenTask = (): void => {
    if (openTaskDetail) openTaskDetail(task.id);
    else navigation.openTasks({ taskId: task.id });
  };

  return (
    <div className="flex items-start gap-3 px-3.5 py-2.5 transition-colors hover:bg-muted/35" data-testid={`daily-focus-task-${task.id}`}>
      <div className="flex h-6 shrink-0 items-center">
        <Checkbox
          aria-label={t("daily.completeTaskAria", { title: task.title || t("common.untitled") })}
          checked={completed}
          disabled={isReadOnly}
          onCheckedChange={(checked) => toggleFocusTaskMutation.mutate({ task, nextCompleted: Boolean(checked) })}
        />
      </div>
      <div className="min-w-0 flex-1">
        <p className={cn("flex min-h-6 items-center text-sm leading-snug", completed ? "text-muted-foreground line-through" : "font-medium text-foreground")}>
          <button
            className="inline cursor-pointer text-left hover:text-primary"
            data-testid={`daily-focus-task-title-${task.id}`}
            onClick={handleOpenTask}
            type="button"
          >
            {task.title ? <InkadeInlineMarkdown interactive={false} text={task.title} /> : t("common.untitled")}
          </button>
        </p>
        {project ? (
          <button
            aria-label={t("daily.openProjectAria", { name: project.name })}
            className="mt-1 inline-flex cursor-pointer items-center rounded-sm bg-muted/60 px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            data-testid={`daily-focus-task-project-${task.id}`}
            onClick={() => navigation.openProject(project.id)}
            type="button"
          >
            {project.name}
          </button>
        ) : null}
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
        {!isReadOnly && preferences.layout.showAiShortcuts && (
          <Button
            aria-label={t("daily.dispatchAde")}
            onClick={() =>
              openDispatch({
                target: { entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: task.id },
                spaceId: task.spaceId,
                title: task.title,
                excerpt: task.descriptionText || task.descriptionMarkdown || task.title,
              })
            }
            size="xs"
            title={t("daily.dispatchAde")}
            variant="ghost"
          >
            <SendIcon className="size-3.5" />
          </Button>
        )}
        <Button
          aria-label={t("daily.openTaskDetailAria")}
          data-testid={`daily-focus-task-open-${task.id}`}
          onClick={handleOpenTask}
          size="xs"
          title={t("daily.openTaskDetailAria")}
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
  const { t, readerMeasure, isReadOnly, activeDate, focusTasks, bindingsByTaskId, quickCreateDailyTaskMutation } = state;

  return (
    <div
      className={cn(
        "flex w-full flex-col gap-3",
        resolveWidthContainerClass({ kind: "reader", measure: readerMeasure }),
      )}
    >
      {!isReadOnly ? (
        <TaskComposer
          contextDefaults={{ scheduledDate: activeDate }}
          inputTestId="daily-tasks-quick-add"
          isPending={quickCreateDailyTaskMutation.isPending}
          onExpandToQuickCapture={(payload: TaskComposerExpandPayload) => {
            const prefill: QuickCapturePrefill = {
              ...payload.prefill,
              dailyTaskMode: true,
              ...(state.dailyDoc?.spaceId ? { spaceId: state.dailyDoc.spaceId } : {}),
              ...(payload.prefill.unscheduled
                ? { unscheduled: true }
                : { scheduledDate: payload.prefill.scheduledDate ?? activeDate }),
            };
            useWorkspaceShellStore.getState().openQuickCapture(prefill);
          }}
          onSubmit={(payload) =>
            quickCreateDailyTaskMutation
              .mutateAsync({
                rawText: payload.rawText,
                dismissedTokenIds: payload.dismissedTokenIds,
                descriptionMarkdown: payload.descriptionMarkdown,
              })
              .then(() => undefined)
          }
          placeholder={
            state.isToday
              ? t("tasks.quickAddPlaceholderCompact")
              : t("entities.dailyWriteForDate", { date: activeDate })
          }
          referenceDate={activeDate}
          submitLabel={
            state.isToday
              ? undefined
              : t("entities.dailyWriteForDate", { date: activeDate })
          }
          variant="inline"
        />
      ) : null}

      {focusTasks.length === 0 ? (
        <Empty className="py-6" data-testid="daily-focus-tasks-empty" density="compact" surface="dashed">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CheckSquareIcon />
            </EmptyMedia>
            <EmptyTitle>{t("daily.focusTasksEmptyTitle")}</EmptyTitle>
            <EmptyDescription>
              {t("daily.focusTasksEmpty", { modKey: detectPlatform() === "mac" ? "⌘" : "Ctrl" })}
            </EmptyDescription>
          </EmptyHeader>
          {!isReadOnly ? (
            <EmptyContent>
              <Button
                data-testid="daily-focus-tasks-empty-cta"
                onClick={() => {
                  const input = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
                    '[data-testid="daily-tasks-quick-add"]',
                  );
                  input?.focus();
                }}
                size="xs"
                type="button"
                variant="outline"
              >
                <PlusIcon className="size-3.5" />
                <span>{t("daily.addFocusTaskCta")}</span>
              </Button>
            </EmptyContent>
          ) : null}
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
