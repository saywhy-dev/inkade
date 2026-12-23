import type { SupportedLocale, TaskCreateContextDefaults } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { CalendarIcon } from "@inkade/ui/icons";
import type React from "react";
import { formatDailyHeading } from "../../shell/dates.ts";
import { TaskComposer } from "../composer/TaskComposer.tsx";
import type { AgendaTimeRangeSelection } from "./agenda-kernel-support.tsx";
import { formatAgendaSelectionLabel } from "./agenda-kernel-support.tsx";
import { resolveAgendaProjectedSlot } from "./agenda-event-projection.ts";
import { AgendaAnchoredPopover } from "./AgendaAnchoredPopover.tsx";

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
  const timeLabel = formatAgendaSelectionLabel(selection);
  const dateHeading =
    selection.scheduledEndDate && selection.scheduledEndDate > selection.scheduledDate
      ? `${formatDailyHeading(selection.scheduledDate, locale)} – ${formatDailyHeading(selection.scheduledEndDate, locale)}`
      : formatDailyHeading(selection.scheduledDate, locale);

  return (
    <AgendaAnchoredPopover
      anchorRect={selection.anchorRect}
      ariaLabel={t("tasks.agendaCreateInSlot")}
      onClose={onClose}
      open
      testId="agenda-create-popover"
      width={360}
    >
      <div className="flex shrink-0 items-center gap-1.5 border-b border-border/70 px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground">
        <CalendarIcon className="size-3" />
        <span className="truncate">{t("tasks.agendaCreateInSlot")}</span>
        <span className="ml-auto shrink-0 font-mono tabular-nums text-foreground">
          {dateHeading}
        </span>
      </div>
      <div className="p-2.5">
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
        {timeLabel ? (
          <p className="mt-1.5 font-mono text-[11px] tabular-nums text-muted-foreground">{timeLabel}</p>
        ) : null}
      </div>
    </AgendaAnchoredPopover>
  );
}
