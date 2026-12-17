import type { AgendaPreferences, AgendaSlotDensity } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Switch,
  TimePicker,
} from "@inkade/ui";
import { SettingsIcon } from "@inkade/ui/icons";
import type React from "react";
import { parseAgendaWallClock } from "./agenda-timezone.ts";

/** Curated secondary zones: the identifiers users actually plan across, not an IANA dump. */
const AGENDA_SECONDARY_TIMEZONES: readonly string[] = [
  "UTC",
  "Asia/Shanghai",
  "Asia/Tokyo",
  "Asia/Singapore",
  "Europe/London",
  "Europe/Berlin",
  "America/New_York",
  "America/Chicago",
  "America/Los_Angeles",
] as const;

const DENSITY_LABEL_KEYS = {
  compact: "tasks.agendaDensityCompact",
  standard: "tasks.agendaDensityStandard",
  comfortable: "tasks.agendaDensityComfortable",
} as const;

const TIMEZONE_OFF = "__off__";

const WORK_HOUR_STEP_MIN = 15;

function resolveWorkHoursPatch(
  patch: Partial<AgendaPreferences>,
  current: AgendaPreferences,
): Partial<AgendaPreferences> {
  const next: Partial<AgendaPreferences> = { ...patch };
  if (patch.workHoursStart !== undefined) {
    const start = parseAgendaWallClock(patch.workHoursStart) ?? parseAgendaWallClock(current.workHoursStart) ?? 0;
    const end = parseAgendaWallClock(current.workHoursEnd) ?? 18 * 60;
    if (start >= end) next.workHoursEnd = formatMinutes(start + 60);
  }
  if (patch.workHoursEnd !== undefined) {
    const start = parseAgendaWallClock(current.workHoursStart) ?? 9 * 60;
    const end = parseAgendaWallClock(patch.workHoursEnd) ?? 18 * 60;
    if (end <= start) next.workHoursStart = formatMinutes(Math.max(0, end - 60));
  }
  return next;
}

function formatMinutes(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(24 * 60 - 1, totalMinutes));
  return `${String(Math.floor(clamped / 60)).padStart(2, "0")}:${String(clamped % 60).padStart(2, "0")}`;
}

export interface AgendaViewOptionsPopoverProps {
  readonly agenda: AgendaPreferences;
  readonly onPatch: (patch: Partial<AgendaPreferences>) => void;
  readonly disabled?: boolean | undefined;
  readonly showCompletedOverride?: boolean | undefined;
  readonly statusFilterOverridesCompleted?: boolean | undefined;
}

/**
 * View options for the 40px Agenda toolbar. Every control writes straight into
 * `preferences.agenda`, so the grid re-renders from the same persisted source across reloads,
 * hosts, and the mobile shell.
 */
export function AgendaViewOptionsPopover({
  agenda,
  onPatch,
  disabled = false,
  showCompletedOverride,
  statusFilterOverridesCompleted = false,
}: AgendaViewOptionsPopoverProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const patch = (next: Partial<AgendaPreferences>): void => {
    onPatch(resolveWorkHoursPatch(next, agenda));
  };

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            aria-label={t("tasks.agendaViewOptions")}
            data-testid="agenda-view-options-trigger"
            size="icon-xs"
            title={t("tasks.agendaViewOptions")}
            type="button"
            variant="ghost"
          />
        }
      >
        <SettingsIcon className="size-3.5 text-muted-foreground" />
      </PopoverTrigger>
      <PopoverPopup align="end" className="w-72 max-w-[calc(100vw-1rem)] p-2.5">
        <div className="flex flex-col gap-2.5" data-testid="agenda-view-options">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-muted-foreground">
              {t("tasks.agendaWorkHoursLabel")}
            </span>
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              <TimePicker
                ariaLabel={t("tasks.agendaWorkHoursStart")}
                clearable={false}
                disabled={disabled}
                onChange={(value) => patch({ workHoursStart: value })}
                size="xs"
                stepMinutes={WORK_HOUR_STEP_MIN}
                testId="agenda-work-hours-start"
                value={agenda.workHoursStart}
              />
              <TimePicker
                ariaLabel={t("tasks.agendaWorkHoursEnd")}
                clearable={false}
                disabled={disabled}
                onChange={(value) => patch({ workHoursEnd: value })}
                size="xs"
                stepMinutes={WORK_HOUR_STEP_MIN}
                testId="agenda-work-hours-end"
                value={agenda.workHoursEnd}
              />
            </div>
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <span className="text-[11px] font-medium text-muted-foreground">
              {t("tasks.agendaDensityLabel")}
            </span>
            <SegmentedControl className="grid w-full grid-cols-3" size="sm">
              {(Object.keys(DENSITY_LABEL_KEYS) as AgendaSlotDensity[]).map((density) => (
                <SegmentedControlItem
                  className="min-w-0 justify-center px-1 text-[11px] sm:text-xs"
                  data-agenda-density-option={density}
                  disabled={disabled}
                  key={density}
                  onClick={() => patch({ slotDensity: density })}
                  pressed={agenda.slotDensity === density}
                >
                  {t(DENSITY_LABEL_KEYS[density])}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          </div>
          <label className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <span>{t("tasks.agendaShowWeekends")}</span>
            <Switch
              checked={agenda.showWeekends}
              disabled={disabled}
              onCheckedChange={(checked) => patch({ showWeekends: checked === true })}
            />
          </label>
          <div className="flex flex-col gap-1">
            <label className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
              <span>{t("tasks.agendaShowCompleted")}</span>
              <Switch
                checked={
                  statusFilterOverridesCompleted
                    ? (showCompletedOverride ?? agenda.showCompleted)
                    : agenda.showCompleted
                }
                data-testid="agenda-show-completed-switch"
                disabled={disabled || statusFilterOverridesCompleted}
                onCheckedChange={(checked) => patch({ showCompleted: checked === true })}
              />
            </label>
            {statusFilterOverridesCompleted ? (
              <p
                className="text-[11px] leading-snug text-muted-foreground"
                data-agenda-completed-override-hint=""
              >
                {t("tasks.agendaShowCompletedOverriddenHint")}
              </p>
            ) : null}
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <span className="text-[11px] font-medium text-muted-foreground">
              {t("tasks.agendaSecondaryTimezoneLabel")}
            </span>
            <Select
              onValueChange={(value) =>
                patch({ secondaryTimezone: !value || value === TIMEZONE_OFF ? null : value })
              }
              value={agenda.secondaryTimezone ?? TIMEZONE_OFF}
            >
              <SelectTrigger aria-label={t("tasks.agendaSecondaryTimezoneLabel")} className="h-7 w-full min-w-0 text-xs" size="sm">
                <SelectValue>
                  {agenda.secondaryTimezone ?? t("tasks.agendaTimezoneOff")}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value={TIMEZONE_OFF}>{t("tasks.agendaTimezoneOff")}</SelectItem>
                {AGENDA_SECONDARY_TIMEZONES.map((zone) => (
                  <SelectItem key={zone} value={zone}>
                    {zone}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
