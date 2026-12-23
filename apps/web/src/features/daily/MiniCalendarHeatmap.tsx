"use client";

import {
  buildDailyActivityGrid,
  WEEK_START_DAYS,
  type DailyActivityCell,
  type DailyHeatmapIntensityLevel,
  type WeekStartDay,
  type WorkspaceSummary,
} from "@inkade/core";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { Button, cn } from "@inkade/ui";
import { ChevronLeftIcon, ChevronRightIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { useUserPreferences } from "../shell/preferences-store.ts";

export type DailyActivityEntry = WorkspaceSummary["dailyActivity"][number];

export interface MiniCalendarHeatmapProps {
  readonly activeDate: string;
  readonly todayDate: string;
  readonly dailyActivity: readonly DailyActivityEntry[];
  readonly onSelectDate: (date: string) => void;
  readonly className?: string | undefined;
  /** Overrides `preferences.layout.weekStartDay` (used by tests and previews). */
  readonly weekStartDay?: WeekStartDay | undefined;
}

const HEATMAP_LEVEL_CLASS: Readonly<Record<DailyHeatmapIntensityLevel, string>> = {
  0: "",
  1: "bg-primary/12 text-foreground",
  2: "bg-primary/18 text-foreground",
  3: "bg-primary/25 text-foreground font-medium",
  4: "bg-primary/42 text-foreground font-semibold",
};

/** `monday` → 1 (ISO), `sunday` → 0 — matches `Date.getUTCDay()` and `buildDailyActivityGrid`. */
export function toWeekStartsOn(weekStartDay: WeekStartDay): 0 | 1 {
  return weekStartDay === WEEK_START_DAYS.byKey.Sunday ? 0 : 1;
}

function parseYearMonth(dateStr: string): { readonly year: number; readonly month: number } {
  const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(dateStr);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]) - 1;
    if (Number.isFinite(year) && Number.isFinite(month) && month >= 0 && month <= 11) {
      return { year, month };
    }
  }
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() };
}

function buildMonthCalendarCells(
  viewYear: number,
  viewMonth: number,
  dailyActivity: readonly DailyActivityEntry[],
  weekStartsOn: 0 | 1,
): ReadonlyArray<
  | { readonly key: string; readonly day: null; readonly cell: null }
  | { readonly key: string; readonly day: number; readonly cell: DailyActivityCell }
> {
  const daysInMonth = new Date(Date.UTC(viewYear, viewMonth + 1, 0)).getUTCDate();
  const monthPrefix = `${viewYear}-${String(viewMonth + 1).padStart(2, "0")}-`;
  const monthEndIso = `${monthPrefix}${String(daysInMonth).padStart(2, "0")}`;
  const grid = buildDailyActivityGrid({
    todayIso: monthEndIso,
    dailyActivity,
    weeksCount: 6,
    weekStartsOn,
  });

  const result: Array<
    | { readonly key: string; readonly day: null; readonly cell: null }
    | { readonly key: string; readonly day: number; readonly cell: DailyActivityCell }
  > = [];
  for (const week of grid.weeks) {
    if (!week.days.some((d) => d.isoDate.startsWith(monthPrefix))) continue;
    for (const dayCell of week.days) {
      if (dayCell.isoDate.startsWith(monthPrefix)) {
        result.push({ key: dayCell.isoDate, day: Number(dayCell.isoDate.slice(8, 10)), cell: dayCell });
      } else {
        result.push({ key: `pad-${dayCell.isoDate}`, day: null, cell: null });
      }
    }
  }
  return result;
}

function MiniCalendarDayGrid({
  weekdayLabels,
  calendarCells,
  activeDate,
  todayDate,
  onSelectDate,
}: {
  readonly weekdayLabels: readonly string[];
  readonly calendarCells: ReturnType<typeof buildMonthCalendarCells>;
  readonly activeDate: string;
  readonly todayDate: string;
  readonly onSelectDate: (date: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="grid grid-cols-7 gap-1 text-center">
      {weekdayLabels.map((label, idx) => (
        <span className="pb-0.5 text-[11px] font-medium text-muted-foreground" key={`${label}-${idx}`}>
          {label}
        </span>
      ))}

      {calendarCells.map((slot) => {
        if (slot.day === null || !slot.cell) return <span className="h-7" key={slot.key} />;
        const { isoDate, count, openTaskCount, level } = slot.cell;
        const isSelected = isoDate === activeDate;
        const isToday = isoDate === todayDate;
        return (
          <button
            className={cn(
              "relative inline-flex h-7 w-full cursor-pointer items-center justify-center rounded-md text-xs tabular-nums transition-colors hover:bg-accent",
              HEATMAP_LEVEL_CLASS[level],
              isToday && !isSelected && "border border-foreground/30 font-medium text-foreground",
              isSelected && "bg-foreground text-background font-medium hover:bg-foreground/90",
            )}
            key={slot.key}
            onClick={() => onSelectDate(isoDate)}
            title={t("daily.heatmapDayTooltip", { date: isoDate, nodes: count, open: openTaskCount })}
            type="button"
          >
            <span>{slot.day}</span>
            {openTaskCount > 0 && (
              <span
                aria-hidden="true"
                className={cn(
                  "absolute right-1 bottom-0.5 size-1.5 rounded-full",
                  isSelected ? "bg-background" : "bg-warning",
                )}
              />
            )}
          </button>
        );
      })}
    </div>
  );
}

export function MiniCalendarHeatmap({
  activeDate,
  todayDate,
  dailyActivity,
  onSelectDate,
  className,
  weekStartDay: weekStartDayProp,
}: MiniCalendarHeatmapProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const { preferences } = useUserPreferences();
  const weekStartDay = weekStartDayProp ?? preferences.layout.weekStartDay;
  const weekStartsOn = toWeekStartsOn(weekStartDay);

  const initial = parseYearMonth(activeDate);
  const [viewYmState, setViewYmState] = useState(() => ({
    forDate: activeDate,
    year: initial.year,
    month: initial.month,
  }));
  const viewYear = viewYmState.forDate === activeDate ? viewYmState.year : initial.year;
  const viewMonth = viewYmState.forDate === activeDate ? viewYmState.month : initial.month;

  const monthLabel = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, { year: "numeric", month: "long", timeZone: "UTC" }).format(
        new Date(Date.UTC(viewYear, viewMonth, 1)),
      ),
    [locale, viewMonth, viewYear],
  );
  const weekdayLabels = useMemo(() => {
    const fmt = new Intl.DateTimeFormat(locale, { weekday: "narrow", timeZone: "UTC" });
    // 2024-01-01 is a Monday: offset `−1` realigns column 0 onto the configured first weekday.
    return Array.from({ length: 7 }, (_, i) =>
      fmt.format(new Date(Date.UTC(2024, 0, 1 + ((weekStartsOn + i + 6) % 7)))),
    );
  }, [locale, weekStartsOn]);
  const calendarCells = useMemo(
    () => buildMonthCalendarCells(viewYear, viewMonth, dailyActivity, weekStartsOn),
    [dailyActivity, viewMonth, viewYear, weekStartsOn],
  );

  const shiftMonth = (delta: number): void => {
    const next = new Date(Date.UTC(viewYear, viewMonth + delta, 1));
    setViewYmState({ forDate: activeDate, year: next.getUTCFullYear(), month: next.getUTCMonth() });
  };

  return (
    <div className={cn("flex w-full flex-col gap-2.5", className)}>
      <div className="flex items-center justify-between gap-1">
        <span className="text-xs font-semibold text-foreground">{monthLabel}</span>
        <div className="flex items-center gap-0.5">
          <Button aria-label={t("daily.prevMonth")} onClick={() => shiftMonth(-1)} size="icon-xs" variant="ghost">
            <ChevronLeftIcon className="size-3.5" />
          </Button>
          <Button onClick={() => onSelectDate(todayDate)} size="xs" variant="ghost">
            {t("daily.todayButton")}
          </Button>
          <Button aria-label={t("daily.nextMonth")} onClick={() => shiftMonth(1)} size="icon-xs" variant="ghost">
            <ChevronRightIcon className="size-3.5" />
          </Button>
        </div>
      </div>

      <MiniCalendarDayGrid
        activeDate={activeDate}
        calendarCells={calendarCells}
        onSelectDate={onSelectDate}
        todayDate={todayDate}
        weekdayLabels={weekdayLabels}
      />

      <div className="flex items-center justify-between pt-0.5 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span className="size-1.5 rounded-full bg-warning" />
          <span>{t("daily.heatmapHasOpenTodos")}</span>
        </span>
        <span className="inline-flex items-center gap-1">
          <span>{t("daily.heatmapLegendLess")}</span>
          <span className="size-2.5 rounded-[2.5px] border border-border bg-background" />
          <span className="size-2.5 rounded-[2.5px] bg-primary/15" />
          <span className="size-2.5 rounded-[2.5px] bg-primary/28" />
          <span className="size-2.5 rounded-[2.5px] bg-primary/42" />
          <span>{t("daily.heatmapLegendMore")}</span>
        </span>
      </div>
    </div>
  );
}
