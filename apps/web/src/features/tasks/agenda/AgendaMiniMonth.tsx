import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn } from "@inkade/ui";
import { ChevronLeftIcon, ChevronRightIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";
import { formatLocalIsoDate, type SupportedLocale } from "@inkade/core";
import { shiftDailyDate } from "../../shell/dates.ts";

const MINI_MONTH_CELLS = 42;

export interface AgendaMiniMonthDay {
  readonly date: string;
  readonly dayOfMonth: number;
  readonly inMonth: boolean;
  readonly isToday: boolean;
  readonly isSelected: boolean;
  readonly inActiveRange: boolean;
  readonly busy: boolean;
}

function toLocalDate(ymd: string): Date {
  const [year, month, day] = ymd.split("-").map((part) => Number.parseInt(part, 10));
  return new Date(year ?? 2026, (month ?? 1) - 1, day ?? 1, 12, 0, 0, 0);
}

/** First day of the month `delta` months away from `anchorDate`. */
export function shiftAgendaMonth(anchorDate: string, delta: number): string {
  const base = toLocalDate(anchorDate.slice(0, 10));
  const shifted = new Date(base.getFullYear(), base.getMonth() + delta, 1, 12, 0, 0, 0);
  return formatLocalIsoDate(shifted);
}

export interface BuildAgendaMiniMonthOptions {
  readonly monthAnchor: string;
  readonly todayDate: string;
  readonly activeDate: string;
  readonly rangeStart: string;
  readonly rangeEnd: string;
  readonly busyDates: ReadonlySet<string>;
  readonly weekStartsOn: 0 | 1;
}

/** Six-week mini-month grid (leading/trailing days included) with busy + active-range flags. */
export function buildAgendaMiniMonth(
  options: BuildAgendaMiniMonthOptions,
): readonly (readonly AgendaMiniMonthDay[])[] {
  const anchor = toLocalDate(options.monthAnchor.slice(0, 10));
  const firstOfMonth = new Date(anchor.getFullYear(), anchor.getMonth(), 1, 12, 0, 0, 0);
  const offset = (firstOfMonth.getDay() - options.weekStartsOn + 7) % 7;
  const gridStart = shiftDailyDate(formatLocalIsoDate(firstOfMonth), -offset);
  const weeks: AgendaMiniMonthDay[][] = [];
  let cursor = gridStart;
  for (let cell = 0; cell < MINI_MONTH_CELLS; cell += 1) {
    const parsed = toLocalDate(cursor);
    const day: AgendaMiniMonthDay = {
      date: cursor,
      dayOfMonth: parsed.getDate(),
      inMonth: parsed.getMonth() === firstOfMonth.getMonth(),
      isToday: cursor === options.todayDate,
      isSelected: cursor === options.activeDate,
      inActiveRange: cursor >= options.rangeStart && cursor <= options.rangeEnd,
      busy: options.busyDates.has(cursor),
    };
    if (cell % 7 === 0) weeks.push([]);
    weeks[weeks.length - 1]?.push(day);
    cursor = shiftDailyDate(cursor, 1);
  }
  return weeks;
}

/** Localized narrow weekday labels in the configured first-day-of-week order. */
export function resolveAgendaWeekdayLabels(
  locale: SupportedLocale,
  weekStartsOn: 0 | 1,
): readonly string[] {
  const formatter = new Intl.DateTimeFormat(locale, { weekday: "narrow" });
  // 2024-01-01 is a Monday; index forward from Sunday so both week starts are covered.
  return Array.from({ length: 7 }, (_, index) => {
    const dayIndex = (index + weekStartsOn) % 7;
    return formatter.format(new Date(2024, 0, 7 + dayIndex, 12));
  });
}

export interface AgendaMiniMonthProps {
  readonly monthAnchor: string;
  readonly activeDate: string;
  readonly todayDate: string;
  readonly rangeStart: string;
  readonly rangeEnd: string;
  readonly busyDates: ReadonlySet<string>;
  readonly locale: SupportedLocale;
  readonly weekStartsOn: 0 | 1;
  readonly onSelectDate: (date: string) => void;
  readonly onMonthChange: (nextMonthAnchor: string) => void;
}

export function AgendaMiniMonth({
  monthAnchor,
  activeDate,
  todayDate,
  rangeStart,
  rangeEnd,
  busyDates,
  locale,
  weekStartsOn,
  onSelectDate,
  onMonthChange,
}: AgendaMiniMonthProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const resolvedMonth = monthAnchor;
  const weeks = useMemo(
    () =>
      buildAgendaMiniMonth({
        monthAnchor: resolvedMonth,
        todayDate,
        activeDate,
        rangeStart,
        rangeEnd,
        busyDates,
        weekStartsOn,
      }),
    [activeDate, busyDates, rangeEnd, rangeStart, resolvedMonth, todayDate, weekStartsOn],
  );
  const weekdays = useMemo(
    () => resolveAgendaWeekdayLabels(locale, weekStartsOn),
    [locale, weekStartsOn],
  );
  const dayLabelFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { year: "numeric", month: "long", day: "numeric" }),
    [locale],
  );
  const monthLabel = useMemo(() => {
    const anchor = toLocalDate(resolvedMonth);
    return new Intl.DateTimeFormat(locale, { year: "numeric", month: "long" }).format(anchor);
  }, [locale, resolvedMonth]);

  const stepMonth = (delta: number): void => {
    onMonthChange(shiftAgendaMonth(resolvedMonth, delta));
  };

  return (
    <section className="flex shrink-0 flex-col gap-1 px-2.5 py-2" data-testid="agenda-mini-month">
      <div className="flex items-center justify-between gap-1">
        <span className="truncate text-[11px] font-semibold text-foreground">{monthLabel}</span>
        <div className="flex shrink-0 items-center">
          <Button
            aria-label={t("tasks.agendaPrevMonth")}
            onClick={() => stepMonth(-1)}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <ChevronLeftIcon />
          </Button>
          <Button
            aria-label={t("tasks.agendaNextMonth")}
            onClick={() => stepMonth(1)}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <ChevronRightIcon />
          </Button>
        </div>
      </div>
      <div className="grid grid-cols-7 gap-px text-center text-[11px] text-muted-foreground">
        {weekdays.map((label, index) => (
          <span key={`${label}-${index}`}>{label}</span>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-px">
        {weeks.flat().map((day) => (
          <button
            aria-current={day.isToday ? "date" : undefined}
            aria-label={dayLabelFormatter.format(toLocalDate(day.date))}
            className={cn(
              "relative flex h-6 items-center justify-center rounded-[var(--radius-sm)] text-[11px] tabular-nums transition-colors duration-[var(--duration-micro)]",
              // Out-of-month days stay at full muted-foreground: any opacity drops 11px text
              // below WCAG AA (verified by the a11y-contrast gate).
              day.inMonth ? "text-foreground" : "bg-muted/25 text-muted-foreground",
              day.inActiveRange && day.inMonth
                ? "bg-primary/10 hover:bg-primary/18"
                : "hover:bg-muted/60",
              day.isSelected && "bg-primary/20 font-semibold text-primary hover:bg-primary/25",
              day.isToday && "ring-1 ring-primary/60 font-semibold",
            )}
            data-agenda-mini-day={day.date}
            data-agenda-mini-in-range={day.inActiveRange ? "true" : "false"}
            data-agenda-mini-in-month={day.inMonth ? "true" : "false"}
            data-busy={day.busy ? "true" : "false"}
            key={day.date}
            onClick={() => onSelectDate(day.date)}
            type="button"
          >
            {day.dayOfMonth}
            {day.busy ? (
              <span
                aria-hidden="true"
                className="absolute bottom-0.5 size-1 rounded-full bg-primary"
                data-agenda-mini-busy-dot=""
              />
            ) : null}
          </button>
        ))}
      </div>
    </section>
  );
}
