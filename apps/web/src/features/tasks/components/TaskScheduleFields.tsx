import {
  formatScheduledStartMin,
  parseScheduledTimeHm,
  slotForScheduledStartMin,
  TASK_DURATION_MINUTES,
  TASK_SCHEDULE_SLOTS,
  type TaskScheduleSlot,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, DatePicker, TimePicker } from "@inkade/ui";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { ClockCircleIcon } from "@solar-icons/react/linear/clock-circle";
import type React from "react";
import { formatTaskDurationLabel } from "../../shared/formatters.ts";
import { getTaskSlotLabelKey } from "../../shared/task-presenters.ts";
import { TaskSlotIcon } from "../../shared/TaskSlotIcon.tsx";
import { START_TIME_PRESETS } from "../schedule-presets.ts";

export function TaskDateAndTimePickers({
  scheduledDate,
  startTimeHm,
  disabled,
  onChangeDate,
  onChangeTimeHm,
}: {
  readonly scheduledDate: string;
  readonly startTimeHm: string;
  readonly disabled?: boolean | undefined;
  readonly onChangeDate: (nextDate: string) => void;
  readonly onChangeTimeHm: (nextTimeHm: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="grid grid-cols-2 gap-2">
      <DatePicker
        ariaLabel={t("tasks.scheduleSectionTitle")}
        disabled={disabled}
        onChange={onChangeDate}
        size="xs"
        value={scheduledDate}
      />
      <TimePicker
        ariaLabel={t("tasks.startTimeLabel")}
        disabled={disabled}
        onChange={onChangeTimeHm}
        size="xs"
        value={startTimeHm}
      />
    </div>
  );
}

export function TaskTimePresetsRow({
  startMin,
  disabled,
  onSelectStartMin,
}: {
  readonly startMin: number | null;
  readonly disabled?: boolean | undefined;
  readonly onSelectStartMin: (nextMin: number | null, slot: TaskScheduleSlot | null) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex items-center gap-1">
      {START_TIME_PRESETS.map((mins) => {
        const label = formatScheduledStartMin(mins);
        const active = startMin === mins;
        return (
          <Button
            className="font-mono text-[11px] tabular-nums"
            disabled={disabled}
            key={mins}
            onClick={() => onSelectStartMin(active ? null : mins, active ? null : slotForScheduledStartMin(mins))}
            size="xs"
            type="button"
            variant={active ? "secondary" : "outline"}
          >
            {label}
          </Button>
        );
      })}
      <TimePicker
        ariaLabel={t("tasks.startTimeLabel")}
        className="ml-auto w-28"
        disabled={disabled}
        onChange={(next) => {
          if (!next) return onSelectStartMin(null, null);
          const mins = parseScheduledTimeHm(next);
          if (mins !== null) onSelectStartMin(mins, slotForScheduledStartMin(mins));
        }}
        size="xs"
        value={startMin !== null ? formatScheduledStartMin(startMin) : ""}
      />
    </div>
  );
}

export function TaskSlotButtonsGrid({
  selectedSlot,
  disabled,
  onToggleSlot,
}: {
  readonly selectedSlot: TaskScheduleSlot | null;
  readonly disabled?: boolean | undefined;
  readonly onToggleSlot: (slot: TaskScheduleSlot) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="grid grid-cols-2 gap-1">
      {TASK_SCHEDULE_SLOTS.map((slot) => (
        <Button
          className="justify-start"
          disabled={disabled}
          key={slot}
          onClick={() => onToggleSlot(slot)}
          size="xs"
          type="button"
          variant={selectedSlot === slot ? "secondary" : "ghost"}
        >
          <TaskSlotIcon slot={slot} />
          <span className="truncate">{t(getTaskSlotLabelKey(slot))}</span>
        </Button>
      ))}
    </div>
  );
}

export function TaskDurationButtonsGrid({
  durationMin,
  disabled,
  onClear,
  onToggleDuration,
}: {
  readonly durationMin: number | null;
  readonly disabled?: boolean | undefined;
  readonly onClear?: (() => void) | undefined;
  readonly onToggleDuration: (mins: number | null) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2">
      <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          <ClockCircleIcon className="size-3" />
          <span>{t("tasks.durationLabel")}</span>
        </span>
        {durationMin !== null && onClear ? (
          <button
            className="cursor-pointer text-[10px] hover:text-foreground"
            disabled={disabled}
            onClick={onClear}
            type="button"
          >
            {t("tasks.durationClear")}
          </button>
        ) : null}
      </div>
      <div className="grid grid-cols-3 gap-1">
        {TASK_DURATION_MINUTES.map((mins) => {
          const active = durationMin === mins;
          return (
            <Button
              className="font-mono tabular-nums"
              disabled={disabled}
              key={mins}
              onClick={() => onToggleDuration(active ? null : mins)}
              size="xs"
              type="button"
              variant={active ? "secondary" : "outline"}
            >
              {formatTaskDurationLabel(mins, t)}
            </Button>
          );
        })}
      </div>
    </div>
  );
}

export function TaskScheduleHeaderRow({
  scheduledDate,
  disabled,
  onClearToAnytime,
}: {
  readonly scheduledDate: string;
  readonly disabled?: boolean | undefined;
  readonly onClearToAnytime: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
      <span className="inline-flex items-center gap-1.5">
        <CalendarIcon className="size-3.5" />
        <span>{t("tasks.scheduleSectionTitle")}</span>
      </span>
      {scheduledDate ? (
        <button
          className="cursor-pointer text-[11px] hover:text-foreground"
          disabled={disabled}
          onClick={onClearToAnytime}
          type="button"
        >
          {t("tasks.whenAnytime")}
        </button>
      ) : null}
    </div>
  );
}

export function TaskScheduleDeadlineField({
  dueDate,
  disabled,
  onClear,
  onChangeDue,
}: {
  readonly dueDate: string | null | undefined;
  readonly disabled?: boolean | undefined;
  readonly onClear: () => void;
  readonly onChangeDue: (nextDue: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-col gap-1 border-t border-border/60 pt-2">
      <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
        <span>{t("tasks.deadlineSectionTitle")}</span>
        {(dueDate ?? null) !== null && (
          <button
            className="cursor-pointer text-[10px] hover:text-foreground"
            disabled={disabled}
            onClick={onClear}
            type="button"
          >
            {t("tasks.deadlineClear")}
          </button>
        )}
      </div>
      <DatePicker
        ariaLabel={t("tasks.deadlineSectionTitle")}
        className="w-full"
        disabled={disabled}
        onChange={onChangeDue}
        placeholder={t("tasks.deadlineSectionTitle")}
        size="xs"
        value={dueDate ?? ""}
      />
    </div>
  );
}
