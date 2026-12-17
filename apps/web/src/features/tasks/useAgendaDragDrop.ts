import type {
  EventDropInfo,
  EventReceiveInfo,
  EventResizeDoneInfo,
} from "@fullcalendar/react";
import { Draggable } from "@fullcalendar/react/interaction";
import { isTaskCompleted, type AgendaColorMode, type TaskRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { inkadeNotifier } from "../shell/notifier.ts";
import { AGENDA_CONFIG } from "../shared/task-presenters.ts";
import type { TaskSchedulePatch } from "./schedule-presets.ts";
import { resolveAgendaAccent } from "./agenda/agenda-event-colors.ts";
import type { AgendaTaskEventExt } from "./agenda/agenda-event-projection.ts";
import { resolveAgendaDropPatch } from "./agenda/agenda-schedule-patch.ts";
import { resolveAgendaEventClassNames } from "./agenda/agenda-view-config.ts";
import { resolveSchedulePastDeadlineNotice } from "./tasks-mutation-helpers.ts";

/** One applied schedule mutation; the caller owns Undo recording. */
export interface AgendaScheduleApply {
  readonly task: TaskRecord;
  readonly patch: TaskSchedulePatch;
}

export interface UseAgendaDragDropOptions {
  /** Backlog rail whose cards are FullCalendar `Draggable` sources. */
  readonly anytimeRef: React.RefObject<HTMLElement | null>;
  readonly readonly: boolean;
  readonly tasksById: ReadonlyMap<string, TaskRecord>;
  readonly colorMode?: AgendaColorMode | undefined;
  readonly onApplySchedule: (change: AgendaScheduleApply) => void | Promise<void>;
  /**
   * Identity of the mounted backlog container. Collapsing/expanding the planning sidebar unmounts
   * the drag source, so the `Draggable` instance must be rebuilt against the new element.
   */
  readonly dragSourceKey?: string | undefined;
  /** Callers whose mutation layer already surfaces the overdue reminder can disable the hook toast. */
  readonly notifySchedulePastDeadline?: boolean | undefined;
}

function readExtendedTask(info: { readonly event: { extendedProps: object } }): TaskRecord | null {
  const extended = info.event.extendedProps as Partial<AgendaTaskEventExt>;
  return extended.kind === "task" ? (extended.task ?? null) : null;
}

/**
 * Resolves the FullCalendar `Draggable.eventData` payload so backlog drags keep Inkade's tinted
 * pill styling and semantic accent color inside the TimeGrid preview mirror.
 */
export function resolveAgendaDragEventData(
  draggedEl: HTMLElement,
  options: {
    readonly tasksById: ReadonlyMap<string, TaskRecord>;
    readonly colorMode: AgendaColorMode;
  },
) {
  const taskId = draggedEl.getAttribute("data-fc-task-id") ?? undefined;
  const title = draggedEl.getAttribute("data-fc-title") ?? "";
  const durationMin =
    Number(draggedEl.getAttribute("data-fc-duration-min")) || AGENDA_CONFIG.defaultDurationMin;
  const task = taskId ? options.tasksById.get(taskId) : undefined;
  const color = resolveAgendaAccent({
    mode: options.colorMode,
    taskId: task?.id ?? taskId ?? "drag",
    spaceId: task?.spaceId ?? null,
    projectId: task?.projectId ?? null,
    priority: task?.priority ?? null,
  });
  const className = resolveAgendaEventClassNames({
    kind: "task",
    allDay: false,
    completed: task ? isTaskCompleted(task) : false,
  });
  return {
    ...(taskId ? { id: taskId } : {}),
    title,
    duration: { minutes: durationMin },
    create: true,
    className,
    color,
    extendedProps: {
      kind: "task" as const,
      task: task ?? null,
      priority: task?.priority ?? "none",
    },
  };
}

/**
 * Bidirectional time-blocking bridge between FullCalendar and Inkade tasks:
 * backlog → grid (`eventReceive`), grid → grid (`eventDrop`), resize (`eventResize`).
 * Virtual recurrence previews are not draggable, so they never reach these handlers.
 */
export function useAgendaDragDrop({
  anytimeRef,
  readonly,
  tasksById,
  colorMode = "space",
  onApplySchedule,
  dragSourceKey = "default",
  notifySchedulePastDeadline = true,
}: UseAgendaDragDropOptions) {
  const { t } = useInkadeTranslation();
  const tasksByIdRef = useRef(tasksById);
  const colorModeRef = useRef(colorMode);
  useLayoutEffect(() => {
    tasksByIdRef.current = tasksById;
    colorModeRef.current = colorMode;
  }, [colorMode, tasksById]);

  const notifyPastDeadline = (task: TaskRecord, patch: TaskSchedulePatch): void => {
    if (!notifySchedulePastDeadline) return;
    const notice = resolveSchedulePastDeadlineNotice(task, patch, t);
    if (notice) inkadeNotifier.warning(notice.title, notice.description);
  };

  useEffect(() => {
    const el = anytimeRef.current;
    if (!el || readonly || typeof window === "undefined") return;
    const draggable = new Draggable(el, {
      itemSelector: "[data-fc-task-id]",
      eventData: (draggedEl) =>
        resolveAgendaDragEventData(draggedEl, {
          tasksById: tasksByIdRef.current,
          colorMode: colorModeRef.current,
        }),
    });
    return () => {
      draggable.destroy();
    };
  }, [anytimeRef, readonly, dragSourceKey]);

  const handleEventReceive = (info: EventReceiveInfo): void => {
    const taskId = info.draggedEl.getAttribute("data-fc-task-id") ?? info.event.id;
    const task = tasksById.get(taskId);
    const patch = task
      ? resolveAgendaDropPatch({
          eventStart: info.event.start,
          eventEnd: info.event.end,
          allDay: info.event.allDay,
          fallbackDurationMin: task.durationMin,
          timeZone: task.timezone,
        })
      : null;
    // The mirror is a preview only: the projected task pill replaces it on the next render.
    info.event.remove();
    if (!task || !patch) return;
    void Promise.resolve(onApplySchedule({ task, patch }))
      .then(() => {
        notifyPastDeadline(task, patch);
      })
      .catch(() => undefined);
  };

  const handleEventDrop = (info: EventDropInfo): void => {
    const task = readExtendedTask(info);
    const patch = task
      ? resolveAgendaDropPatch({
          eventStart: info.event.start,
          eventEnd: info.event.end,
          allDay: info.event.allDay,
          fallbackDurationMin: task.durationMin,
          timeZone: task.timezone,
        })
      : null;
    if (!task || !patch) {
      info.revert();
      return;
    }
    void Promise.resolve(onApplySchedule({ task, patch }))
      .then(() => {
        notifyPastDeadline(task, patch);
      })
      .catch(() => {
        info.revert();
      });
  };

  const handleEventResize = (info: EventResizeDoneInfo): void => {
    const task = readExtendedTask(info);
    const patch = task
      ? resolveAgendaDropPatch({
          eventStart: info.event.start,
          eventEnd: info.event.end,
          allDay: false,
          fallbackDurationMin: task.durationMin,
          timeZone: task.timezone,
        })
      : null;
    if (!task || !patch) {
      info.revert();
      return;
    }
    void Promise.resolve(onApplySchedule({ task, patch }))
      .then(() => {
        notifyPastDeadline(task, patch);
      })
      .catch(() => {
        info.revert();
      });
  };

  return {
    handleEventReceive,
    handleEventDrop,
    handleEventResize,
  };
}
