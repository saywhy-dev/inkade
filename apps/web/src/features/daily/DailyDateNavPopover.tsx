import type { InkadeLocale } from "@inkade/i18n";
import {
  Badge,
  DatePicker,
  Popover,
  PopoverPopup,
  PopoverTrigger,
} from "@inkade/ui";
import { ChevronDownIcon } from "@inkade/ui/icons";
import type React from "react";
import { useLayoutEffect, useRef, useState } from "react";
import { formatDailyCompactHeading, formatDailyHeading } from "../shell/dates.ts";
import { useIsRoutePathTransitioning } from "../shell/navigation.ts";
import { MiniCalendarHeatmap } from "./MiniCalendarHeatmap.tsx";
import { DailyInlineWeekStrip } from "./DailyInlineWeekStrip.tsx";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";

function DailyHeaderDateTitle({
  activeDate,
  locale,
}: {
  readonly activeDate: string;
  readonly locale: InkadeLocale;
}): React.ReactElement {
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const [compact, setCompact] = useState(false);

  useLayoutEffect(() => {
    const el = headingRef.current;
    if (!el) return;
    const container =
      el.closest('[data-slot="view-header-bar"], [data-slot="view-header-bar-inline"]') ??
      el.parentElement;
    if (!container) return;

    const sync = (): void => {
      const width = container.getBoundingClientRect().width;
      if (width > 0) {
        const nextCompact = width < 624;
        setCompact((prev) => (prev === nextCompact ? prev : nextCompact));
      }
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(sync);
    ro.observe(container);
    return () => ro.disconnect();
  }, []);

  const fullHeading = formatDailyHeading(activeDate, locale);
  const displayHeading = compact ? formatDailyCompactHeading(activeDate, locale) : fullHeading;

  return (
    <h1
      aria-label={compact ? fullHeading : undefined}
      className="min-w-0 truncate whitespace-nowrap text-sm font-semibold tracking-tight text-foreground sm:text-base"
      ref={headingRef}
    >
      {displayHeading}
    </h1>
  );
}

export function DailyDateNavPopover({
  state,
}: {
  readonly state: DailyWorkspaceState;
}): React.ReactElement {
  const isRouteTransitioning = useIsRoutePathTransitioning();
  const {
    t,
    locale,
    activeDate,
    todayStr,
    relBadge,
    isToday,
    datePickerOpen,
    setDatePickerOpen,
    dateDraft,
    setDateDraft,
    summaryQuery,
    dailyDoc,
    activeNodes,
    goDate,
  } = state;

  return (
    <div className="flex min-w-0 items-center gap-2">
      <Popover
        onOpenChange={(nextOpen) => {
          if (!isRouteTransitioning) setDatePickerOpen(nextOpen);
        }}
        open={datePickerOpen && !isRouteTransitioning}
      >
        <PopoverTrigger
          disabled={isRouteTransitioning}
          render={
            <button
              className="group inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-left transition-colors duration-[var(--duration-micro)] hover:bg-muted/65 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)] disabled:cursor-default disabled:opacity-60"
              disabled={isRouteTransitioning}
              type="button"
            />
          }
        >
          <span className="sr-only">{t("daily.openCalendarAria")}</span>
          <DailyHeaderDateTitle activeDate={activeDate} locale={locale} />
          <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
        </PopoverTrigger>
        <PopoverPopup align="start" className="flex w-[320px] flex-col gap-3 p-3.5" density="flush">
          <DailyInlineWeekStrip
            activeDate={activeDate}
            onSelectDate={(selectedDate) => {
              setDatePickerOpen(false);
              goDate(selectedDate);
            }}
            onToggleReviewed={
              dailyDoc ? () => state.toggleReviewedMutation.mutate(!state.reviewedAt) : undefined
            }
            reviewedAt={state.reviewedAt}
            reviewedPending={state.toggleReviewedMutation.isPending}
            todayStr={todayStr}
          />
          <div>
            <p className="mb-2 text-xs font-medium text-muted-foreground">
              {t("daily.heatmapTitle")}
            </p>
            <MiniCalendarHeatmap
              activeDate={activeDate}
              dailyActivity={summaryQuery.data?.dailyActivity ?? []}
              onSelectDate={(selectedDate) => {
                setDatePickerOpen(false);
                goDate(selectedDate);
              }}
              todayDate={todayStr}
            />
          </div>

          <div className="border-t border-border/60 -mx-3.5 -mb-3.5 px-3.5 py-3">
            <DatePicker
              ariaLabel={t("daily.openDayOutline")}
              className="w-full"
              clearable={false}
              onChange={(nextDate) => {
                if (!nextDate) return;
                setDateDraft(nextDate);
                setDatePickerOpen(false);
                goDate(nextDate);
              }}
              size="sm"
              value={dateDraft}
            />
          </div>
        </PopoverPopup>
      </Popover>

      {!isToday && relBadge && (
        <Badge className="hidden @[58rem]/header:inline-flex" size="sm" variant="secondary">
          {relBadge}
        </Badge>
      )}
      {dailyDoc && (
        <span className="hidden text-xs text-muted-foreground tabular-nums @[62rem]/header:inline">
          {t("daily.nodeCountAndVersion", { count: activeNodes.length })}
        </span>
      )}
    </div>
  );
}
