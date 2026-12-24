import type { SupportedLocale, TaskCreateContextDefaults } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { CalendarIcon } from "@inkade/ui/icons";
import type React from "react";
import { formatDailyCompactHeading } from "../../shell/dates.ts";
import { TaskComposer } from "../composer/TaskComposer.tsx";
import type { AgendaTimeRangeSelection } from "./agenda-kernel-support.tsx";
import { resolveAgendaProjectedSlot } from "./agenda-event-projection.ts";
import { AgendaAnchoredPopover } from "./AgendaAnchoredPopover.tsx";

const DATE_RANGE_SEPARATOR = "–";

export interface AgendaCreateSubmitPayload {
  readonly rawText: string;
  readonly dismissedTokenIds: readonly string[];
  readonly contextDefaults: Partial<TaskCreateContextDefaults>;
  readonly scheduledEndDate?: string | null | undefined;
}

export interface AgendaCreatePopoverProps {
  /** The exact grid selection; `null` closes the surface. */
  readonly selection: AgendaTimeRangeSelection | null;
  readonly todayDate: string;
  readonly locale: SupportedLocale;
  readonly isPending?: boolean | undefined;
  readonly onClose: () => void;
  readonly onSubmit: (payload: AgendaCreateSubmitPayload) => void | Promise<void>;
}

/**
 * Grid drag-to-create surface: anchored at the released selection, pre-locked to the exact
 * date/slot/duration so the submitted task lands on the pixels the user just painted.
 */
export function AgendaCreatePopover({
  selection,
  todayDate,
  locale,
  isPending = false,
  onClose,
  onSubmit,
}: AgendaCreatePopoverProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!selection) return null;

  const contextDefaults: Partial<TaskCreateContextDefaults> = selection.allDay
    ? {
        scheduledDate: selection.scheduledDate,
        scheduledStartMin: null,
        scheduledSlot: null,
        durationMin: null,
      }
    : {
        scheduledDate: selection.scheduledDate,
        scheduledStartMin: selection.scheduledStartMin,
        scheduledSlot: resolveAgendaProjectedSlot(selection.scheduledStartMin),
        durationMin: selection.durationMin,
      };
  const startDateHeading = formatDailyCompactHeading(selection.scheduledDate, locale);
  const endDateHeading =
    selection.scheduledEndDate && selection.scheduledEndDate > selection.scheduledDate
      ? formatDailyCompactHeading(selection.scheduledEndDate, locale)
      : null;

  return (
    <AgendaAnchoredPopover
      anchorRect={selection.anchorRect}
      ariaLabel={t("tasks.agendaCreateInSlot")}
      className="border-0 shadow-[var(--shadow-overlay)]"
      onClose={onClose}
      open
      testId="agenda-create-popover"
      width={360}
    >
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-3 pt-2.5 pb-1 text-[11px] font-medium text-muted-foreground">
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <CalendarIcon className="size-3 shrink-0" />
          <span className="truncate">{t("tasks.agendaCreateInSlot")}</span>
        </span>
        <span className="ml-auto inline-flex max-w-full flex-wrap items-center gap-x-1 font-mono tabular-nums text-foreground">
          <span className="whitespace-nowrap">{startDateHeading}</span>
          {endDateHeading ? (
            <>
              <span aria-hidden="true">{DATE_RANGE_SEPARATOR}</span>
              <span className="whitespace-nowrap">{endDateHeading}</span>
            </>
          ) : null}
        </span>
      </div>
      <div className="min-h-0 overflow-y-auto px-3 pb-2.5 pt-1">
        <TaskComposer
          autoFocus
          {...(selection.allDay ? { lockedTimeLabel: t("tasks.agendaEventAllDay") } : { lockedTime: { startMin: selection.scheduledStartMin, durationMin: selection.durationMin } })}
          contextDefaults={contextDefaults}
          formTestId="agenda-create-composer"
          isPending={isPending}
          onCancel={onClose}
          onSubmit={async (payload) => {
            await onSubmit({
              rawText: payload.rawText,
              dismissedTokenIds: payload.dismissedTokenIds,
              contextDefaults,
              ...(selection.scheduledEndDate ? { scheduledEndDate: selection.scheduledEndDate } : {}),
            });
            onClose();
          }}
          placeholder={t("tasks.agendaQuickAddPlaceholder")}
          referenceDate={todayDate}
          showDatePill={false}
          submitLabel={t("tasks.quickAddSubmit")}
          variant="popover"
        />
      </div>
    </AgendaAnchoredPopover>
  );
}
