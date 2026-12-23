import type { CalendarEventInstance, TaskRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button } from "@inkade/ui";
import { CalendarIcon, ClockIcon, CloseIcon, RepeatIcon } from "@inkade/ui/icons";
import type React from "react";
import { AgendaAnchoredPopover } from "./AgendaAnchoredPopover.tsx";
import {
  AgendaExternalDetails,
  AgendaRecurrencePreview,
} from "./AgendaEventDetails.tsx";
import { AgendaTaskQuickEditor } from "./AgendaTaskQuickEditor.tsx";
import { isAgendaTaskAllDay } from "./agenda-schedule-patch.ts";
import type { TaskSchedulePatch } from "../schedule-presets.ts";

export type AgendaEventPopoverTarget =
  | { readonly kind: "task"; readonly task: TaskRecord; readonly anchorEl: HTMLElement }
  | {
      readonly kind: "external";
      readonly instance: CalendarEventInstance;
      readonly subscriptionName: string;
      readonly anchorEl: HTMLElement;
    }
  | {
      readonly kind: "recurrence_preview";
      readonly task: TaskRecord;
      readonly occurrenceDate: string;
      readonly anchorEl: HTMLElement;
    };

export interface AgendaEventPopoverProps {
  readonly target: AgendaEventPopoverTarget | null;
  readonly readonly: boolean;
  readonly onClose: () => void;
  readonly onToggleComplete: (task: TaskRecord, nextCompleted: boolean) => void;
  readonly onUpdateSchedule: (task: TaskRecord, patch: TaskSchedulePatch) => void | Promise<void>;
  readonly onUpdateTitle: (task: TaskRecord, title: string) => void | Promise<void>;
  readonly onUnschedule: (task: TaskRecord) => void;
  readonly onDuplicate: (task: TaskRecord) => void;
  readonly onOpenDetail: (task: TaskRecord) => void;
  readonly onOpenSourceTask: (task: TaskRecord) => void;
  readonly onJumpToDate: (date: string) => void;
}

function AgendaPopoverHeader({
  icon,
  label,
  onClose,
  closeLabel,
}: {
  readonly icon: React.ReactNode;
  readonly label: string;
  readonly onClose: () => void;
  readonly closeLabel: string;
}): React.ReactElement {
  return (
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-2.5 py-1.5">
      <span className="flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
        {icon}
        <span className="truncate">{label}</span>
      </span>
      <Button aria-label={closeLabel} onClick={onClose} size="icon-xs" type="button" variant="ghost">
        <CloseIcon />
      </Button>
    </div>
  );
}

/**
 * Anchored quick-edit surface for a grid block. Owned tasks get inline completion, title,
 * duration, priority, Focus launch, unschedule and duplicate; external meetings and virtual
 * recurrence previews get compact read-only details instead of a heavy drawer jump.
 */
export function AgendaEventPopover(props: AgendaEventPopoverProps): React.ReactElement | null {
  const { target, onClose } = props;
  const { t } = useInkadeTranslation();

  if (!target) return null;
  const headerIcon =
    target.kind === "external" || (target.kind === "task" && isAgendaTaskAllDay(target.task)) ? (
      <CalendarIcon className="size-3" />
    ) : target.kind === "recurrence_preview" ? (
      <RepeatIcon className="size-3" />
    ) : (
      <ClockIcon className="size-3" />
    );
  const headerLabel =
    target.kind === "external"
      ? t("tasks.agendaExternalEventLabel")
      : target.kind === "recurrence_preview"
        ? t("tasks.agendaRecurrencePreviewLabel")
        : t("tasks.agendaEventPopoverTitle");

  return (
    <AgendaAnchoredPopover
      anchorEl={target.anchorEl}
      ariaLabel={headerLabel}
      onClose={onClose}
      open
      testId="agenda-event-popover"
    >
      <AgendaPopoverHeader
        closeLabel={t("common.close")}
        icon={headerIcon}
        label={headerLabel}
        onClose={onClose}
      />
      {target.kind === "task" ? (
        <AgendaTaskQuickEditor
          onDuplicate={props.onDuplicate}
          onOpenDetail={props.onOpenDetail}
          onToggleComplete={props.onToggleComplete}
          onUnschedule={props.onUnschedule}
          onUpdateSchedule={props.onUpdateSchedule}
          onUpdateTitle={props.onUpdateTitle}
          readonly={props.readonly}
          task={target.task}
        />
      ) : null}
      {target.kind === "external" ? (
        <AgendaExternalDetails
          instance={target.instance}
          subscriptionName={target.subscriptionName}
        />
      ) : null}
      {target.kind === "recurrence_preview" ? (
        <AgendaRecurrencePreview
          occurrenceDate={target.occurrenceDate}
          onJumpToDate={props.onJumpToDate}
          onOpenSourceTask={props.onOpenSourceTask}
          task={target.task}
        />
      ) : null}
    </AgendaAnchoredPopover>
  );
}
