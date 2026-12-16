import { Button, Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@inkade/ui";
import { AlertTriangleIcon, CalendarIcon } from "@inkade/ui/icons";
import { useInkadeTranslation } from "@inkade/i18n";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { useCallback } from "react";

export interface InvalidDailyDateViewProps {
  readonly date: string;
}

/**
 * Terminal surface for a `/daily/$date` route whose `$date` is not a real calendar date
 * (`2026-02-30`, `9999-99-99`). It renders before any daily query is mounted, so an invalid URL
 * never fires a retry storm of guaranteed-400 `documents/daily/:date` / `tasks?scheduledDate=`
 * requests, and the user gets an explicit, actionable explanation instead of an empty day.
 */
export function InvalidDailyDateView({ date }: InvalidDailyDateViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  const goToday = useCallback(() => {
    void navigate({ to: "/daily", search: {}, replace: true });
  }, [navigate]);

  return (
    <div className="flex h-full min-h-0 w-full flex-1 items-center justify-center overflow-y-auto px-4 py-10">
      <Empty
        aria-invalid="true"
        className="max-w-xl"
        data-testid="daily-invalid-date"
        role="alert"
      >
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <AlertTriangleIcon className="size-5 text-warning-text" />
          </EmptyMedia>
          <EmptyTitle>{t("daily.invalidDateTitle", { date })}</EmptyTitle>
          <EmptyDescription>{t("daily.invalidDateDescription", { date })}</EmptyDescription>
        </EmptyHeader>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button onClick={goToday} size="sm" type="button">
            <CalendarIcon className="size-4" />
            {t("daily.invalidDateBackToToday")}
          </Button>
          <span className="font-mono text-xs text-muted-foreground" data-testid="daily-invalid-date-value">
            {date}
          </span>
        </div>
      </Empty>
    </div>
  );
}
