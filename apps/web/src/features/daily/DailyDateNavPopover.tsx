import {
  Badge,
  Button,
  DatePicker,
  Popover,
  PopoverPopup,
  PopoverTrigger,
} from "@inkade/ui";
import { ChevronDownIcon } from "@inkade/ui/icons";
import type React from "react";
import { formatDailyCompactHeading, formatDailyHeading } from "../shell/dates.ts";
import { MiniCalendarHeatmap } from "./MiniCalendarHeatmap.tsx";
import { DailyInlineWeekStrip } from "./DailyInlineWeekStrip.tsx";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";

export function DailyDateNavPopover({
  state,
}: {
  readonly state: DailyWorkspaceState;
}): React.ReactElement {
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
      <Popover onOpenChange={setDatePickerOpen} open={datePickerOpen}>
        <PopoverTrigger
          render={
            <button
              className="group inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-left transition-colors duration-[var(--duration-micro)] hover:bg-muted/65 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]"
              type="button"
            />
          }
        >
          <span className="sr-only">{t("daily.openCalendarAria")}</span>
          <h1 className="min-w-0 truncate text-sm font-semibold tracking-tight text-foreground sm:text-base">
            <span className="@[39rem]/header:hidden">
              {formatDailyCompactHeading(activeDate, locale)}
            </span>
            <span className="hidden @[39rem]/header:inline">
              {formatDailyHeading(activeDate, locale)}
            </span>
          </h1>
          <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
        </PopoverTrigger>
        <PopoverPopup align="start" className="w-[320px]" viewportClassName="gap-3 p-3.5">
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

          <div className="flex items-center gap-1.5 border-t border-border/60 pt-3">
            <DatePicker
              ariaLabel={t("daily.openDayOutline")}
              className="flex-1"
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
            <Button
              className="shrink-0"
              onClick={() => {
                setDatePickerOpen(false);
                if (dateDraft) goDate(dateDraft);
              }}
              size="sm"
              variant="secondary"
            >
              {t("daily.openDayOutline")}
            </Button>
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
