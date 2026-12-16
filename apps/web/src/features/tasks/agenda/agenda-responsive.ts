/**
 * Responsive Agenda height policy.
 *
 * Desktop is flex-driven: the calendar measures its own container through
 * `useAgendaKernelHeight`, so it fills the pane exactly. Below `lg` the Agenda lives inside a
 * scrollable page and needs a real pixel height or FullCalendar would collapse to zero.
 */
export const AGENDA_CALENDAR_FALLBACK_HEIGHT = 620;

export const AGENDA_CALENDAR_COMPACT_HEIGHT = 540;

export function resolveAgendaCalendarHeight(
  isLgUp: boolean,
  isMdUp: boolean,
): number | null {
  if (isLgUp) return null;
  return isMdUp ? AGENDA_CALENDAR_FALLBACK_HEIGHT : AGENDA_CALENDAR_COMPACT_HEIGHT;
}
