import type {
  EventDropInfo,
  EventReceiveInfo,
  EventResizeDoneInfo,
} from "@fullcalendar/react";
import { Draggable } from "@fullcalendar/react/interaction";
import {
  formatLocalIsoDate,
  slotForScheduledStartMin,
  type WorkspaceTaskItem,
} from "@inkade/core";
import type React from "react";
import { useEffect } from "react";
import type { TaskSchedulePatch } from "./TaskSchedulePopover.tsx";
import type { AgendaEventExt } from "./useAgendaEventProjection.ts";

export function extractPatchFromEvent(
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
      scheduledSlot: "today",
    };
  }
  const startMin = Math.max(
    0,
    Math.min(23 * 60 + 45, eventStart.getHours() * 60 + eventStart.getMinutes()),
  );
  const durationMin = eventEnd
    ? Math.max(15, Math.min(480, Math.round((eventEnd.getTime() - eventStart.getTime()) / 60000)))
    : (fallbackDurationMin ?? 30);
  return {
    scheduledDate,
    scheduledStartMin: startMin,
    scheduledSlot: slotForScheduledStartMin(startMin),
    durationMin,
  };
}

export interface UseAgendaDragDropOptions {
  readonly anytimeRef: React.RefObject<HTMLDivElement | null>;
  readonly readonly: boolean;
  readonly tasksByTargetId: ReadonlyMap<string, WorkspaceTaskItem>;
  readonly onUpdateSchedule: (
    item: WorkspaceTaskItem,
    patch: TaskSchedulePatch,
  ) => void | Promise<void>;
}

export function useAgendaDragDrop({
  anytimeRef,
  readonly,
  tasksByTargetId,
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
        const durationMin = Number(draggedEl.getAttribute("data-fc-duration-min")) || 30;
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
    const item = tasksByTargetId.get(taskId);
    const patch = item
      ? extractPatchFromEvent(
          info.event.start,
          info.event.end,
          info.event.allDay,
          item.node.durationMin ?? 30,
        )
      : null;
    info.event.remove();
    if (!item || !patch) return;
    void onUpdateSchedule(item, patch);
  };

  const handleEventDrop = (info: EventDropInfo): void => {
    const ext = info.event.extendedProps as Partial<AgendaEventExt>;
    if (ext.kind !== "task" || !ext.item) {
      info.revert();
      return;
    }
    const patch = extractPatchFromEvent(
      info.event.start,
      info.event.end,
      info.event.allDay,
      ext.item.node.durationMin ?? 30,
    );
    if (!patch) {
      info.revert();
      return;
    }
    void Promise.resolve(onUpdateSchedule(ext.item, patch)).catch(() => {
      info.revert();
    });
  };

  const handleEventResize = (info: EventResizeDoneInfo): void => {
    const ext = info.event.extendedProps as Partial<AgendaEventExt>;
    if (ext.kind !== "task" || !ext.item || !info.event.start || !info.event.end) {
      info.revert();
      return;
    }
    const durationMin = Math.max(
      15,
      Math.min(
        480,
        Math.round((info.event.end.getTime() - info.event.start.getTime()) / 60000),
      ),
    );
    const startMin = info.event.start.getHours() * 60 + info.event.start.getMinutes();
    const patch: TaskSchedulePatch = {
      durationMin,
      scheduledDate: formatLocalIsoDate(info.event.start),
      scheduledStartMin: startMin,
      scheduledSlot: slotForScheduledStartMin(startMin),
    };
    void Promise.resolve(onUpdateSchedule(ext.item, patch)).catch(() => {
      info.revert();
    });
  };

  return {
    handleEventReceive,
    handleEventDrop,
    handleEventResize,
  };
}
