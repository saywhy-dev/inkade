import { CheckCircleIcon } from "@solar-icons/react/linear/check-circle";
import { CircleDashedIcon } from "@solar-icons/react/linear/circle-dashed";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { Button, cn } from "@inkade/ui";
import type React from "react";
import { useMemo } from "react";
import { formatTimestamp, shiftDailyDate } from "../shell/dates.ts";

export interface DailyInlineWeekStripProps {
  readonly activeDate: string;
  readonly todayStr: string;
  readonly onSelectDate: (dateStr: string) => void;
  readonly reviewedAt?: string | null | undefined;
  readonly reviewedPending?: boolean | undefined;
  readonly onToggleReviewed?: (() => void) | undefined;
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
}: DailyInlineWeekStripProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();

  const weekdayFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { weekday: "short" }),
    [locale],
  );

  const days = useMemo(() => {
    const offsets = [-3, -2, -1, 0, 1, 2, 3];
    return offsets.map((offset) => {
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
  }, [activeDate, todayStr, weekdayFormatter]);

  return (
    <nav
      aria-label={t("daily.weekStripAria")}
      className="flex shrink-0 flex-nowrap items-center gap-1 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      data-testid="daily-inline-date-strip"
    >
      <div className="flex min-w-0 flex-1 items-center gap-1 rounded-lg border border-border/60 bg-muted/25 p-1">
        {days.map((day) => (
          <button
            aria-current={day.isActive ? "date" : undefined}
            aria-pressed={day.isActive}
            className={cn(
              "relative flex min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors duration-[var(--duration-micro)]",
              day.isActive
                ? "bg-background font-semibold text-foreground shadow-2xs ring-1 ring-border/70"
                : "text-muted-foreground hover:bg-background/60 hover:text-foreground",
            )}
            data-date={day.dateStr}
            key={day.dateStr}
            onClick={() => onSelectDate(day.dateStr)}
            type="button"
          >
            <span className="hidden text-[11px] sm:inline">{day.weekday}</span>
            <span className="font-mono text-xs tabular-nums">{day.dayNumber}</span>
            {day.isToday && (
              <span
                aria-hidden="true"
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  day.isActive ? "bg-primary" : "bg-primary/70",
                )}
              />
            )}
          </button>
        ))}
      </div>
      {activeDate !== todayStr && (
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
      )}
      {onToggleReviewed && (
        <Button
          aria-pressed={Boolean(reviewedAt)}
          className="shrink-0"
          data-testid="daily-reviewed-toggle"
          disabled={reviewedPending}
          onClick={onToggleReviewed}
          size="xs"
          title={
            reviewedAt
              ? t("daily.reviewedAtTooltip", {
                  time: formatTimestamp(reviewedAt, { variant: "iso-full" }),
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
    </nav>
  );
}
