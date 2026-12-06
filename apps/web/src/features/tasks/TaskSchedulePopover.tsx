import {
  defaultStartMinForSlot,
  slotForScheduledStartMin,
  type TaskPriority,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  DatePicker,
  Popover,
  PopoverPopup,
  PopoverTrigger,
} from "@inkade/ui";
import { ArrowRightIcon } from "@solar-icons/react/linear/arrow-right";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { CalendarMarkIcon } from "@solar-icons/react/linear/calendar-mark";
import { ClockCircleIcon } from "@solar-icons/react/linear/clock-circle";
import { FlagIcon } from "@solar-icons/react/linear/flag";
import { InboxIcon } from "@solar-icons/react/linear/inbox";
import { RepeatIcon } from "@solar-icons/react/linear/repeat";
import { SunIcon } from "@solar-icons/react/linear/sun";
import type React from "react";
import { useState } from "react";
import { getTodayDailyDate } from "../shell/dates.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import {
  TaskPriorityButtonsList,
  TaskRecurrenceSelector,
} from "./components/TaskAttributeFields.tsx";
import {
  TaskDurationButtonsGrid,
  TaskScheduleDeadlineField,
  TaskSlotButtonsGrid,
  TaskTimePresetsRow,
} from "./components/TaskScheduleFields.tsx";
import {
  buildQuickSchedulePresets,
  type TaskSchedulePatch,
  type TaskScheduleValue,
} from "./schedule-presets.ts";

export type { TaskSchedulePatch, TaskScheduleValue };

export interface TaskSchedulePopoverProps {
  readonly value: TaskScheduleValue;
  readonly onUpdate: (patch: TaskSchedulePatch) => void | Promise<void>;
  readonly todayDate?: string | undefined;
  readonly pending?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly closeOnSelect?: boolean | undefined;
  readonly align?: "start" | "center" | "end" | undefined;
  readonly trigger?: React.ReactElement | undefined;
  readonly triggerAriaLabel?: string | undefined;
  readonly triggerClassName?: string | undefined;
  readonly compact?: boolean | undefined;
}

const PRESET_ICON: Readonly<
  Record<"today" | "tomorrow" | "next_week" | "anytime", React.ReactElement>
> = {
  today: <SunIcon className="size-3.5 text-amber-500" />,
  tomorrow: <CalendarIcon className="size-3.5 text-sky-500" />,
  next_week: <ArrowRightIcon className="size-3.5 text-muted-foreground" />,
  anytime: <InboxIcon className="size-3.5 text-muted-foreground" />,
};

export function TaskSchedulePopover({
  value,
  onUpdate,
  todayDate,
  pending = false,
  disabled = false,
  open: controlledOpen,
  onOpenChange,
  closeOnSelect = true,
  align = "end",
  trigger,
  triggerAriaLabel,
  triggerClassName,
  compact = false,
}: TaskSchedulePopoverProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const todayStr = todayDate ?? getTodayDailyDate();
  const [internalOpen, setInternalOpen] = useState(false);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : internalOpen;

  const setOpen = (next: boolean): void => {
    if (!isControlled) setInternalOpen(next);
    onOpenChange?.(next);
  };

  const applyPatch = (patch: TaskSchedulePatch, forceClose = closeOnSelect): void => {
    void Promise.resolve(onUpdate(patch)).catch((err: unknown) => {
      inkadeNotifier.error(t("tasks.rescheduleFailed"), err);
    });
    if (forceClose) setOpen(false);
  };

  const resolvedPriority: TaskPriority = value.priority ?? "none";
  const resolvedStartMin = value.scheduledStartMin ?? null;
  const presets = buildQuickSchedulePresets(todayStr, value.scheduledSlot);
  const isDisabled = disabled || pending;

  const defaultTrigger = (
    <Button
      aria-label={triggerAriaLabel ?? t("tasks.whenLabel")}
      className={cn(triggerClassName)}
      disabled={isDisabled}
      size="xs"
      title={triggerAriaLabel ?? t("tasks.whenLabel")}
      variant="ghost"
    >
      <CalendarMarkIcon className="size-3.5" />
      {!compact && <span className="hidden sm:inline">{t("tasks.whenLabel")}</span>}
    </Button>
  );

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger render={trigger ?? defaultTrigger} />
      <PopoverPopup
        align={align}
        className="w-80"
        onClick={(e) => e.stopPropagation()}
        viewportClassName="gap-2.5 p-3"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-foreground">{t("tasks.scheduleSectionTitle")}</span>
          {value.scheduledDate !== null && (
            <button
              className="cursor-pointer text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
              disabled={isDisabled}
              onClick={() => applyPatch({ scheduledDate: null, scheduledSlot: null, scheduledStartMin: null })}
              type="button"
            >
              {t("tasks.whenClearToAnytime")}
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 gap-1">
          {presets.map((preset) => (
            <Button
              className="justify-start"
              disabled={isDisabled}
              key={preset.id}
              onClick={() => applyPatch(preset.patch)}
              size="xs"
              variant={value.scheduledDate === preset.targetDate ? "secondary" : "ghost"}
            >
              {PRESET_ICON[preset.id]}
              <span className="flex-1 truncate text-left">{t(preset.labelKey)}</span>
              {preset.dateLabel && <span className="font-mono text-[10px] text-muted-foreground">{preset.dateLabel}</span>}
            </Button>
          ))}
        </div>

        <div className="border-t border-border/60 pt-2">
          <DatePicker
            ariaLabel={t("tasks.whenCustomDate")}
            className="w-full"
            disabled={isDisabled}
            onChange={(nextDate) =>
              applyPatch({ scheduledDate: nextDate || null, ...(nextDate ? {} : { scheduledSlot: null, scheduledStartMin: null }) }, true)
            }
            placeholder={t("tasks.whenCustomDate")}
            size="xs"
            value={value.scheduledDate ?? ""}
          />
        </div>

        <div className="flex flex-col gap-1 border-t border-border/60 pt-2">
          <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
            <span className="flex items-center gap-1"><ClockCircleIcon className="size-3" /><span>{t("tasks.startTimeLabel")}</span></span>
            {resolvedStartMin !== null && (
              <button className="cursor-pointer text-[10px] hover:text-foreground" disabled={isDisabled} onClick={() => applyPatch({ scheduledStartMin: null }, false)} type="button">
                {t("tasks.startTimeClear")}
              </button>
            )}
          </div>
          <TaskTimePresetsRow
            disabled={isDisabled}
            onSelectStartMin={(nextMin, derivedSlot) => {
              if (nextMin === null) return applyPatch({ scheduledStartMin: null }, false);
              applyPatch(
                { ...(value.scheduledDate === null ? { scheduledDate: todayStr } : {}), scheduledStartMin: nextMin, scheduledSlot: derivedSlot ?? slotForScheduledStartMin(nextMin) },
                false,
              );
            }}
            startMin={resolvedStartMin}
          />
        </div>

        <div className="flex flex-col gap-1 border-t border-border/60 pt-2">
          <span className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
            <ClockCircleIcon className="size-3" />
            <span>{t("tasks.slotLabel")}</span>
          </span>
          <TaskSlotButtonsGrid
            disabled={isDisabled}
            onToggleSlot={(slot) => {
              const nextSlot = value.scheduledSlot === slot ? null : slot;
              applyPatch({
                ...(value.scheduledDate === null && nextSlot !== null ? { scheduledDate: todayStr } : {}),
                scheduledSlot: nextSlot,
                ...(nextSlot !== null && resolvedStartMin === null && slot !== "today" ? { scheduledStartMin: defaultStartMinForSlot(nextSlot) } : {}),
              });
            }}
            selectedSlot={value.scheduledSlot}
          />
        </div>

        <TaskDurationButtonsGrid
          disabled={isDisabled}
          durationMin={value.durationMin}
          onClear={() => applyPatch({ durationMin: null })}
          onToggleDuration={(next) => applyPatch({ durationMin: next })}
        />

        <TaskScheduleDeadlineField
          disabled={isDisabled}
          dueDate={value.dueDate}
          onChangeDue={(nextDue) => applyPatch({ dueDate: nextDue || null }, false)}
          onClear={() => applyPatch({ dueDate: null }, false)}
        />

        <div className="flex flex-col gap-1 border-t border-border/60 pt-2">
          <span className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
            <FlagIcon className="size-3" />
            <span>{t("tasks.priorityLabel")}</span>
          </span>
          <TaskPriorityButtonsList
            disabled={isDisabled}
            layout="grid"
            onSelect={(priority) => applyPatch({ priority })}
            value={resolvedPriority}
          />
        </div>

        <div className="flex flex-col gap-1 border-t border-border/60 pt-2">
          <span className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
            <RepeatIcon className="size-3" />
            <span>{t("tasks.recurrenceLabel")}</span>
          </span>
          <TaskRecurrenceSelector
            disabled={isDisabled}
            onSelectRule={(rule) =>
              applyPatch({
                recurrenceRule: rule,
                ...(value.scheduledDate === null && rule !== null ? { scheduledDate: todayStr } : {}),
              })
            }
            value={value.recurrenceRule ?? ""}
          />
        </div>
      </PopoverPopup>
    </Popover>
  );
}
