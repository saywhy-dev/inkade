import {
  formatLocalIsoDate,
  parseIsoToLocalCalendarDate,
  shiftLocalCalendarDate,
} from "@inkade/core";

export interface DailyStripDay {
  readonly isoDate: string;
  readonly dayOfMonth: number;
  readonly weekdayIndex: number;
  readonly isSelected: boolean;
  readonly isToday: boolean;
}

export interface DailyCalendarCell {
  readonly isoDate: string;
  readonly dayOfMonth: number;
  readonly inCurrentMonth: boolean;
  readonly isSelected: boolean;
  readonly isToday: boolean;
}

export interface DailyTaskDateBadge {
  readonly text: string;
  readonly tone: "todayFlag" | "muted";
}

const ZH_WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;
const EN_WEEKDAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const EN_MONTHS_SHORT = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;
const EN_MONTHS_LONG = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;

function isZhLocale(locale: string): boolean {
  return locale.trim().toLowerCase().startsWith("zh");
}

/** Builds a 7-day horizontal date strip centered on `selectedIsoDate` (offsets `-3..+3`). */
export function buildSevenDayStrip(
  selectedIsoDate: string,
  todayIsoDate: string,
): readonly DailyStripDay[] {
  const centerDate = parseIsoToLocalCalendarDate(selectedIsoDate);
  const normalizedSelected = formatLocalIsoDate(centerDate);
  const days: DailyStripDay[] = [];

  for (let offset = -3; offset <= 3; offset += 1) {
    const date = shiftLocalCalendarDate(centerDate, offset);
    const isoDate = formatLocalIsoDate(date);
    days.push({
      isoDate,
      dayOfMonth: date.getDate(),
      weekdayIndex: date.getDay(),
      isSelected: isoDate === normalizedSelected,
      isToday: isoDate === todayIsoDate,
    });
  }
  return days;
}

/** Shifts `(year, monthIndex0)` cleanly across year boundaries. */
export function shiftCalendarMonth(
  year: number,
  monthIndex0: number,
  deltaMonths: number,
): { readonly year: number; readonly monthIndex0: number } {
  const shifted = new Date(year, monthIndex0 + deltaMonths, 1);
  return { year: shifted.getFullYear(), monthIndex0: shifted.getMonth() };
}

/** Builds an exact-row (28, 35, or 42-cell) Sunday-first month calendar grid. */
export function buildMonthCalendarGrid(
  year: number,
  monthIndex0: number,
  selectedIsoDate: string,
  todayIsoDate: string,
): readonly DailyCalendarCell[] {
  const firstOfMonth = new Date(year, monthIndex0, 1);
  const startOffset = firstOfMonth.getDay();
  const daysInMonth = new Date(year, monthIndex0 + 1, 0).getDate();
  const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;
  const gridStart = new Date(year, monthIndex0, 1 - startOffset);
  const cells: DailyCalendarCell[] = [];

  for (let index = 0; index < totalCells; index += 1) {
    const date = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + index);
    const isoDate = formatLocalIsoDate(date);
    cells.push({
      isoDate,
      dayOfMonth: date.getDate(),
      inCurrentMonth: date.getMonth() === monthIndex0 && date.getFullYear() === year,
      isSelected: isoDate === selectedIsoDate,
      isToday: isoDate === todayIsoDate,
    });
  }
  return cells;
}

/** Formats an ISO calendar date (`YYYY-MM-DD`) into a concise localized header title. */
export function formatDailyHeaderDate(isoDate: string, locale: string): string {
  const date = parseIsoToLocalCalendarDate(isoDate);
  if (isZhLocale(locale)) {
    const weekday = ZH_WEEKDAYS[date.getDay()] ?? ZH_WEEKDAYS[0];
    return `${date.getMonth() + 1}月${date.getDate()}日 · ${weekday}`;
  }
  const fallbackMonth = EN_MONTHS_SHORT[date.getMonth()] ?? EN_MONTHS_SHORT[0];
  const fallbackWeekday = EN_WEEKDAYS_SHORT[date.getDay()] ?? EN_WEEKDAYS_SHORT[0];
  return `${fallbackMonth} ${date.getDate()} · ${fallbackWeekday}`;
}

/** Formats a localized weekday header (`周日..周六` for `zh*`, `Sun..Sat` for `en*`). */
export function formatWeekdayShort(weekdayIndex: number, locale: string): string {
  const safeIndex = ((weekdayIndex % 7) + 7) % 7;
  return isZhLocale(locale)
    ? (ZH_WEEKDAYS[safeIndex] ?? ZH_WEEKDAYS[0])
    : (EN_WEEKDAYS_SHORT[safeIndex] ?? EN_WEEKDAYS_SHORT[0]);
}

/** Formats `(year, monthIndex0)` for the month picker header deterministically. */
export function formatMonthYearLabel(year: number, monthIndex0: number, locale: string): string {
  const safeMonth0 = ((monthIndex0 % 12) + 12) % 12;
  if (isZhLocale(locale)) return `${year}年${safeMonth0 + 1}月`;
  return `${EN_MONTHS_LONG[safeMonth0] ?? EN_MONTHS_LONG[0]} ${year}`;
}

/** Formats an ISO date (`YYYY-MM-DD`) into a short localized month-day string (`12月5日` / `Dec 5`). */
export function formatShortCalendarDate(isoDate: string, locale: string): string {
  const date = parseIsoToLocalCalendarDate(isoDate);
  if (isZhLocale(locale)) return `${date.getMonth() + 1}月${date.getDate()}日`;
  const month = EN_MONTHS_SHORT[date.getMonth()] ?? EN_MONTHS_SHORT[0];
  return `${month} ${date.getDate()}`;
}

/** Resolves the Things 3 bare right-aligned task date text (`今日`, overdue, `明天`, or short date). */
export function resolveDailyTaskDateBadge(input: {
  readonly dueDate?: string | null | undefined;
  readonly scheduledDate?: string | null | undefined;
  readonly todayDate: string;
  readonly isChecked: boolean;
  readonly locale: string;
  readonly labels: {
    readonly today: string;
    readonly yesterday: string;
    readonly tomorrow: string;
  };
}): DailyTaskDateBadge | null {
  if (input.isChecked) return null;
  const taskDate = input.dueDate ?? input.scheduledDate ?? null;
  if (!taskDate) return null;

  const todayRef = parseIsoToLocalCalendarDate(input.todayDate);
  const yesterdayIso = formatLocalIsoDate(shiftLocalCalendarDate(todayRef, -1));
  const tomorrowIso = formatLocalIsoDate(shiftLocalCalendarDate(todayRef, 1));

  if (taskDate < input.todayDate) {
    return {
      text:
        taskDate === yesterdayIso
          ? input.labels.yesterday
          : formatShortCalendarDate(taskDate, input.locale),
      tone: "todayFlag",
    };
  }
  if (taskDate === input.todayDate) return { text: input.labels.today, tone: "todayFlag" };
  if (taskDate === tomorrowIso) return { text: input.labels.tomorrow, tone: "muted" };
  return { text: formatShortCalendarDate(taskDate, input.locale), tone: "muted" };
}
