/** Adapters from first-class SDK records to the pure Agenda projection inputs. */
import type { CalendarEventInstance, TaskRecord } from "@inkade/core";
import { isTaskRecordDone } from "../task-helpers.ts";
import type { AgendaExternalEventInput, AgendaTaskInput } from "./agenda-entries.ts";

export function toAgendaTaskInput(task: TaskRecord): AgendaTaskInput {
  return {
    id: task.id,
    spaceId: task.spaceId,
    projectId: task.projectId,
    title: task.title,
    priority: task.priority,
    completed: isTaskRecordDone(task),
    statusId: task.statusId,
    scheduledDate: task.scheduledDate,
    scheduledEndDate: task.scheduledEndDate ?? null,
    scheduledStartMin: task.scheduledStartMin,
    durationMin: task.durationMin,
  };
}

export function toAgendaExternalEventInput(
  event: CalendarEventInstance,
): AgendaExternalEventInput {
  return {
    id: event.id,
    title: event.title,
    startAt: event.startAt,
    endAt: event.endAt,
    allDay: event.allDay,
    color: event.color,
    calendarName: event.subscriptionName,
  };
}
