import type {
  EventDropInfo,
  EventReceiveInfo,
  EventResizeDoneInfo,
} from "@fullcalendar/react";
import { Draggable } from "@fullcalendar/react/interaction";
import {
  formatLocalIsoDate,
  slotForScheduledStartMin,
  type TaskRecord,
} from "@inkade/core";
import type React from "react";
import { useEffect } from "react";
import {
  AGENDA_CONFIG,
  clampAgendaDurationMin,
} from "../shared/task-presenters.ts";
import type { TaskSchedulePatch } from "./schedule-presets.ts";
import type { AgendaEventExt } from "./agenda-projection-helpers.ts";

function extractPatchFromEvent(
  eventStart: Date | null,
  eventEnd: Date | null,
  allDay: boolean,
  fallbackDurationMin: number | null,
): TaskSchedulePatch | null {
  if (!eventStart) return null;
  const scheduledDate = formatLocalIsoDate(eventStart);
  if (allDay) {
    return {
      scheduledDate,
      scheduledStartMin: null,
      scheduledSlot: null,
    };
  }
  const startMin = Math.max(
    0,
    Math.min(AGENDA_CONFIG.maxStartMinOfDay, eventStart.getHours() * 60 + eventStart.getMinutes()),
  );
  const rawDuration = eventEnd
    ? Math.round((eventEnd.getTime() - eventStart.getTime()) / 60000)
    : fallbackDurationMin;
  return {
    scheduledDate,
    scheduledStartMin: startMin,
    scheduledSlot: slotForScheduledStartMin(startMin),
    durationMin: clampAgendaDurationMin(rawDuration),
  };
}

export interface UseAgendaDragDropOptions {
  readonly anytimeRef: React.RefObject<HTMLDivElement | null>;
  readonly readonly: boolean;
  readonly tasksById: ReadonlyMap<string, TaskRecord>;
  readonly onUpdateSchedule: (
    task: TaskRecord,
    patch: TaskSchedulePatch,
  ) => void | Promise<void>;
}

export function useAgendaDragDrop({
  anytimeRef,
  readonly,
  tasksById,
  onUpdateSchedule,
}: UseAgendaDragDropOptions) {
  useEffect(() => {
    const el = anytimeRef.current;
    if (!el || readonly || typeof window === "undefined") return;
    const draggable = new Draggable(el, {
      itemSelector: "[data-fc-task-id]",
      eventData: (draggedEl) => {
        const taskId = draggedEl.getAttribute("data-fc-task-id") ?? undefined;
        const title = draggedEl.getAttribute("data-fc-title") ?? "";
        const durationMin =
          Number(draggedEl.getAttribute("data-fc-duration-min")) || AGENDA_CONFIG.defaultDurationMin;
        return {
          ...(taskId ? { id: taskId } : {}),
          title,
          duration: { minutes: durationMin },
          create: true,
        };
      },
    });
    return () => {
      draggable.destroy();
    };
  }, [anytimeRef, readonly]);

  const handleEventReceive = (info: EventReceiveInfo): void => {
    const taskId = info.draggedEl.getAttribute("data-fc-task-id") ?? info.event.id;
    const task = tasksById.get(taskId);
    const patch = task
      ? extractPatchFromEvent(
          info.event.start,
          info.event.end,
          info.event.allDay,
          task.durationMin ?? AGENDA_CONFIG.defaultDurationMin,
        )
      : null;
    if (!task || !patch) {
      info.event.remove();
      return;
    }
    const settle = (): void => {
      info.event.remove();
    };
    void Promise.resolve(onUpdateSchedule(task, patch)).then(settle, settle);
  };

  const handleEventDrop = (info: EventDropInfo): void => {
    const ext = info.event.extendedProps as Partial<AgendaEventExt>;
    if (ext.kind !== "task" || !ext.task) {
      info.revert();
      return;
    }
    const patch = extractPatchFromEvent(
      info.event.start,
      info.event.end,
      info.event.allDay,
      ext.task.durationMin ?? AGENDA_CONFIG.defaultDurationMin,
    );
    if (!patch) {
      info.revert();
      return;
    }
    void Promise.resolve(onUpdateSchedule(ext.task, patch)).catch(() => {
      info.revert();
    });
  };

  const handleEventResize = (info: EventResizeDoneInfo): void => {
    const ext = info.event.extendedProps as Partial<AgendaEventExt>;
    if (ext.kind !== "task" || !ext.task || !info.event.start || !info.event.end) {
      info.revert();
      return;
    }
    const durationMin = clampAgendaDurationMin(
      Math.round((info.event.end.getTime() - info.event.start.getTime()) / 60000),
    );
    const startMin = info.event.start.getHours() * 60 + info.event.start.getMinutes();
    const patch: TaskSchedulePatch = {
      durationMin,
      scheduledDate: formatLocalIsoDate(info.event.start),
      scheduledStartMin: startMin,
      scheduledSlot: slotForScheduledStartMin(startMin),
    };
    void Promise.resolve(onUpdateSchedule(ext.task, patch)).catch(() => {
      info.revert();
    });
  };

  return {
    handleEventReceive,
    handleEventDrop,
    handleEventResize,
  };
}
