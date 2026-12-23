import type {
  DateClickInfo,
  DateSelectInfo,
  EventDisplayInfo,
  EventDragStartInfo,
  SlotHeaderInfo,
} from "@fullcalendar/react";
import {
  formatLocalIsoDate,
  type CalendarEventInstance,
  type TaskId,
  type TaskRecord,
} from "@inkade/core";
import type React from "react";
import { useEffect, useState } from "react";
import { AGENDA_CONFIG, clampAgendaDurationMin } from "../../shared/task-presenters.ts";
import { shiftDailyDate } from "../../shell/dates.ts";
import type { AgendaProjectionTask } from "./agenda-event-projection.ts";
import {
  AgendaEventCard,
  resolveAgendaEventCardModel,
  type AgendaEventCardModel,
} from "./AgendaEventCard.tsx";
import {
  computeAgendaDurationMin,
  formatAgendaClockMinutes,
  formatAgendaHourInTimeZone,
  getAgendaMinutesOfDay,
} from "./agenda-view-config.ts";

/** Minimum pointer travel (px) before dragging blank grid space opens creation (D5). */
export const AGENDA_SELECT_MIN_DISTANCE_PX = 10;

/** Maximum interval (ms) between two blank clicks in the same cell to count as double-click. */
export const AGENDA_DOUBLE_CLICK_WINDOW_MS = 400;

/** Viewport-space anchor handed to the anchored task composer / quick-edit popover. */
interface AgendaAnchorRect {
  readonly top: number;
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface AgendaTimeRangeSelection {
  readonly scheduledDate: string;
  readonly scheduledEndDate?: string | null | undefined;
  readonly scheduledStartMin: number;
  readonly durationMin: number;
  readonly allDay: boolean;
  readonly start: Date;
  readonly end: Date;
  readonly anchorRect: AgendaAnchorRect;
}

function rectFromClientPoint(clientX: number, clientY: number): AgendaAnchorRect {
  return { top: clientY, left: clientX, right: clientX, bottom: clientY, width: 0, height: 0 };
}

export interface ClientPointRect {
  readonly top: number;
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
}

/** Hit test used by "drop the block back on the backlog rail to unschedule". */
export function isClientPointInsideRect(
  clientX: number,
  clientY: number,
  rect: ClientPointRect | null | undefined,
): boolean {
  if (!rect) return false;
  return clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
}

export interface AgendaBlankClickState {
  readonly key: string;
  readonly time: number;
}

/**
 * Classifies a blank-grid click under D5 anti-misclick rules: a single click only dismisses open
 * popovers/selection, while a second click in the same cell within `windowMs` triggers creation.
 */
export function resolveAgendaBlankClickAction(options: {
  readonly previous: AgendaBlankClickState | null;
  readonly key: string;
  readonly now: number;
  readonly readonly: boolean;
  readonly windowMs?: number | undefined;
}): {
  readonly action: "dismiss" | "create";
  readonly nextState: AgendaBlankClickState | null;
} {
  const windowMs = options.windowMs ?? AGENDA_DOUBLE_CLICK_WINDOW_MS;
  if (
    !options.readonly &&
    options.previous &&
    options.previous.key === options.key &&
    options.now - options.previous.time <= windowMs
  ) {
    return { action: "create", nextState: null };
  }
  return { action: "dismiss", nextState: { key: options.key, time: options.now } };
}

function buildAgendaSelectionPayload(options: {
  readonly start: Date;
  readonly end: Date;
  readonly allDay: boolean;
  readonly clientX: number;
  readonly clientY: number;
  readonly containerRect?: ClientPointRect | null | undefined;
}): AgendaTimeRangeSelection {
  const { start, end, allDay, clientX, clientY, containerRect } = options;
  const anchorRect: AgendaAnchorRect =
    clientX === 0 && clientY === 0 && containerRect
      ? {
          top: containerRect.top,
          left: containerRect.left,
          right: containerRect.right,
          bottom: containerRect.bottom,
          width: containerRect.right - containerRect.left,
          height: containerRect.bottom - containerRect.top,
        }
      : rectFromClientPoint(clientX, clientY);
  const scheduledDate = formatLocalIsoDate(start);
  let scheduledEndDate: string | null = null;
  if (allDay) {
    // FullCalendar sets all-day `end` exclusively at 00:00 of the day after the last selected cell.
    const isMidnightExclusiveEnd =
      end.getHours() === 0 &&
      end.getMinutes() === 0 &&
      end.getSeconds() === 0 &&
      end.getMilliseconds() === 0;
    const inclusiveEnd = isMidnightExclusiveEnd
      ? shiftDailyDate(formatLocalIsoDate(end), -1)
      : formatLocalIsoDate(end);
    if (inclusiveEnd > scheduledDate) scheduledEndDate = inclusiveEnd;
  }
  return {
    scheduledDate,
    scheduledEndDate,
    scheduledStartMin: allDay ? 0 : getAgendaMinutesOfDay(start),
    durationMin: allDay
      ? clampAgendaDurationMin(AGENDA_CONFIG.defaultDurationMin)
      : computeAgendaDurationMin(start, end),
    allDay,
    start,
    end,
    anchorRect,
  };
}

/**
 * Maps a FullCalendar `select` (click or drag on empty grid space) onto the
 * composer's schedule patch, with the pointer position as the popover anchor.
 */
export function resolveAgendaSelection(
  info: DateSelectInfo,
  containerRect?: ClientPointRect | null,
): AgendaTimeRangeSelection {
  return buildAgendaSelectionPayload({
    start: info.start,
    end: info.end,
    allDay: info.allDay,
    clientX: info.jsEvent ? info.jsEvent.clientX : 0,
    clientY: info.jsEvent ? info.jsEvent.clientY : 0,
    containerRect,
  });
}

/**
 * Maps a double-click on an empty cell onto the same selection payload as a drag-to-create,
 * defaulting to one day for all-day cells or the configured default block for timed slots.
 */
export function resolveAgendaDateClickSelection(
  info: DateClickInfo,
  containerRect?: ClientPointRect | null,
): AgendaTimeRangeSelection {
  const start = info.allDay
    ? new Date(info.date.getFullYear(), info.date.getMonth(), info.date.getDate(), 0, 0, 0, 0)
    : info.date;
  const end = info.allDay
    ? new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1, 0, 0, 0, 0)
    : new Date(start.getTime() + AGENDA_CONFIG.defaultDurationMin * 60_000);
  const clientX =
    "clientX" in info.jsEvent && typeof info.jsEvent.clientX === "number" ? info.jsEvent.clientX : 0;
  const clientY =
    "clientY" in info.jsEvent && typeof info.jsEvent.clientY === "number" ? info.jsEvent.clientY : 0;
  return buildAgendaSelectionPayload({
    start,
    end,
    allDay: info.allDay,
    clientX,
    clientY,
    containerRect,
  });
}

/** Human time-range label for the drag selection (`14:00 – 15:30`). */
export function formatAgendaSelectionLabel(selection: AgendaTimeRangeSelection): string {
  if (selection.allDay) return "";
  const endMin = selection.scheduledStartMin + selection.durationMin;
  return `${formatAgendaClockMinutes(selection.scheduledStartMin)} – ${formatAgendaClockMinutes(endMin)}`;
}

export interface AgendaDayHeaderContentProps {
  readonly monthText?: string | undefined;
  readonly dayNumberText?: string | undefined;
  readonly weekdayText?: string | undefined;
  readonly text: string;
}

/** Compact `Wednesday 11` day header instead of the stock verbose text. */
export function renderAgendaDayHeaderContent(info: AgendaDayHeaderContentProps): React.ReactElement {
  const datePart =
    info.monthText && info.dayNumberText ? `${info.monthText}${info.dayNumberText}` : info.dayNumberText;
  if (!info.weekdayText) return <span>{info.text}</span>;
  return (
    <span className="inline-flex items-center gap-1.5 font-medium tabular-nums">
      <span>{info.weekdayText}</span>
      {datePart ? <span className="text-muted-foreground">{datePart}</span> : null}
    </span>
  );
}

export interface AgendaSlotHeaderOptions {
  readonly secondaryTimeZone?: string | null | undefined;
  readonly secondaryTitle?: string | undefined;
}

/**
 * Time-axis label: the local hour, plus the secondary-zone hour when the user
 * configured one. Both are tabular so the axis never jitters.
 */
export function renderAgendaSlotHeaderContent(
  info: SlotHeaderInfo,
  options: AgendaSlotHeaderOptions = {},
): React.ReactNode {
  if (!info.isTime) return info.text;
  const timeZone = options.secondaryTimeZone ?? null;
  const secondary = timeZone ? formatAgendaHourInTimeZone(info.date, timeZone) : null;
  if (!secondary) return info.text ? <span className="inkade-fc-slot-header-hour">{info.text}</span> : info.text;
  return (
    <span className="inkade-fc-slot-header-label">
      <span className="inkade-fc-slot-header-hour">{info.text}</span>
      <span className="inkade-fc-slot-header-secondary" {...(options.secondaryTitle ? { title: options.secondaryTitle } : {})}>
        {secondary}
      </span>
    </span>
  );
}

/** Floating clock pill attached to the semantic-red now indicator. */
export function renderAgendaNowIndicatorPill(): React.ReactElement {
  const now = new Date();
  return <span className="inkade-fc-now-pill">{formatAgendaClockMinutes(getAgendaMinutesOfDay(now))}</span>;
}

export interface AgendaEventContentOptions {
  readonly readonly: boolean;
  readonly onToggleComplete?: ((task: TaskRecord, next: boolean) => void) | undefined;
}

/** `eventContent` adapter: FullCalendar render props → Inkade event card. */
export function renderAgendaEventCardContent(
  info: EventDisplayInfo,
  options: AgendaEventContentOptions,
): React.ReactElement {
  const model: AgendaEventCardModel = resolveAgendaEventCardModel(info);
  const task = (info.event.extendedProps as { readonly task?: TaskRecord | undefined }).task;
  const onToggleComplete =
    task && options.onToggleComplete
      ? (next: boolean): void => options.onToggleComplete?.(task, next)
      : undefined;
  return <AgendaEventCard model={model} onToggleComplete={onToggleComplete} readonly={options.readonly} />;
}

/**
 * Screen-reader reachability repair: FullCalendar's scroll containers are not
 * focusable by default, which leaves keyboard users unable to scroll the grid.
 * Only scrollable elements without their own focusable child are patched.
 */
export function ensureAgendaScrollersFocusable(container: HTMLElement | null): void {
  if (!container || !container.isConnected) return;
  for (const el of container.querySelectorAll<HTMLElement>("div")) {
    const style = window.getComputedStyle(el);
    const scrollable =
      ((style.overflowY === "auto" || style.overflowY === "scroll") &&
        el.scrollHeight > el.clientHeight) ||
      ((style.overflowX === "auto" || style.overflowX === "scroll") &&
        el.scrollWidth > el.clientWidth);
    if (!scrollable) continue;
    const hasFocusableChild = el.querySelector(
      'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    if (el.tabIndex >= 0 || hasFocusableChild) continue;
    const cell = el.querySelector<HTMLElement>('[role="cell"], [role="gridcell"], td, th');
    if (cell) cell.tabIndex = 0;
    else el.tabIndex = 0;
  }
}

function measureAgendaContainerHeight(container: HTMLElement, minHeight: number): number | null {
  const computed = window.getComputedStyle(container);
  const paddingY =
    (Number.parseFloat(computed.paddingTop) || 0) + (Number.parseFloat(computed.paddingBottom) || 0);
  const inner = Math.floor(container.clientHeight - paddingY);
  return inner > 0 ? Math.max(minHeight, inner) : null;
}

/**
 * Stable grid height: measures the container once and re-measures on every
 * `ResizeObserver` tick, falling back to `fallbackHeight` before first paint so
 * the calendar never mounts with a zero height.
 */
export function useAgendaKernelHeight(
  containerRef: React.RefObject<HTMLDivElement | null>,
  fallbackHeight: number,
  minHeight: number = 420,
): number {
  const [height, setHeight] = useState(fallbackHeight);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const sync = (): void => {
      const next = measureAgendaContainerHeight(container, minHeight) ?? fallbackHeight;
      setHeight((prev) => (prev === next ? prev : next));
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => sync());
    observer.observe(container);
    return () => observer.disconnect();
  }, [containerRef, fallbackHeight, minHeight]);

  return height;
}

export interface AgendaKernelExtendedProps {
  readonly kind?: "task" | "task_summary" | "external" | "task_recurrence_preview" | undefined;
  readonly task?: TaskRecord | null | undefined;
  readonly taskId?: TaskId | undefined;
  readonly projection?: AgendaProjectionTask | undefined;
  readonly instance?: CalendarEventInstance | undefined;
  readonly subscriptionName?: string | undefined;
  readonly occurrenceDate?: string | undefined;
}

export function readAgendaExtendedProps(event: {
  readonly extendedProps: AgendaKernelExtendedProps;
}): AgendaKernelExtendedProps {
  return event.extendedProps;
}

/** The dragged block is a real task; virtual recurrence previews never drag. */
export function readAgendaDraggedTask(info: EventDragStartInfo): TaskRecord | null {
  const extended = readAgendaExtendedProps(info.event);
  return extended.kind === "task" && extended.task ? extended.task : null;
}
