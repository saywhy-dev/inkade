import type { EventDisplayInfo } from "@fullcalendar/react";
import { isTaskCompleted, TASK_PRIORITIES, type TaskPriority } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Checkbox, cn, StatusDot } from "@inkade/ui";
import { LockIcon, RepeatIcon } from "@inkade/ui/icons";
import type React from "react";
import { formatTaskDurationLabel } from "../../shared/formatters.ts";
import { getTaskPriorityStyle } from "../../shared/task-presenters.ts";
import {
  formatAgendaClockMinutes,
  getAgendaMinutesOfDay,
  resolveAgendaEventCardLayout,
  type AgendaEventKind,
} from "./agenda-view-config.ts";

export interface AgendaEventCardModel {
  readonly kind: AgendaEventKind;
  readonly title: string;
  /** Minutes past midnight for timed blocks; `null` for all-day rows. */
  readonly startMin: number | null;
  readonly durationMin: number | null;
  readonly allDay: boolean;
  readonly completed: boolean;
  readonly priority: TaskPriority | null;
  /** External calendar name, shown on roomy read-only blocks. */
  readonly calendarName: string | null;
  /** Drag or selection mirror preview: hides interactive completion checkbox. */
  readonly isMirror?: boolean | undefined;
}

export interface AgendaEventCardProps {
  readonly model: AgendaEventCardModel;
  readonly readonly?: boolean;
  readonly onToggleComplete?: ((next: boolean) => void) | undefined;
}

function resolveEventKind(kind: string | undefined): AgendaEventKind {
  if (kind === "external") return "external";
  if (kind === "task_recurrence_preview") return "task_recurrence_preview";
  return "task";
}

function resolveTaskCompletion(
  task: { readonly completedAt?: string | null; readonly canceledAt?: string | null } | undefined,
): boolean {
  if (!task) return false;
  return isTaskCompleted({
    completedAt: task.completedAt ?? null,
    canceledAt: task.canceledAt ?? null,
  });
}

/**
 * Adapter between FullCalendar's render props and the card model, so the card
 * itself stays engine-agnostic and directly unit testable.
 */
export function resolveAgendaEventCardModel(info: EventDisplayInfo): AgendaEventCardModel {
  const extended = info.event.extendedProps as {
    readonly kind?: string | undefined;
    readonly priority?: TaskPriority | null | undefined;
    readonly task?:
      | {
          readonly priority?: TaskPriority | null;
          readonly completedAt?: string | null;
          readonly canceledAt?: string | null;
        }
      | null
      | undefined;
    readonly projection?:
      | {
          readonly priority?: TaskPriority | null;
          readonly completed?: boolean;
        }
      | undefined;
    readonly subscriptionName?: string | undefined;
  };
  const start = info.event.start;
  const end = info.event.end;
  const timedSpan =
    start !== null && end !== null && !info.event.allDay
      ? Math.max(0, Math.round((end.getTime() - start.getTime()) / 60_000))
      : null;
  const isMirror = Boolean(
    info.isMirror || (info as { readonly isSelectMirror?: boolean | undefined }).isSelectMirror,
  );
  return {
    kind: resolveEventKind(extended.kind),
    title: info.event.title,
    startMin: info.event.allDay || start === null ? null : getAgendaMinutesOfDay(start),
    durationMin: timedSpan,
    allDay: info.event.allDay,
    completed: extended.task
      ? resolveTaskCompletion(extended.task)
      : Boolean(extended.projection?.completed),
    priority: extended.task?.priority ?? extended.priority ?? extended.projection?.priority ?? null,
    calendarName: extended.subscriptionName ?? null,
    isMirror,
  };
}

/**
 * Prevents the completion toggle from also opening the event popover or
 * starting an event drag. FullCalendar binds its hit listeners on the calendar
 * root, so stopping propagation here keeps the checkbox a pure control.
 */
function stopAgendaEventInteraction(event: { stopPropagation(): void }): void {
  event.stopPropagation();
}

function formatCardTime(model: AgendaEventCardModel): string {
  return model.startMin === null ? "" : formatAgendaClockMinutes(model.startMin);
}

export function AgendaEventCard({
  model,
  readonly = false,
  onToggleComplete,
}: AgendaEventCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const layout = resolveAgendaEventCardLayout(model.durationMin, model.allDay);
  const priorityStyle =
    model.priority !== null && model.priority !== TASK_PRIORITIES.byKey.None ? getTaskPriorityStyle(model.priority) : null;
  const time = formatCardTime(model);
  const meta =
    time && model.durationMin !== null
      ? t("tasks.agendaEventTimeMeta", {
          time,
          duration: formatTaskDurationLabel(model.durationMin, t),
        })
      : time;
  const isMirror = Boolean(model.isMirror);
  const interactive = !isMirror && model.kind === "task" && !readonly && onToggleComplete !== undefined;
  const metaToneClass = isMirror && !model.title ? "text-current opacity-80" : "text-muted-foreground";

  return (
    <div
      className={cn(
        "inkade-fc-event-card flex min-w-0 gap-1.5 py-0.5 pl-1.5 pr-1.5",
        layout === "roomy" ? "flex-col items-stretch justify-start" : "items-center",
      )}
      data-agenda-event-kind={model.kind}
      data-agenda-event-layout={layout}
    >
      <div className={cn("flex min-w-0 items-center gap-1", layout === "roomy" ? "w-full" : "flex-1")}>
        {model.kind === "task" && !isMirror ? (
          <span
            className="flex shrink-0 items-center"
            data-agenda-event-checkbox=""
            onClick={stopAgendaEventInteraction}
            onMouseDown={stopAgendaEventInteraction}
            onPointerDown={stopAgendaEventInteraction}
          >
            <Checkbox
              aria-label={t("tasks.toggleTaskAria", { title: model.title })}
              checked={model.completed}
              className="size-3.5"
              disabled={!interactive}
              onClick={stopAgendaEventInteraction}
              onCheckedChange={(next) => onToggleComplete?.(next)}
            />
          </span>
        ) : null}
        {model.kind === "external" ? (
          <LockIcon aria-hidden="true" className="size-2.5 shrink-0 opacity-70" />
        ) : null}
        {model.kind === "task_recurrence_preview" ? (
          <RepeatIcon aria-hidden="true" className="size-2.5 shrink-0 opacity-70" />
        ) : null}
        {model.kind === "task" && priorityStyle !== null ? (
          <StatusDot
            className={priorityStyle.dotClass}
            data-agenda-event-priority={model.priority}
            size="xs"
          />
        ) : null}
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-[11px] font-medium",
            model.completed && "line-through opacity-65",
          )}
          title={model.title}
        >
          {model.title}
        </span>
        {layout === "compact" && meta ? (
          <span className={cn("shrink-0 font-mono text-[11px]", metaToneClass)}>{meta}</span>
        ) : null}
      </div>
      {layout === "roomy" && meta ? (
        <span className={cn("w-full truncate pl-0.5 font-mono text-[11px]", metaToneClass)}>{meta}</span>
      ) : null}
      {layout === "roomy" && model.kind === "external" ? (
        <span className="w-full truncate pl-0.5 text-[11px] text-muted-foreground">
          {model.calendarName
            ? `${model.calendarName} · ${t("entities.agendaExternalReadOnly")}`
            : t("entities.agendaExternalReadOnly")}
        </span>
      ) : null}
      {layout === "roomy" && model.kind !== "external" && model.calendarName ? (
        <span className="w-full truncate pl-0.5 text-[11px] text-muted-foreground">
          {model.calendarName}
        </span>
      ) : null}
    </div>
  );
}
