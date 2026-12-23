import {
  defaultStartMinForSlot,
  slotForScheduledStartMin,
  type TaskPriority,
} from "@inkade/core";
import { buildClearTaskSchedulePatch } from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  DatePicker,
  GridDisclosure,
  Popover,
  PopoverPopup,
  PopoverTrigger,
} from "@inkade/ui";
import {
  ArrowRightIcon,
  CalendarIcon,
  CalendarMarkIcon,
  ChevronDownIcon,
  ClockIcon,
  FlagIcon,
  InboxIcon,
  RepeatIcon,
  SunIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { getTodayDailyDate } from "../shell/dates.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import {
  INLINE_PRIORITY_LAYOUT_MODES,
  TaskPriorityPicker,
} from "../shell/pickers/TaskPriorityPicker.tsx";
import { TaskRecurrenceSelector } from "./components/TaskAttributeFields.tsx";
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

interface SchedulePopoverBodyProps {
  readonly value: TaskScheduleValue;
  readonly todayStr: string;
  readonly isDisabled: boolean;
  readonly applyPatch: (patch: TaskSchedulePatch, forceClose?: boolean) => void;
}

function hasSecondaryScheduleFields(value: TaskScheduleValue): boolean {
  return Boolean(
    value.dueDate ||
      value.recurrenceRule ||
      value.scheduledStartMin != null ||
      (value.durationMin != null && value.durationMin > 0),
  );
}

function SchedulePrimarySection({
  value,
  todayStr,
  isDisabled,
  applyPatch,
}: SchedulePopoverBodyProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const presets = buildQuickSchedulePresets(todayStr, value.scheduledSlot);
  const resolvedPriority: TaskPriority = value.priority ?? "none";
  const resolvedStartMin = value.scheduledStartMin ?? null;

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-foreground">{t("tasks.scheduleSectionTitle")}</span>
        {value.scheduledDate !== null && (
          <button
            className="cursor-pointer text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
            disabled={isDisabled}
            onClick={() => applyPatch(buildClearTaskSchedulePatch())}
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
            {preset.dateLabel && <span className="font-mono text-[11px] text-muted-foreground">{preset.dateLabel}</span>}
          </Button>
        ))}
      </div>

      <div className="border-t border-border/60 pt-2">
        <DatePicker
          ariaLabel={t("tasks.whenCustomDate")}
          className="w-full"
          disabled={isDisabled}
          onChange={(nextDate) =>
            applyPatch(nextDate ? { scheduledDate: nextDate } : buildClearTaskSchedulePatch(), true)
          }
          placeholder={t("tasks.whenCustomDate")}
          size="xs"
          value={value.scheduledDate ?? ""}
        />
      </div>

      <div className="flex flex-col gap-1 border-t border-border/60 pt-2">
        <span className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
          <ClockIcon className="size-3" />
          <span>{t("tasks.slotLabel")}</span>
        </span>
        <TaskSlotButtonsGrid
          disabled={isDisabled}
          onToggleSlot={(slot) => {
            const nextSlot = value.scheduledSlot === slot ? null : slot;
            applyPatch({
              ...(value.scheduledDate === null && nextSlot !== null ? { scheduledDate: todayStr } : {}),
              scheduledSlot: nextSlot,
              ...(nextSlot !== null && resolvedStartMin === null ? { scheduledStartMin: defaultStartMinForSlot(nextSlot) } : {}),
            });
          }}
          selectedSlot={value.scheduledSlot}
        />
      </div>

      <div className="flex flex-col gap-1 border-t border-border/60 pt-2">
        <span className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
          <FlagIcon className="size-3" />
          <span>{t("tasks.priorityLabel")}</span>
        </span>
        <TaskPriorityPicker
          disabled={isDisabled}
          inlineLayout={INLINE_PRIORITY_LAYOUT_MODES.byKey.Grid}
          mode="inline-buttons"
          onChange={(priority) => applyPatch({ priority })}
          value={resolvedPriority}
        />
      </div>
    </>
  );
}

function ScheduleSecondarySection({
  value,
  todayStr,
  isDisabled,
  applyPatch,
}: SchedulePopoverBodyProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const resolvedStartMin = value.scheduledStartMin ?? null;
  const hasSecondary = hasSecondaryScheduleFields(value);
  const [moreOpen, setMoreOpen] = useState(() => hasSecondary);
  const prevHasSecondaryRef = useRef(hasSecondary);

  useEffect(() => {
    if (!prevHasSecondaryRef.current && hasSecondary) {
      setMoreOpen(true);
    }
    prevHasSecondaryRef.current = hasSecondary;
  }, [hasSecondary]);

  return (
    <div className="flex flex-col gap-2 border-t border-border/60 pt-2">
      <button
        aria-expanded={moreOpen}
        className="flex w-full cursor-pointer items-center justify-between text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
        data-testid="task-schedule-more-toggle"
        onClick={() => setMoreOpen((prev) => !prev)}
        type="button"
      >
        <span>{t("tasks.scheduleMoreOptions")}</span>
        <ChevronDownIcon className={cn("size-3.5 transition-transform duration-[var(--duration-micro)]", moreOpen && "rotate-180")} />
      </button>

      <GridDisclosure duration="quick" open={moreOpen}>
        <div className="flex flex-col gap-2.5 pt-1">
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
              <span className="flex items-center gap-1"><ClockIcon className="size-3" /><span>{t("tasks.startTimeLabel")}</span></span>
              {resolvedStartMin !== null && (
                <button className="cursor-pointer text-[11px] hover:text-foreground" disabled={isDisabled} onClick={() => applyPatch({ scheduledStartMin: null }, false)} type="button">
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
        </div>
      </GridDisclosure>
    </div>
  );
}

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

  const isDisabled = disabled || pending;
  const defaultTrigger = (
    <Button
      aria-label={triggerAriaLabel ?? t("tasks.whenLabel")}
      className={cn("[--inkade-touch-expand-block-pad:8px] [--inkade-touch-expand-inline-pad:4px]", triggerClassName)}
      data-touch-expand="true"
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
        className="flex w-80 flex-col gap-2.5 p-3"
        density="flush"
        onClick={(e) => e.stopPropagation()}
      >
        {open ? (
          <>
            <SchedulePrimarySection applyPatch={applyPatch} isDisabled={isDisabled} todayStr={todayStr} value={value} />
            <ScheduleSecondarySection applyPatch={applyPatch} isDisabled={isDisabled} todayStr={todayStr} value={value} />
          </>
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}
