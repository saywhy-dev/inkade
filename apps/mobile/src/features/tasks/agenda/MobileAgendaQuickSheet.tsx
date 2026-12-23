/**
 * Lightweight bottom sheet for a tapped timeblock: inline completion, quick date/time/
 * duration rescheduling, moving back to the unscheduled pool, and escalation to the full
 * task detail. Every action applies immediately so the grid reflects it without a save step.
 */
import type { WorkflowStateId, WorkflowStateRecord } from "@inkade/core";
import { buildClearTaskSchedulePatch } from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import React, { useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";
import { MobileBottomSheet, MobileButton, MobileChip } from "../../../components/native/index.ts";
import { useMobileTheme } from "../../../theme/ThemeProvider.tsx";
import {
  AGENDA_DEFAULT_DURATION_MIN,
  AGENDA_DAY_END_MIN,
  AGENDA_DAY_START_MIN,
  snapAgendaMinute,
  type AgendaSchedulePatch,
} from "./agenda-geometry.ts";
import {
  formatAgendaDuration,
  formatAgendaRangeLabel,
  formatAgendaTimeRange,
} from "./agenda-format.ts";
import { shiftAgendaIsoDate, type AgendaTaskInput } from "./agenda-entries.ts";
import { resolveAgendaTaskAccent } from "./agenda-palette.ts";
import {
  computeNextWeekIsoDate,
  computeTomorrowIsoDate,
  filterWorkflowStatesForTaskScope,
} from "../task-helpers.ts";
import { TaskQuickSheetSection, TaskSharedQuickActions } from "../TaskSharedQuickActions.tsx";

const TIME_PRESETS = [9 * 60, 14 * 60, 19 * 60] as const;
const TIME_PRESET_KEYS = [
  "mobile.agenda.morning",
  "mobile.agenda.afternoon",
  "mobile.agenda.evening",
] as const;
const DURATION_CHOICES = [30, 60, 120] as const;
const DURATION_KEYS = [
  "mobile.agenda.duration30",
  "mobile.agenda.duration60",
  "mobile.agenda.duration120",
] as const;
const MS_PER_DAY = 86_400_000;

function resolveDurationStart(startMin: number, durationMin: number): number {
  return Math.max(AGENDA_DAY_START_MIN, Math.min(startMin, AGENDA_DAY_END_MIN - durationMin));
}

function parseUtcDayMs(isoDate: string): number | null {
  const parts = isoDate.split("-").map(Number);
  const year = parts[0];
  const month = parts[1];
  const day = parts[2];
  if (year === undefined || month === undefined || day === undefined) return null;
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null;
  return Date.UTC(year, month - 1, day);
}

function resolveShiftedAllDayEndDate(
  prevStart: string | null,
  prevEnd: string | null | undefined,
  nextStart: string,
): string | null {
  if (!prevStart || !prevEnd || prevEnd <= prevStart) return null;
  const startMs = parseUtcDayMs(prevStart);
  const endMs = parseUtcDayMs(prevEnd);
  if (startMs === null || endMs === null) return null;
  const deltaDays = Math.round((endMs - startMs) / MS_PER_DAY);
  return deltaDays > 0 ? shiftAgendaIsoDate(nextStart, deltaDays) : null;
}

function resolveAgendaQuickSheetSubtitle(options: {
  readonly task: AgendaTaskInput | null;
  readonly isAllDay: boolean;
  readonly rangeDates: readonly string[];
  readonly effectiveDate: string;
  readonly timedStart: number;
  readonly durationMin: number;
  readonly locale: string;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}): string {
  if (!options.task) return "";
  if (options.isAllDay) {
    return `${formatAgendaRangeLabel(options.rangeDates, options.locale)} · ${options.t(
      "mobile.agenda.allDayBadge",
    )}`;
  }
  return `${formatAgendaRangeLabel([options.effectiveDate], options.locale)} · ${formatAgendaTimeRange(
    options.t,
    options.timedStart,
    Math.min(AGENDA_DAY_END_MIN, options.timedStart + options.durationMin),
  )}`;
}

export interface MobileAgendaQuickSheetProps {
  readonly visible: boolean;
  readonly task: AgendaTaskInput | null;
  readonly workflowStates?: readonly WorkflowStateRecord[] | undefined;
  readonly scheduledDate: string | null;
  readonly scheduledEndDate?: string | null | undefined;
  readonly startMin: number | null;
  readonly locale: string;
  readonly todayIso: string;
  readonly onClose: () => void;
  readonly onToggleDone: (taskId: string, completed: boolean) => void;
  readonly onChangeStatus?: ((taskId: string, statusId: WorkflowStateId) => void) | undefined;
  readonly onReschedule: (taskId: string, patch: AgendaSchedulePatch) => void;
  readonly onOpenDetails: (taskId: string) => void;
}

export function MobileAgendaQuickSheet({
  visible,
  task,
  workflowStates = [],
  scheduledDate,
  scheduledEndDate = null,
  startMin,
  locale,
  todayIso,
  onClose,
  onToggleDone,
  onChangeStatus,
  onReschedule,
  onOpenDetails,
}: MobileAgendaQuickSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const tomorrowIso = useMemo(() => computeTomorrowIsoDate(todayIso), [todayIso]);
  const nextWeekIso = useMemo(() => computeNextWeekIsoDate(todayIso), [todayIso]);
  const scopedWorkflowStates = useMemo(
    () =>
      task
        ? filterWorkflowStatesForTaskScope(workflowStates, task.spaceId, task.projectId)
        : [],
    [task, workflowStates],
  );
  const durationMin = task?.durationMin ?? AGENDA_DEFAULT_DURATION_MIN;
  const accent = task
    ? resolveAgendaTaskAccent(task.priority, task.completed, theme)
    : theme.colors.statusIconForeground;
  const effectiveDate = scheduledDate ?? todayIso;
  const isMultiDay = Boolean(scheduledDate && scheduledEndDate && scheduledEndDate > scheduledDate);
  const isAllDay = startMin === null || isMultiDay;
  const timedStart = startMin ?? 9 * 60;
  const rangeDates =
    isMultiDay && scheduledDate && scheduledEndDate
      ? [scheduledDate, scheduledEndDate]
      : [effectiveDate];
  const subtitle = resolveAgendaQuickSheetSubtitle({
    task,
    isAllDay,
    rangeDates,
    effectiveDate,
    timedStart,
    durationMin,
    locale,
    t,
  });

  const applyPatch = (patch: AgendaSchedulePatch): void => {
    if (!task) return;
    onReschedule(task.id, patch);
  };

  const shiftStart = (deltaMin: number): void => {
    applyPatch({
      scheduledDate: effectiveDate,
      scheduledStartMin: resolveDurationStart(
        snapAgendaMinute(timedStart + deltaMin),
        durationMin,
      ),
      durationMin,
    });
  };

  const handleMoveToPool = (): void => {
    applyPatch(buildClearTaskSchedulePatch());
    onClose();
  };

  const handleOpenDetails = (): void => {
    if (!task) return;
    onOpenDetails(task.id);
  };

  return (
    <MobileBottomSheet
      visible={visible && task !== null}
      onClose={onClose}
      detent="half"
      testID="agenda-quick-sheet"
      title={task?.title ?? t("mobile.agenda.quickSheetTitle")}
      subtitle={subtitle}
    >
      {task ? (
        <View style={styles.body}>
          <TaskSharedQuickActions
            completed={task.completed}
            completeDotColor={accent}
            completeTestID="agenda-quick-complete"
            unscheduleTestID="agenda-quick-unschedule"
            unscheduleLabel={t("mobile.agenda.moveToPool")}
            unscheduleTone="destructive"
            onToggleDone={() => onToggleDone(task.id, task.completed)}
            onUnschedule={handleMoveToPool}
            workflowStates={scopedWorkflowStates}
            statusId={task.statusId}
            statusTestIDPrefix="agenda-quick-status-"
            onChangeStatus={
              onChangeStatus ? (statusId) => onChangeStatus(task.id, statusId) : undefined
            }
            todayLabel={t("mobile.agenda.today")}
            scheduledDate={effectiveDate}
            todayIso={todayIso}
            tomorrowIso={tomorrowIso}
            nextWeekIso={nextWeekIso}
            scheduleTestIDPrefix="agenda-quick-"
            onSelectDate={(dateIso) => {
              if (isAllDay) {
                applyPatch({
                  scheduledDate: dateIso,
                  scheduledEndDate: resolveShiftedAllDayEndDate(
                    scheduledDate,
                    scheduledEndDate,
                    dateIso,
                  ),
                  scheduledStartMin: null,
                  durationMin: null,
                });
                return;
              }
              applyPatch({
                scheduledDate: dateIso,
                scheduledStartMin: timedStart,
                durationMin,
              });
            }}
          />

          <TaskQuickSheetSection label={t("mobile.agenda.customTime")}>
            <MobileChip
              testID="agenda-quick-all-day"
              label={t("mobile.agenda.allDayBadge")}
              selected={isAllDay}
              onPress={() =>
                applyPatch({
                  scheduledDate: effectiveDate,
                  scheduledEndDate: isMultiDay ? scheduledEndDate : null,
                  scheduledStartMin: null,
                  durationMin: null,
                })
              }
            />
            {TIME_PRESETS.map((preset, index) => (
              <MobileChip
                key={TIME_PRESET_KEYS[index]}
                testID={`agenda-quick-time-${preset}`}
                label={t(TIME_PRESET_KEYS[index] ?? "mobile.agenda.morning")}
                selected={!isAllDay && startMin === preset}
                onPress={() =>
                  applyPatch({
                    scheduledDate: effectiveDate,
                    scheduledEndDate: null,
                    scheduledStartMin: preset,
                    durationMin,
                  })
                }
              />
            ))}
            {!isAllDay ? (
              <>
                <MobileChip
                  testID="agenda-quick-earlier"
                  label={t("mobile.agenda.earlier30")}
                  onPress={() => shiftStart(-30)}
                />
                <MobileChip
                  testID="agenda-quick-later"
                  label={t("mobile.agenda.later30")}
                  onPress={() => shiftStart(30)}
                />
              </>
            ) : null}
          </TaskQuickSheetSection>

          {!isAllDay ? (
            <TaskQuickSheetSection label={t("mobile.agenda.durationLabel")}>
              {DURATION_CHOICES.map((choice, index) => (
                <MobileChip
                  key={DURATION_KEYS[index]}
                  testID={`agenda-quick-duration-${choice}`}
                  label={t(DURATION_KEYS[index] ?? "mobile.agenda.duration30")}
                  selected={durationMin === choice}
                  onPress={() =>
                    applyPatch({
                      scheduledDate: effectiveDate,
                      scheduledStartMin: resolveDurationStart(timedStart, choice),
                      durationMin: choice,
                    })
                  }
                />
              ))}
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.15}
                style={[styles.hint, { color: theme.colors.mutedForeground }]}
              >
                {formatAgendaDuration(t, durationMin)}
              </Text>
            </TaskQuickSheetSection>
          ) : null}

          <MobileButton
            variant="primary"
            minHeight={46}
            label={t("mobile.agenda.openDetails")}
            onPress={handleOpenDetails}
          />
        </View>
      ) : null}
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 16, paddingBottom: 24 },
  hint: { fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums"] },
});
