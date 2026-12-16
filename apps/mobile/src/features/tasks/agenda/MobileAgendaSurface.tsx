/**
 * Presentational Agenda composition: range header, the untimed/all-day strip, the native
 * hourly timeline, the unscheduled-pool floating entry, and both bottom sheets.
 */
import type { WorkflowStateId, WorkflowStateRecord } from "@inkade/core";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { ClockCircleIcon } from "@solar-icons/react-native/linear/clock-circle";
import { LockIcon } from "@solar-icons/react-native/linear/lock";
import React, { useCallback, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MobileChip, MobileEmptyState } from "../../../components/native/index.ts";
import { useMobileTheme } from "../../../theme/ThemeProvider.tsx";
import {
  AGENDA_DAY_END_MIN,
  AGENDA_DAY_START_MIN,
  AGENDA_DEFAULT_DURATION_MIN,
  AGENDA_WORK_END_MIN,
  AGENDA_WORK_START_MIN,
  findAgendaFreeStartMin,
  type AgendaRangeMode,
  type AgendaSchedulePatch,
} from "./agenda-geometry.ts";
import { formatAgendaRangeLabel } from "./agenda-format.ts";
import type { AgendaExternalEventInput, AgendaTaskInput } from "./agenda-entries.ts";
import {
  buildAgendaProjection,
  countAgendaTimedEntries,
  stepAgendaFocusDate,
} from "./agenda-layout.ts";
import {
  resolveAgendaExternalAccent,
  resolveAgendaTaskAccent,
  withAlpha,
} from "./agenda-palette.ts";
import { MobileAgendaQuickSheet } from "./MobileAgendaQuickSheet.tsx";
import { MobileAgendaRangeHeader } from "./MobileAgendaRangeHeader.tsx";
import { MobileAgendaTimeline } from "./MobileAgendaTimeline.tsx";
import { MobileAgendaUnscheduledSheet } from "./MobileAgendaUnscheduledSheet.tsx";

export interface MobileAgendaSurfaceProps {
  readonly tasks: readonly AgendaTaskInput[];
  readonly events: readonly AgendaExternalEventInput[];
  readonly todayIso: string;
  readonly nowMinute: number | null;
  readonly mode: AgendaRangeMode;
  readonly focusDate: string;
  readonly workflowStates?: readonly WorkflowStateRecord[] | undefined;
  readonly onChangeMode: (mode: AgendaRangeMode) => void;
  readonly onChangeFocusDate: (date: string) => void;
  readonly onToggleDone: (taskId: string, completed: boolean) => void;
  readonly onChangeStatus?: ((taskId: string, statusId: WorkflowStateId) => void) | undefined;
  readonly onReschedule: (taskId: string, patch: AgendaSchedulePatch) => void;
  readonly onCreateAt: (date: string, startMin: number) => void;
  readonly onOpenTaskDetail: (taskId: string) => void;
}

export function MobileAgendaSurface({
  tasks,
  events,
  todayIso,
  nowMinute,
  mode,
  focusDate,
  workflowStates = [],
  onChangeMode,
  onChangeFocusDate,
  onToggleDone,
  onChangeStatus,
  onReschedule,
  onCreateAt,
  onOpenTaskDetail,
}: MobileAgendaSurfaceProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [poolVisible, setPoolVisible] = useState(false);

  const projection = useMemo(
    () => buildAgendaProjection({ focusDate, mode, todayIso, tasks, events }),
    [events, focusDate, mode, tasks, todayIso],
  );
  const rangeLabel = formatAgendaRangeLabel(projection.range.dates, locale);
  const timedCount = countAgendaTimedEntries(projection);
  const untimedEntries = useMemo(
    () =>
      projection.days.flatMap((day) =>
        day.untimed.map((entry) => ({ key: entry.key, day, entry })),
      ),
    [projection.days],
  );
  const selectedTask = selectedTaskId
    ? (tasks.find((task) => task.id === selectedTaskId) ?? null)
    : null;

  const handleStep = useCallback(
    (direction: -1 | 1) => {
      onChangeFocusDate(stepAgendaFocusDate(focusDate, mode, direction));
    },
    [focusDate, mode, onChangeFocusDate],
  );

  const handleScheduleFromPool = useCallback(
    (taskId: string) => {
      const task = tasks.find((candidate) => candidate.id === taskId);
      if (!task) return;
      const day =
        projection.days.find((candidate) => candidate.date === focusDate) ?? projection.days[0];
      if (!day) return;
      const duration = task.durationMin ?? AGENDA_DEFAULT_DURATION_MIN;
      const earliest =
        day.isToday && nowMinute !== null
          ? Math.max(AGENDA_WORK_START_MIN, nowMinute)
          : AGENDA_WORK_START_MIN;
      const workStart = findAgendaFreeStartMin(day.timed, {
        durationMin: duration,
        earliestMin: earliest,
        latestMin: AGENDA_WORK_END_MIN,
      });
      const fallbackEarliest =
        day.isToday && nowMinute !== null
          ? Math.max(AGENDA_DAY_START_MIN, nowMinute)
          : AGENDA_DAY_START_MIN;
      const anywhereStart =
        workStart ??
        findAgendaFreeStartMin(day.timed, {
          durationMin: duration,
          earliestMin: fallbackEarliest,
          latestMin: AGENDA_DAY_END_MIN,
        });
      setPoolVisible(false);
      onReschedule(taskId, {
        scheduledDate: day.date,
        scheduledStartMin: anywhereStart ?? AGENDA_WORK_START_MIN,
        durationMin: duration,
      });
    },
    [focusDate, nowMinute, onReschedule, projection.days, tasks],
  );

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.canvas }]}>
      <MobileAgendaRangeHeader
        mode={mode}
        focusDate={focusDate}
        todayIso={todayIso}
        rangeLabel={rangeLabel}
        onChangeMode={onChangeMode}
        onChangeFocusDate={onChangeFocusDate}
        onStep={handleStep}
      />

      {untimedEntries.length > 0 ? (
        <View style={styles.untimedTray}>
          <Text
            maxFontSizeMultiplier={1.15}
            style={[
              styles.untimedLabel,
              { color: theme.colors.mutedForeground, paddingHorizontal: theme.spacing.screenX },
            ]}
          >
            {t("mobile.agenda.untimedTitle")}
          </Text>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={[
              styles.untimedContent,
              { paddingHorizontal: theme.spacing.screenX },
            ]}
          >
            {untimedEntries.map(({ key, day, entry }) => {
              const isExternal = entry.kind === "external";
              const accent = isExternal
                ? resolveAgendaExternalAccent(entry.color, theme)
                : resolveAgendaTaskAccent(entry.priority ?? "none", entry.completed, theme);
              const label = entry.allDay
                ? `${entry.title} · ${t("mobile.agenda.allDayBadge")}`
                : entry.title;
              return (
                <MobileChip
                  key={key}
                  testID={`agenda-untimed-${key}`}
                  label={mode === "three-day" ? `${day.date.slice(5)} · ${label}` : label}
                  dotColor={accent}
                  icon={
                    isExternal ? <LockIcon size={11} color={theme.colors.mutedForeground} /> : null
                  }
                  accessibilityLabel={
                    isExternal ? `${label} · ${t("mobile.agenda.externalReadOnly")}` : label
                  }
                />
              );
            })}
          </ScrollView>
        </View>
      ) : null}

      {timedCount === 0 ? (
        <MobileEmptyState compact title={t("mobile.agenda.emptyDay")} />
      ) : null}

      <MobileAgendaTimeline
        projection={projection}
        locale={locale}
        nowMinute={nowMinute}
        onPressTask={onOpenTaskDetail}
        onLongPressTask={setSelectedTaskId}
        onToggleDone={onToggleDone}
        onCreateAt={onCreateAt}
        onSwipeRange={handleStep}
      />

      <Pressable
        testID="agenda-unscheduled-btn"
        accessibilityRole="button"
        accessibilityLabel={t("mobile.agenda.unscheduledButton", {
          count: projection.pool.length,
        })}
        onPress={() => setPoolVisible(true)}
        style={({ pressed }) => [
          styles.poolButton,
          {
            bottom: Math.max(insets.bottom, 12) + 12,
            right: theme.spacing.screenX,
            backgroundColor: withAlpha(
              theme.isDark ? theme.colors.elevatedSurface : theme.colors.surface,
              0.98,
            ),
            borderColor: theme.colors.surfaceRim,
            opacity: pressed ? 0.82 : 1,
            shadowColor: theme.colors.foreground,
          },
        ]}
      >
        <ClockCircleIcon size={15} color={theme.colors.actionTint} />
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
          style={[styles.poolLabel, { color: theme.colors.foreground }]}
        >
          {t("mobile.agenda.unscheduledButton", { count: projection.pool.length })}
        </Text>
      </Pressable>

      <MobileAgendaQuickSheet
        visible={selectedTask !== null}
        task={selectedTask}
        workflowStates={workflowStates}
        scheduledDate={selectedTask?.scheduledDate ?? null}
        startMin={selectedTask?.scheduledStartMin ?? null}
        locale={locale}
        todayIso={todayIso}
        onClose={() => setSelectedTaskId(null)}
        onToggleDone={onToggleDone}
        onChangeStatus={onChangeStatus}
        onReschedule={onReschedule}
        onOpenDetails={onOpenTaskDetail}
      />
      <MobileAgendaUnscheduledSheet
        visible={poolVisible}
        tasks={projection.pool}
        onClose={() => setPoolVisible(false)}
        onScheduleTask={handleScheduleFromPool}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  untimedTray: { gap: 5, paddingBottom: 6 },
  untimedLabel: { fontSize: 11, lineHeight: 14, fontWeight: "600", textTransform: "uppercase" },
  untimedContent: { gap: 6, alignItems: "center" },
  poolButton: {
    position: "absolute",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 40,
    paddingHorizontal: 14,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    shadowOpacity: 0.16,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  poolLabel: { fontSize: 13, lineHeight: 17, fontWeight: "600" },
});
