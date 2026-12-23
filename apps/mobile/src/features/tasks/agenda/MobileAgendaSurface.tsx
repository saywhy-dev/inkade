/**
 * Presentational Agenda composition: range header, the untimed/all-day strip, the native
 * hourly timeline, the unscheduled-pool floating entry, and both bottom sheets.
 */
import type { WorkflowStateId, WorkflowStateRecord } from "@inkade/core";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { LockIcon } from "@solar-icons/react-native/linear/lock";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  MOBILE_NATIVE_I18N_KEYS,
  MobileChip,
  MobileEmptyState,
  useSerialSheetTransition,
} from "../../../components/native/index.ts";
import { triggerOutcomeHaptic } from "../../../lib/haptics.ts";
import { computeFloatingDockClearance } from "../../../shell/tab-fab-visibility.ts";
import { useAppStore } from "../../../store/app-store.ts";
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
} from "./agenda-palette.ts";
import { MobileAgendaQuickSheet } from "./MobileAgendaQuickSheet.tsx";
import { MobileAgendaRangeHeader } from "./MobileAgendaRangeHeader.tsx";
import { MobileAgendaTimeline } from "./MobileAgendaTimeline.tsx";
import { MobileAgendaUnscheduledPool } from "./MobileAgendaUnscheduledSheet.tsx";

export interface MobileAgendaSurfaceProps {
  readonly tasks: readonly AgendaTaskInput[];
  readonly unscheduledTasks?: readonly AgendaTaskInput[] | undefined;
  readonly unscheduledTotal?: number | undefined;
  readonly unscheduledHasMore?: boolean | undefined;
  readonly unscheduledLoadingMore?: boolean | undefined;
  readonly onLoadMoreUnscheduled?: (() => void) | undefined;
  readonly events: readonly AgendaExternalEventInput[];
  readonly todayIso: string;
  readonly nowMinute: number | null;
  readonly mode: AgendaRangeMode;
  readonly activePane?: "timeline" | "unscheduled" | undefined;
  readonly focusDate: string;
  readonly workflowStates?: readonly WorkflowStateRecord[] | undefined;
  readonly canCreate?: boolean | undefined;
  readonly canWriteTask?: ((taskId: string) => boolean) | undefined;
  readonly onChangeMode: (mode: AgendaRangeMode) => void;
  readonly onChangeFocusDate: (date: string) => void;
  readonly onRequestTimeline?: (() => void) | undefined;
  readonly onToggleDone: (taskId: string, completed: boolean) => void;
  readonly onChangeStatus?: ((taskId: string, statusId: WorkflowStateId) => void) | undefined;
  readonly onReschedule: (taskId: string, patch: AgendaSchedulePatch) => void;
  readonly onCreateAt: (date: string, startMin: number) => void;
  readonly onOpenTaskDetail: (taskId: string) => void;
}

export function MobileAgendaSurface({
  tasks,
  unscheduledTasks,
  unscheduledTotal,
  unscheduledHasMore = false,
  unscheduledLoadingMore = false,
  onLoadMoreUnscheduled,
  events,
  todayIso,
  nowMinute,
  mode,
  activePane = "timeline",
  focusDate,
  workflowStates = [],
  canCreate = true,
  canWriteTask,
  onChangeMode,
  onChangeFocusDate,
  onRequestTimeline,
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
  const bottomDockClearance = computeFloatingDockClearance(insets.bottom);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const [sheetTaskId, setSheetTaskId] = useState<string | null>(null);
  const [sheetMode, setSheetMode] = useState<"quick" | "escalate" | null>(null);
  const activeSheet = useSerialSheetTransition(sheetMode);

  useEffect(() => {
    if (activeSheet !== "escalate") return;
    const targetId = sheetTaskId;
    setSheetMode(null);
    setSheetTaskId(null);
    if (targetId) onOpenTaskDetail(targetId);
  }, [activeSheet, onOpenTaskDetail, sheetTaskId]);

  const openQuickSheet = useCallback(
    (taskId: string): void => {
      if (canWriteTask && !canWriteTask(taskId)) return;
      setSheetTaskId(taskId);
      setSheetMode("quick");
    },
    [canWriteTask],
  );

  const handleTapTaskBlock = useCallback(
    (taskId: string): void => {
      if (canWriteTask && !canWriteTask(taskId)) {
        onOpenTaskDetail(taskId);
        return;
      }
      openQuickSheet(taskId);
    },
    [canWriteTask, onOpenTaskDetail, openQuickSheet],
  );

  const closeQuickSheet = useCallback((): void => {
    setSheetMode(null);
    setSheetTaskId(null);
  }, []);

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
  const selectedTask = sheetTaskId
    ? (tasks.find((task) => task.id === sheetTaskId) ?? null)
    : null;

  const handleStep = useCallback(
    (direction: -1 | 1) => {
      onChangeFocusDate(stepAgendaFocusDate(focusDate, mode, direction));
    },
    [focusDate, mode, onChangeFocusDate],
  );

  const poolTasks = unscheduledTasks ?? projection.pool;

  const handleScheduleFromPool = useCallback(
    (taskId: string) => {
      const task =
        unscheduledTasks?.find((candidate) => candidate.id === taskId) ??
        tasks.find((candidate) => candidate.id === taskId);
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
      if (anywhereStart === null) {
        void triggerOutcomeHaptic(hapticsEnabled, "warning");
        showToast({
          message: t(MOBILE_NATIVE_I18N_KEYS.agenda.noFreeSlotWarning),
          tone: "warning",
        });
        onRequestTimeline?.();
        return;
      }
      onReschedule(taskId, {
        scheduledDate: day.date,
        scheduledStartMin: anywhereStart,
        durationMin: duration,
      });
      onRequestTimeline?.();
    },
    [
      focusDate,
      hapticsEnabled,
      nowMinute,
      onRequestTimeline,
      onReschedule,
      projection.days,
      showToast,
      t,
      tasks,
      unscheduledTasks,
    ],
  );

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.canvas }]}>
      {activePane !== "unscheduled" ? (
        <MobileAgendaRangeHeader
          mode={mode}
          focusDate={focusDate}
          todayIso={todayIso}
          rangeLabel={rangeLabel}
          onChangeMode={onChangeMode}
          onChangeFocusDate={onChangeFocusDate}
          onStep={handleStep}
        />
      ) : null}

      {activePane === "unscheduled" ? (
        <View style={styles.root}>
          <MobileAgendaUnscheduledPool
            tasks={poolTasks}
            targetDate={focusDate}
            todayIso={todayIso}
            onChangeTargetDate={onChangeFocusDate}
            canWriteTask={canWriteTask}
            onScheduleTask={handleScheduleFromPool}
          />
          {unscheduledHasMore && onLoadMoreUnscheduled ? (
            <View
              style={[
                styles.loadMoreBar,
                {
                  paddingHorizontal: theme.spacing.screenX,
                  paddingBottom: bottomDockClearance,
                  borderTopColor: theme.colors.hairline,
                  backgroundColor: theme.colors.canvas,
                },
              ]}
            >
              {typeof unscheduledTotal === "number" ? (
                <Text
                  maxFontSizeMultiplier={1.2}
                  style={[styles.loadMoreMeta, { color: theme.colors.mutedForeground }]}
                >
                  {t("tasks.loadedOfTotal", { loaded: poolTasks.length, total: unscheduledTotal })}
                </Text>
              ) : null}
              <Pressable
                testID="agenda-unscheduled-load-more"
                accessibilityRole="button"
                accessibilityLabel={
                  unscheduledLoadingMore ? t("tasks.loadingMore") : t("tasks.loadMore")
                }
                disabled={unscheduledLoadingMore}
                onPress={onLoadMoreUnscheduled}
                style={({ pressed }) => {
                  let opacity = 1;
                  if (unscheduledLoadingMore) opacity = 0.6;
                  else if (pressed) opacity = 0.8;
                  return [
                    styles.loadMoreBtn,
                    {
                      backgroundColor: theme.colors.subtleSurface,
                      borderColor: theme.colors.surfaceRim,
                      opacity,
                    },
                  ];
                }}
              >
                <Text
                  maxFontSizeMultiplier={1.2}
                  style={[styles.loadMoreLabel, { color: theme.colors.foreground }]}
                >
                  {unscheduledLoadingMore ? t("tasks.loadingMore") : t("tasks.loadMore")}
                </Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      ) : (
        <>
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
                  const taskChipId = !isExternal ? entry.taskId : null;
                  const canWriteChip = taskChipId ? (canWriteTask?.(taskChipId) ?? true) : false;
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
                      onPress={taskChipId ? () => handleTapTaskBlock(taskChipId) : undefined}
                      onLongPress={
                        taskChipId && canWriteChip ? () => openQuickSheet(taskChipId) : undefined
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
            canCreate={canCreate}
            canWriteTask={canWriteTask}
            onPressTask={handleTapTaskBlock}
            onLongPressTask={openQuickSheet}
            onToggleDone={onToggleDone}
            onCreateAt={onCreateAt}
            onSwipeRange={handleStep}
          />
        </>
      )}

      <MobileAgendaQuickSheet
        visible={activeSheet === "quick" && selectedTask !== null}
        task={selectedTask}
        workflowStates={workflowStates}
        scheduledDate={selectedTask?.scheduledDate ?? null}
        scheduledEndDate={selectedTask?.scheduledEndDate ?? null}
        startMin={selectedTask?.scheduledStartMin ?? null}
        locale={locale}
        todayIso={todayIso}
        onClose={closeQuickSheet}
        onToggleDone={onToggleDone}
        onChangeStatus={onChangeStatus}
        onReschedule={onReschedule}
        onOpenDetails={(taskId) => {
          setSheetTaskId(taskId);
          setSheetMode("escalate");
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  untimedTray: { gap: 5, paddingBottom: 6 },
  untimedLabel: { fontSize: 11, lineHeight: 14, fontWeight: "600", textTransform: "uppercase" },
  untimedContent: { gap: 6, alignItems: "center" },
  loadMoreBar: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 10,
    gap: 6,
    alignItems: "center",
  },
  loadMoreMeta: { fontSize: 12, lineHeight: 16 },
  loadMoreBtn: {
    minHeight: 40,
    minWidth: 160,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  loadMoreLabel: { fontSize: 13.5, lineHeight: 18, fontWeight: "600" },
});
