import { WEEK_START_DAYS, type WeekStartDay } from "@inkade/core";
import { CheckCircleIcon, CircleDashedIcon } from "@inkade/ui/icons";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, SegmentedControl, SegmentedControlItem, StatusDot } from "@inkade/ui";
import type React from "react";
import { useMemo } from "react";
import { formatTimestamp, shiftDailyDate } from "../shell/dates.ts";
import { useUserPreferences } from "../shell/preferences-store.ts";

export interface DailyInlineWeekStripProps {
  readonly activeDate: string;
  readonly todayStr: string;
  readonly onSelectDate: (dateStr: string) => void;
  readonly reviewedAt?: string | null | undefined;
  readonly reviewedPending?: boolean | undefined;
  readonly onToggleReviewed?: (() => void) | undefined;
  /** Overrides `preferences.layout.weekStartDay` (used by tests and previews). */
  readonly weekStartDay?: WeekStartDay | undefined;
}

/**
 * Day offsets for the natural week that contains `activeDate`, aligned to the configured first
 * day of week (Monday → Mon…Sun, Sunday → Sun…Sat).
 */
function buildWeekStripOffsets(activeDate: string, weekStartDay: WeekStartDay): readonly number[] {
  const firstDayIndex = weekStartDay === WEEK_START_DAYS.byKey.Sunday ? 0 : 1;
  const parsed = new Date(`${activeDate}T12:00:00`);
  const weekday = Number.isNaN(parsed.getTime()) ? firstDayIndex : parsed.getDay();
  const offsetFromWeekStart = (weekday - firstDayIndex + 7) % 7;
  return Array.from({ length: 7 }, (_, index) => index - offsetFromWeekStart);
}

interface WeekStripDay {
  readonly dateStr: string;
  readonly weekday: string;
  readonly dayNumber: string;
  readonly isToday: boolean;
  readonly isActive: boolean;
}

function WeekStripDayButton({
  day,
  onSelectDate,
}: {
  readonly day: WeekStripDay;
  readonly onSelectDate: (dateStr: string) => void;
}): React.ReactElement {
  return (
    <SegmentedControlItem
      aria-current={day.isActive ? "date" : undefined}
      className="h-auto flex-col gap-0.5 py-1 sm:h-auto"
      data-date={day.dateStr}
      onClick={() => onSelectDate(day.dateStr)}
      pressed={day.isActive}
    >
      <span className="text-[11px] leading-none whitespace-nowrap">{day.weekday}</span>
      <span className="relative font-mono text-xs leading-none tabular-nums">
        {day.dayNumber}
        {day.isToday && (
          <StatusDot
            className={cn("absolute top-0 right-0 translate-x-1/2 -translate-y-1/2", !day.isActive && "opacity-70")}
            size="xs"
            tone="primary"
          />
        )}
      </span>
    </SegmentedControlItem>
  );
}

/**
 * 7-day quick date strip rendered inside the Daily paper body (preserving the V8 <=48px topbar invariant).
 */
export function DailyInlineWeekStrip({
  activeDate,
  todayStr,
  onSelectDate,
  reviewedAt,
  reviewedPending = false,
  onToggleReviewed,
  weekStartDay: weekStartDayProp,
}: DailyInlineWeekStripProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const { preferences } = useUserPreferences();
  const weekStartDay = weekStartDayProp ?? preferences.layout.weekStartDay;

  const weekdayFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { weekday: "short" }),
    [locale],
  );

  const days = useMemo(() => {
    return buildWeekStripOffsets(activeDate, weekStartDay).map((offset) => {
      const dateStr = shiftDailyDate(activeDate, offset);
      const parsed = new Date(`${dateStr}T12:00:00`);
      const weekday = Number.isNaN(parsed.getTime()) ? "" : weekdayFormatter.format(parsed);
      const dayNumber = dateStr.slice(8, 10);
      return {
        dateStr,
        weekday,
        dayNumber,
        isToday: dateStr === todayStr,
        isActive: dateStr === activeDate,
      };
    });
  }, [activeDate, todayStr, weekdayFormatter, weekStartDay]);

  return (
    <nav
      aria-label={t("daily.weekStripAria")}
      className="flex shrink-0 flex-col gap-1.5"
      data-testid="daily-inline-date-strip"
      data-week-start={weekStartDay}
    >
      <SegmentedControl aria-label={t("daily.weekStripAria")} className="grid w-full grid-cols-7 p-1" size="sm">
        {days.map((day) => (
          <WeekStripDayButton day={day} key={day.dateStr} onSelectDate={onSelectDate} />
        ))}
      </SegmentedControl>
      {activeDate !== todayStr || onToggleReviewed ? (
        <div className="flex items-center justify-between gap-2">
          {activeDate !== todayStr ? (
            <Button
              className="shrink-0"
              data-testid="daily-inline-today-jump"
              onClick={() => onSelectDate(todayStr)}
              size="xs"
              type="button"
              variant="outline"
            >
              {t("daily.jumpToToday")}
            </Button>
          ) : (
            <span aria-hidden="true" />
          )}
          {onToggleReviewed && (
            <Button
              aria-pressed={Boolean(reviewedAt)}
              className="ml-auto shrink-0"
              data-testid="daily-reviewed-toggle"
              disabled={reviewedPending}
              onClick={onToggleReviewed}
              size="xs"
              title={
                reviewedAt
                  ? t("daily.reviewedAtTooltip", {
                      time: formatTimestamp(reviewedAt, { variant: "local-full" }),
                    })
                  : t("daily.markReviewedLabel")
              }
              type="button"
              variant={reviewedAt ? "secondary" : "ghost"}
            >
              {reviewedAt ? (
                <CheckCircleIcon className="size-3.5 text-success-text" />
              ) : (
                <CircleDashedIcon className="size-3.5 text-muted-foreground" />
              )}
              <span className="hidden sm:inline">
                {reviewedAt ? t("daily.headerReviewedButton") : t("daily.headerMarkReviewedButton")}
              </span>
            </Button>
          )}
        </div>
      ) : null}
    </nav>
  );
}
