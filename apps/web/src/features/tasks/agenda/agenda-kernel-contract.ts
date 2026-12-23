import type {
  CalendarApi,
  DatesSetInfo,
  EventDropInfo,
  EventResizeDoneInfo,
  EventInput,
  EventReceiveInfo,
} from "@fullcalendar/react";
import type { CalendarEventInstance, SupportedLocale, TaskId, TaskRecord } from "@inkade/core";
import type React from "react";
import type { AgendaTimeRangeSelection } from "./agenda-kernel-support.tsx";
import type { AgendaCalendarViewType } from "./agenda-view-config.ts";

/** Kernel contract shared by the engine boundary, the assembly, and navigation. */
export type AgendaKernelEventClick =
  | {
      readonly kind: "task";
      readonly task: TaskRecord;
      /** The clicked event element, for anchoring a lightweight popover. */
      readonly anchorEl: HTMLElement;
    }
  | {
      readonly kind: "task_summary";
      readonly taskId: TaskId;
      readonly title: string;
      readonly anchorEl: HTMLElement;
    }
  | {
      readonly kind: "external";
      readonly instance: CalendarEventInstance;
      readonly subscriptionName: string;
      readonly anchorEl: HTMLElement;
    }
  | {
      readonly kind: "recurrence_preview";
      /** Source recurring task the virtual occurrence belongs to. */
      readonly task: TaskRecord;
      readonly occurrenceDate: string;
      readonly anchorEl: HTMLElement;
    };

export interface AgendaKernelDragState {
  readonly taskId: TaskId;
  readonly taskTitle: string;
}

export interface AgendaCalendarKernelProps {
  readonly events: EventInput[];
  readonly viewType: AgendaCalendarViewType;
  readonly initialDate: string;
  readonly locale: SupportedLocale;
  readonly readonly?: boolean | undefined;
  readonly slotDensity?: string | null | undefined;
  readonly workHoursStart?: string | null | undefined;
  readonly workHoursEnd?: string | null | undefined;
  readonly includeWeekends?: boolean | undefined;
  readonly secondaryTimezone?: string | null | undefined;
  readonly weekStartsOn?: 0 | 1 | undefined;
  /** Explicit pixel height; measured from the container when omitted. */
  readonly height?: number | undefined;
  readonly fallbackHeight?: number | undefined;
  readonly className?: string | undefined;
  /** Left backlog rail; dropping a block inside it clears the schedule. */
  readonly unscheduleDropZoneRef?: React.RefObject<HTMLElement | null> | undefined;
  readonly onDatesSet?: ((info: DatesSetInfo) => void) | undefined;
  readonly onBlankClick?: (() => void) | undefined;
  readonly onSelectTimeRange?: ((selection: AgendaTimeRangeSelection) => void) | undefined;
  readonly onEventClick?: ((info: AgendaKernelEventClick) => void) | undefined;
  readonly onOpenTaskSummary?: ((taskId: TaskId) => void) | undefined;
  readonly onEventDrop?: ((info: EventDropInfo) => void) | undefined;
  readonly onEventResize?: ((info: EventResizeDoneInfo) => void) | undefined;
  readonly onEventReceive?: ((info: EventReceiveInfo) => void) | undefined;
  readonly onDragStateChange?: ((state: AgendaKernelDragState | null) => void) | undefined;
  readonly onUnscheduleByDrop?: ((task: TaskRecord) => void) | undefined;
  readonly onToggleComplete?: ((task: TaskRecord, next: boolean) => void) | undefined;
  readonly onApiReady?: ((api: CalendarApi) => void) | undefined;
}
