import type { EventInput } from "@fullcalendar/react";
import {
  formatScheduledStartMin,
  slotForScheduledStartMin,
  type CalendarEventInstance,
  type CalendarSubscription,
  type TaskPriority,
  type TaskScheduleSlot,
  type WorkspaceTaskItem,
} from "@inkade/core";
import {
  AGENDA_CONFIG,
  clampAgendaDurationMin,
  resolveTaskDisplayTitle,
} from "../shared/task-presenters.ts";
import { formatTimestamp, shiftDailyDate } from "../shell/dates.ts";

export type AgendaCalendarViewType = "timeGridDay" | "timeGridWeek";

export interface TaskCalendarEventExt {
  readonly kind: "task";
  readonly item: WorkspaceTaskItem;
  readonly priority: TaskPriority | null;
}

export interface ExternalCalendarEventExt {
  readonly kind: "external";
  readonly instance: CalendarEventInstance;
  readonly subscriptionName: string;
}

export type AgendaEventExt = TaskCalendarEventExt | ExternalCalendarEventExt;

export interface PlacedAgendaBlock {
  readonly item: WorkspaceTaskItem;
  readonly startHour: number;
  readonly durationMin: number;
  readonly slot: TaskScheduleSlot;
  readonly laneIndex: number;
  readonly laneCount: number;
}

export function slotForAgendaHour(hour: number): TaskScheduleSlot {
  return slotForScheduledStartMin(Math.round(hour * 60));
}

export function minutesToLocalIso(
  ymd: string,
  startMin: number,
  durationMin: number,
): { readonly start: string; readonly end: string } {
  const safeStart = Math.max(0, Math.min(AGENDA_CONFIG.maxStartMinOfDay, Math.round(startMin)));
  const endTotal = Math.min(24 * 60, safeStart + Math.max(AGENDA_CONFIG.minDurationMin, durationMin));
  const start = `${ymd}T${formatScheduledStartMin(safeStart)}:00`;
  if (endTotal >= 24 * 60) {
    return { start, end: `${shiftDailyDate(ymd, 1)}T00:00:00` };
  }
  return { start, end: `${ymd}T${formatScheduledStartMin(endTotal)}:00` };
}

export function toAgendaBoundaryYmd(raw: string): string {
  if (!raw) return "";
  if (raw.endsWith("Z")) return formatTimestamp(raw, { variant: "iso-date" });
  return formatTimestamp(raw.length === 10 ? `${raw}T12:00:00` : raw, { variant: "date-only" });
}

export function layoutAgendaBlocks(
  items: readonly WorkspaceTaskItem[],
): readonly PlacedAgendaBlock[] {
  const cursorBySlot: Record<"morning" | "afternoon" | "evening", number> = {
    morning: 9,
    afternoon: 13,
    evening: 19,
  };
  const preliminary: Array<{
    readonly item: WorkspaceTaskItem;
    readonly startHour: number;
    readonly endHour: number;
    readonly durationMin: number;
    readonly slot: TaskScheduleSlot;
  }> = [];

  for (const item of items) {
    const durationMin = item.node.durationMin ?? AGENDA_CONFIG.defaultDurationMin;
    const durationHours = clampAgendaDurationMin(durationMin) / 60;
    const maxStart = AGENDA_CONFIG.endHourBound - durationHours;

    if (item.node.scheduledStartMin !== undefined && item.node.scheduledStartMin !== null) {
      const clampedStart = Math.max(AGENDA_CONFIG.startHour, Math.min(maxStart, item.node.scheduledStartMin / 60));
      preliminary.push({
        item,
        startHour: clampedStart,
        endHour: clampedStart + durationHours,
        durationMin,
        slot: slotForScheduledStartMin(item.node.scheduledStartMin),
      });
      continue;
    }

    const slot = item.node.scheduledSlot ?? null;
    if (!slot || slot === "today") continue;
    const startHour = Math.max(AGENDA_CONFIG.startHour, Math.min(maxStart, cursorBySlot[slot]));
    const slotLimit = slot === "morning" ? 12 : slot === "afternoon" ? 18 : AGENDA_CONFIG.endHourBound;
    cursorBySlot[slot] = Math.min(slotLimit - 0.5, startHour + durationHours);
    preliminary.push({ item, startHour, endHour: startHour + durationHours, durationMin, slot });
  }

  preliminary.sort(
    (a, b) => a.startHour - b.startHour || a.item.node.orderKey.localeCompare(b.item.node.orderKey),
  );

  const laneEnds: number[] = [];
  const laneAssignments: number[] = [];
  for (const block of preliminary) {
    let lane = laneEnds.findIndex((endTime) => endTime <= block.startHour + 0.01);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(block.endHour);
    } else {
      laneEnds[lane] = block.endHour;
    }
    laneAssignments.push(lane);
  }

  const totalLanes = Math.max(1, laneEnds.length);
  return preliminary.map((block, index) => ({
    item: block.item,
    startHour: block.startHour,
    durationMin: block.durationMin,
    slot: block.slot,
    laneIndex: laneAssignments[index] ?? 0,
    laneCount: totalLanes,
  }));
}

function buildTaskEventInput(
  item: WorkspaceTaskItem,
  timing:
    | { readonly allDay: true; readonly start: string }
    | { readonly allDay: false; readonly start: string; readonly end: string },
  readonly: boolean,
): EventInput {
  const targetId = item.taskId ?? item.node.id;
  return {
    id: `task:${targetId}`,
    title: resolveTaskDisplayTitle(item.node, ""),
    start: timing.start,
    ...(timing.allDay ? {} : { end: timing.end }),
    allDay: timing.allDay,
    editable: !readonly,
    startEditable: !readonly,
    durationEditable: timing.allDay ? false : !readonly,
    className: ["inkade-fc-task-event", item.node.checked === true ? "opacity-55 line-through" : ""]
      .filter(Boolean)
      .join(" "),
    extendedProps: { kind: "task", item, priority: item.node.priority ?? null } satisfies TaskCalendarEventExt,
  };
}

export function buildAgendaCalendarEvents(options: {
  readonly tasks: readonly WorkspaceTaskItem[];
  readonly externalEvents: readonly CalendarEventInstance[];
  readonly subscriptionMetaById: ReadonlyMap<string, { readonly name: string; readonly color: string }>;
  readonly readonly: boolean;
}): EventInput[] {
  const { tasks, externalEvents, subscriptionMetaById, readonly } = options;
  const result: EventInput[] = [];
  const scheduledByDate = new Map<string, WorkspaceTaskItem[]>();

  for (const item of tasks) {
    const scheduledDate = item.node.scheduledDate ?? null;
    if (!scheduledDate) continue;
    const list = scheduledByDate.get(scheduledDate) ?? [];
    list.push(item);
    scheduledByDate.set(scheduledDate, list);
  }

  for (const [dateStr, dateItems] of scheduledByDate.entries()) {
    const slottedOrTimed = dateItems.filter(
      (item) =>
        (item.node.scheduledStartMin !== undefined && item.node.scheduledStartMin !== null) ||
        (item.node.scheduledSlot !== null &&
          item.node.scheduledSlot !== undefined &&
          item.node.scheduledSlot !== "today"),
    );
    const placedBlocks = layoutAgendaBlocks(slottedOrTimed);
    const placedIds = new Set(placedBlocks.map((b) => b.item.taskId ?? b.item.node.id));

    for (const block of placedBlocks) {
      const { start, end } = minutesToLocalIso(dateStr, Math.round(block.startHour * 60), block.durationMin);
      result.push(buildTaskEventInput(block.item, { allDay: false, start, end }, readonly));
    }
    for (const item of dateItems) {
      const targetId = item.taskId ?? item.node.id;
      if (!placedIds.has(targetId)) result.push(buildTaskEventInput(item, { allDay: true, start: dateStr }, readonly));
    }
  }

  for (const ext of externalEvents) {
    const subMeta = subscriptionMetaById.get(ext.subscriptionId);
    const color = ext.color ?? subMeta?.color ?? "var(--muted-foreground)";
    result.push({
      id: `ext:${ext.id}`,
      title: ext.title,
      start: ext.startAt,
      end: ext.endAt,
      allDay: ext.allDay,
      editable: false,
      startEditable: false,
      durationEditable: false,
      backgroundColor: `${color}1f`,
      borderColor: `${color}80`,
      textColor: color,
      className: "inkade-fc-external-event",
      extendedProps: { kind: "external", instance: ext, subscriptionName: subMeta?.name ?? "" } satisfies ExternalCalendarEventExt,
    });
  }
  return result;
}

export function buildSubscriptionMetaMap(
  subscriptions: readonly CalendarSubscription[],
): ReadonlyMap<string, { readonly name: string; readonly color: string }> {
  const map = new Map<string, { readonly name: string; readonly color: string }>();
  for (const sub of subscriptions) map.set(sub.id, { name: sub.name, color: sub.color });
  return map;
}
