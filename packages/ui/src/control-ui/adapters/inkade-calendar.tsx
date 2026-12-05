"use client";

import { Calendar as CuCalendar, type CalendarProps as CuCalendarProps } from "@ctrl-ui/react/ui/calendar";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { ClockCircleIcon } from "@solar-icons/react/linear/clock-circle";
import { CloseIcon } from "@solar-icons/react/linear/close";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "../../lib/utils.ts";
import { Button } from "./inkade-button.tsx";
import { Input } from "./inkade-input.tsx";
import { Popover, PopoverPopup, PopoverTrigger } from "./inkade-popover.tsx";

export type CalendarProps = CuCalendarProps;
export const Calendar = CuCalendar;

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseLocalIsoDate(iso: string): Date | undefined {
  const m = ISO_DATE_RE.exec(iso.trim());
  if (!m) return undefined;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(year, month - 1, day);
  if (
    Number.isNaN(d.getTime()) ||
    d.getFullYear() !== year ||
    d.getMonth() !== month - 1 ||
    d.getDate() !== day
  ) {
    return undefined;
  }
  return d;
}

function formatLocalIsoDate(date: Date): string {
  const y = String(date.getFullYear()).padStart(4, "0");
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function normalizeTimeHmInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const compact = /^(\d{1,2}):?(\d{2})$/.exec(trimmed);
  if (!compact) return null;
  const hh = Number(compact[1]);
  const mm = Number(compact[2]);
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return null;
  }
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

export interface DatePickerProps {
  /** ISO local date (`YYYY-MM-DD`) or empty string when unset. */
  readonly value: string;
  readonly onChange: (nextIsoDate: string) => void;
  readonly placeholder?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly clearable?: boolean | undefined;
  readonly size?: "xs" | "sm" | "default" | undefined;
  readonly align?: "start" | "center" | "end" | undefined;
  readonly className?: string | undefined;
  readonly testId?: string | undefined;
}

const TRIGGER_SIZE_CLASSES: Readonly<Record<"xs" | "sm" | "default", string>> = {
  xs: "h-7 px-2 text-xs gap-1.5",
  sm: "h-8 px-2.5 text-xs gap-1.5",
  default: "h-9 px-3 text-sm gap-2",
};

/**
 * Skin-aware Control UI DatePicker backed by `@ctrl-ui/react/ui/calendar` (`react-day-picker`).
 * Replaces browser-native `<input type="date">` popups everywhere in Inkade Web.
 */
export function DatePicker({
  value,
  onChange,
  placeholder,
  ariaLabel,
  disabled = false,
  clearable = true,
  size = "sm",
  align = "start",
  className,
  testId,
}: DatePickerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const [open, setOpen] = useState(false);

  const selectedDate = useMemo(() => parseLocalIsoDate(value), [value]);
  const [month, setMonth] = useState<Date>(() => selectedDate ?? new Date());

  useEffect(() => {
    if (open) {
      setMonth(selectedDate ?? new Date());
    }
  }, [open, selectedDate]);

  const formatters = useMemo(() => {
    const captionFmt = new Intl.DateTimeFormat(locale, { year: "numeric", month: "long" });
    const weekdayFmt = new Intl.DateTimeFormat(locale, {
      weekday: locale.startsWith("zh") ? "narrow" : "short",
    });
    return {
      formatCaption: (d: Date) => captionFmt.format(d),
      formatWeekdayName: (d: Date) => weekdayFmt.format(d),
    };
  }, [locale]);

  const resolvedPlaceholder = placeholder ?? t("common.pickDate");

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <div className={cn("relative inline-flex min-w-0 items-center", className)}>
        <PopoverTrigger
          render={
            <button
              aria-label={ariaLabel ?? resolvedPlaceholder}
              className={cn(
                "inline-flex w-full min-w-0 cursor-pointer items-center justify-between rounded-[var(--radius-control)] border border-input bg-background text-left font-normal text-foreground transition-colors hover:border-foreground/25 focus-visible:border-[var(--border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--border-focus)]/30 disabled:pointer-events-none disabled:opacity-50",
                TRIGGER_SIZE_CLASSES[size],
                clearable && value && !disabled && "pr-7",
              )}
              data-slot="inkade-date-picker-trigger"
              data-testid={testId}
              disabled={disabled}
              type="button"
            />
          }
        >
          <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
            <CalendarIcon className="size-3.5 shrink-0 text-muted-foreground" />
            {value ? (
              <span className="truncate font-mono tabular-nums text-foreground">{value}</span>
            ) : (
              <span className="truncate text-muted-foreground">{resolvedPlaceholder}</span>
            )}
          </span>
        </PopoverTrigger>
        {clearable && value && !disabled ? (
          <button
            aria-label={t("common.clear")}
            className="absolute right-1.5 inline-flex size-5 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            onClick={(e) => {
              e.stopPropagation();
              onChange("");
            }}
            type="button"
          >
            <CloseIcon className="size-3" />
          </button>
        ) : null}
      </div>

      <PopoverPopup align={align} className="w-auto" sideOffset={6} viewportClassName="p-3">
        <div className="flex flex-col gap-2.5" data-slot="inkade-date-picker-popup">
          <Calendar
            className="p-0"
            formatters={formatters}
            mode="single"
            month={month}
            onMonthChange={setMonth}
            onSelect={(day) => {
              if (!day) return;
              onChange(formatLocalIsoDate(day));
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
                onChange(formatLocalIsoDate(today));
                setOpen(false);
              }}
              size="xs"
              type="button"
              variant="ghost"
            >
              {t("common.today")}
            </Button>
            {clearable && value ? (
              <Button
                onClick={() => {
                  onChange("");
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

export interface TimePickerProps {
  /** 24h time (`HH:mm`) or empty string when unset. */
  readonly value: string;
  readonly onChange: (nextTimeHm: string) => void;
  readonly placeholder?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly clearable?: boolean | undefined;
  readonly stepMinutes?: 15 | 30 | undefined;
  readonly size?: "xs" | "sm" | "default" | undefined;
  readonly align?: "start" | "center" | "end" | undefined;
  readonly className?: string | undefined;
  readonly testId?: string | undefined;
}

function buildTimeSlots(stepMinutes: 15 | 30): readonly string[] {
  const slots: string[] = [];
  for (let mins = 6 * 60; mins <= 23 * 60 + 45; mins += stepMinutes) {
    if (mins >= 24 * 60) break;
    const hh = String(Math.floor(mins / 60)).padStart(2, "0");
    const mm = String(mins % 60).padStart(2, "0");
    slots.push(`${hh}:${mm}`);
  }
  return slots;
}

/**
 * Skin-aware TimePicker with keyboard `HH:mm` input + quick time-slot grid.
 * Replaces browser-native `<input type="time">` pickers across Inkade Web.
 */
export function TimePicker({
  value,
  onChange,
  placeholder = "--:--",
  ariaLabel,
  disabled = false,
  clearable = true,
  stepMinutes = 30,
  size = "sm",
  align = "end",
  className,
  testId,
}: TimePickerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const activeSlotRef = useRef<HTMLButtonElement | null>(null);
  const slots = useMemo(() => buildTimeSlots(stepMinutes), [stepMinutes]);

  useEffect(() => {
    setDraft(value);
  }, [value, open]);

  useEffect(() => {
    if (!open) return;
    if (typeof requestAnimationFrame === "function") {
      const id = requestAnimationFrame(() => {
        activeSlotRef.current?.scrollIntoView({ block: "nearest" });
      });
      return () => cancelAnimationFrame(id);
    }
    return undefined;
  }, [open]);

  const commitDraft = (): void => {
    const normalized = normalizeTimeHmInput(draft);
    if (normalized === null) {
      setDraft(value);
      return;
    }
    if (normalized !== value) {
      onChange(normalized);
    }
    setOpen(false);
  };

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <div className={cn("relative inline-flex min-w-0 items-center", className)}>
        <PopoverTrigger
          render={
            <button
              aria-label={ariaLabel ?? t("common.pickTime")}
              className={cn(
                "inline-flex w-full min-w-0 cursor-pointer items-center justify-between rounded-[var(--radius-control)] border border-input bg-background text-left font-mono tabular-nums text-foreground transition-colors hover:border-foreground/25 focus-visible:border-[var(--border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--border-focus)]/30 disabled:pointer-events-none disabled:opacity-50",
                TRIGGER_SIZE_CLASSES[size],
                clearable && value && !disabled && "pr-7",
              )}
              data-slot="inkade-time-picker-trigger"
              data-testid={testId}
              disabled={disabled}
              type="button"
            />
          }
        >
          <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
            <ClockCircleIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className={cn("truncate", !value && "text-muted-foreground")}>
              {value || placeholder}
            </span>
          </span>
        </PopoverTrigger>
        {clearable && value && !disabled ? (
          <button
            aria-label={t("common.clear")}
            className="absolute right-1.5 inline-flex size-5 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            onClick={(e) => {
              e.stopPropagation();
              onChange("");
            }}
            type="button"
          >
            <CloseIcon className="size-3" />
          </button>
        ) : null}
      </div>

      <PopoverPopup align={align} className="w-60" sideOffset={6} viewportClassName="p-2.5">
        <div className="flex flex-col gap-2" data-slot="inkade-time-picker-popup">
          <div className="flex items-center gap-1.5">
            <Input
              aria-label={ariaLabel ?? t("common.pickTime")}
              className="flex-1 font-mono text-xs tabular-nums"
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitDraft();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setOpen(false);
                }
              }}
              placeholder={t("common.timeInputHint")}
              size="sm"
              type="text"
              value={draft}
            />
            {clearable && value ? (
              <Button
                onClick={() => {
                  onChange("");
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

          <div className="grid max-h-48 grid-cols-3 gap-1 overflow-y-auto pr-0.5">
            {slots.map((slot) => {
              const isSelected = slot === value;
              const isDefaultFocus = !value && slot === "09:00";
              return (
                <button
                  className={cn(
                    "cursor-pointer rounded-[var(--radius-menu-item)] px-2 py-1 text-center font-mono text-xs tabular-nums transition-colors",
                    isSelected
                      ? "bg-primary text-primary-foreground font-medium"
                      : "text-foreground/85 hover:bg-accent hover:text-accent-foreground",
                  )}
                  key={slot}
                  onClick={() => {
                    onChange(slot);
                    setOpen(false);
                  }}
                  ref={isSelected || isDefaultFocus ? activeSlotRef : undefined}
                  type="button"
                >
                  {slot}
                </button>
              );
            })}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
