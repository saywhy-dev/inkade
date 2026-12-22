import {
  analyzeTaskTiming,
  formatLocalIsoDate,
  parseIsoToLocalCalendarDate,
} from "@inkade/core";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Calendar,
  cn,
  Popover,
  PopoverPopup,
  PopoverTrigger,
} from "@inkade/ui";
import { AlertTriangleIcon, ClockIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useState } from "react";

function createCalendarFormatters(locale: string) {
  const captionFmt = new Intl.DateTimeFormat(locale, { year: "numeric", month: "long" });
  const weekdayFmt = new Intl.DateTimeFormat(locale, {
    weekday: locale.startsWith("zh") ? "narrow" : "short",
  });
  return {
    formatCaption: (d: Date) => captionFmt.format(d),
    formatWeekdayName: (d: Date) => weekdayFmt.format(d),
  };
}

/**
 * Distinct Deadline pill using a deadline clock/alert icon (never the schedule calendar icon) and
 * an explicit `Due` / `截止` prefix so users never mistake deadline for scheduled date.
 */
export function DeadlinePropertyPill({
  dueDateDraft,
  deadlineStatus,
  readonly,
  onDeadlineChange,
}: {
  readonly dueDateDraft: string;
  readonly deadlineStatus: ReturnType<typeof analyzeTaskTiming>["deadlineStatus"];
  readonly readonly: boolean;
  readonly onDeadlineChange: (nextDate: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const [open, setOpen] = useState(false);
  const selectedDate = useMemo(
    () => (dueDateDraft ? (parseIsoToLocalCalendarDate(dueDateDraft) ?? undefined) : undefined),
    [dueDateDraft],
  );
  const [month, setMonth] = useState<Date>(() => selectedDate ?? new Date());

  useEffect(() => {
    if (open) setMonth(selectedDate ?? new Date());
  }, [open, selectedDate]);

  const formatters = useMemo(() => createCalendarFormatters(locale), [locale]);

  const isUrgent = deadlineStatus === "overdue" || deadlineStatus === "due_today";
  const label = dueDateDraft
    ? t("tasks.dueBadge", { date: dueDateDraft })
    : t("tasks.deadlineSectionTitle");
  let triggerClass = "gap-1.5 px-2 text-xs font-normal text-muted-foreground";
  if (dueDateDraft) {
    triggerClass = isUrgent
      ? "gap-1.5 border-warning-border bg-warning-subtle px-2 text-xs font-medium text-warning-text"
      : "gap-1.5 px-2 text-xs font-medium";
  }

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        render={
          <Button
            aria-label={t("tasks.deadlineSectionTitle")}
            className={cn("[--inkade-touch-expand-block-pad:6px] [--inkade-touch-expand-inline-pad:2px]", triggerClass)}
            data-slot="inkade-date-picker-trigger"
            data-touch-expand="true"
            disabled={readonly}
            size="sm"
            title={t("tasks.deadlineSectionTitle")}
            type="button"
            variant={dueDateDraft ? "secondary" : "outline"}
          />
        }
      >
        {isUrgent ? (
          <AlertTriangleIcon className="size-3.5 shrink-0 text-warning-text" />
        ) : (
          <ClockIcon
            className={cn(
              "size-3.5 shrink-0",
              dueDateDraft ? "text-foreground/80" : "text-muted-foreground",
            )}
          />
        )}
        <span className="font-mono tabular-nums">{label}</span>
      </PopoverTrigger>
      <PopoverPopup align="start" className="w-auto p-3" density="flush" sideOffset={6}>
        <div className="flex flex-col gap-2.5" data-slot="inkade-date-picker-popup">
          <Calendar
            className="p-0"
            formatters={formatters}
            mode="single"
            month={month}
            onMonthChange={setMonth}
            onSelect={(day) => {
              if (!day) return;
              onDeadlineChange(formatLocalIsoDate(day));
              setOpen(false);
            }}
            selected={selectedDate}
            weekStartsOn={1}
          />
          <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2">
            <Button
              onClick={() => {
                const today = new Date();
                setMonth(today);
                onDeadlineChange(formatLocalIsoDate(today));
                setOpen(false);
              }}
              size="xs"
              type="button"
              variant="ghost"
            >
              {t("common.today")}
            </Button>
            {dueDateDraft ? (
              <Button
                onClick={() => {
                  onDeadlineChange("");
                  setOpen(false);
                }}
                size="xs"
                type="button"
                variant="ghost"
              >
                {t("common.clear")}
              </Button>
            ) : null}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
