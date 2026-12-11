import {
  todayLocalDateString,
  type TaskId,
  type TaskRecord,
  type WorkflowStateId,
  type WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeWorkflowStates, useLocalFirstTaskMutations } from "@inkade/sdk/react";
import { AltArrowDownIcon } from "@solar-icons/react-native/linear/alt-arrow-down";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import React, { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Circle, Svg } from "react-native-svg";
import { MobileTaskCheckbox, NativeInlineMarkdown } from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { enrichTasksForProjection, isTaskRecordDone, type TaskProjectionItem } from "../tasks/task-helpers.ts";
import { useInfiniteMobileTasks } from "../tasks/useInfiniteMobileTasks.ts";
import {
  computeDailyFocusProgress,
  resolveDailyTaskDateBadge,
  selectDailyFocusTasks,
  type DailyFocusProgress,
} from "./daily-helpers.ts";

const PROGRESS_RING_SIZE = 16;
const PROGRESS_RING_STROKE = 2;
const PROGRESS_RING_RADIUS = (PROGRESS_RING_SIZE - PROGRESS_RING_STROKE) / 2;
const PROGRESS_RING_CIRCUMFERENCE = 2 * Math.PI * PROGRESS_RING_RADIUS;

export interface DailyFocusTasksCardProps {
  readonly selectedDate: string;
  readonly todayDate?: string | undefined;
  readonly isViewingToday?: boolean | undefined;
  readonly onOpenTasks: () => void;
  readonly onOpenTask?: ((taskId: TaskId) => void) | undefined;
}

function DailyFocusProgressRing({
  progress,
}: {
  readonly progress: DailyFocusProgress;
}): React.ReactElement | null {
  const { theme } = useMobileTheme();
  if (progress.total <= 0) return null;

  const ringTrackColor = theme.isDark ? "rgba(255, 255, 255, 0.28)" : "rgba(15, 23, 42, 0.10)";
  const ringStrokeColor =
    progress.completed >= progress.total ? theme.colors.success : theme.colors.actionTint;
  const ringDashOffset = PROGRESS_RING_CIRCUMFERENCE * (1 - progress.ratio);

  return (
    <View testID="daily-focus-progress-ring" style={styles.progressWrap}>
      <Svg width={PROGRESS_RING_SIZE} height={PROGRESS_RING_SIZE}>
        <Circle
          cx={PROGRESS_RING_SIZE / 2}
          cy={PROGRESS_RING_SIZE / 2}
          r={PROGRESS_RING_RADIUS}
          stroke={ringTrackColor}
          strokeWidth={PROGRESS_RING_STROKE}
          fill="none"
        />
        {progress.ratio > 0 ? (
          <Circle
            cx={PROGRESS_RING_SIZE / 2}
            cy={PROGRESS_RING_SIZE / 2}
            r={PROGRESS_RING_RADIUS}
            stroke={ringStrokeColor}
            strokeWidth={PROGRESS_RING_STROKE}
            strokeDasharray={PROGRESS_RING_CIRCUMFERENCE}
            strokeDashoffset={ringDashOffset}
            strokeLinecap="round"
            rotation={-90}
            origin={`${PROGRESS_RING_SIZE / 2}, ${PROGRESS_RING_SIZE / 2}`}
            fill="none"
          />
        ) : null}
      </Svg>
      <Text
        maxFontSizeMultiplier={1.2}
        style={[styles.countText, theme.typography.tabularNums, { color: theme.colors.mutedForeground }]}
      >
        {`${progress.completed}/${progress.total}`}
      </Text>
    </View>
  );
}

function DailyFocusTaskRow({
  item,
  isChecked,
  resolvedToday,
  locale,
  dateLabels,
  onToggle,
  onOpenTask,
}: {
  readonly item: TaskProjectionItem;
  readonly isChecked: boolean;
  readonly resolvedToday: string;
  readonly locale: string;
  readonly dateLabels: { readonly today: string; readonly yesterday: string; readonly tomorrow: string };
  readonly onToggle: (item: TaskProjectionItem) => void;
  readonly onOpenTask?: ((taskId: TaskId) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const dateBadge = resolveDailyTaskDateBadge({
    dueDate: item.dueDate,
    scheduledDate: item.scheduledDate,
    todayDate: resolvedToday,
    isChecked,
    locale,
    labels: dateLabels,
  });
  const isTodayFlag = dateBadge?.tone === "todayFlag";

  return (
    <View style={styles.taskRow}>
      <MobileTaskCheckbox
        checked={isChecked}
        overdue={isTodayFlag}
        accessibilityLabel={t("tasks.toggleTaskAria", { title: item.title })}
        onPress={() => onToggle(item)}
        style={styles.checkboxLead}
      />
      <Pressable
        accessibilityRole="button"
        onPress={() => onOpenTask?.(item.id)}
        style={({ pressed }) => [styles.taskBody, pressed ? { opacity: 0.72 } : undefined]}
      >
        <View style={styles.taskBodyContent}>
          <NativeInlineMarkdown
            text={item.title}
            variant="row"
            numberOfLines={2}
            muted={isChecked}
            color={isChecked ? theme.colors.mutedForeground : theme.colors.foreground}
            style={isChecked ? styles.checkedTitle : undefined}
          />
          {item.taskKey ? (
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.2}
              style={[styles.taskSource, { color: theme.colors.mutedForeground }]}
            >
              {item.taskKey}
            </Text>
          ) : null}
        </View>
        {dateBadge ? (
          <View style={styles.dateBadgeRow}>
            {isTodayFlag ? (
              <View style={[styles.dateUrgencyDot, { backgroundColor: theme.colors.todayFlag }]} />
            ) : null}
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.15}
              style={[
                styles.dateFlagText,
                theme.typography.tabularNums,
                { color: isTodayFlag ? theme.colors.todayFlag : theme.colors.mutedForeground },
              ]}
            >
              {dateBadge.text}
            </Text>
          </View>
        ) : null}
      </Pressable>
    </View>
  );
}

function useDailyFocusTaskToggle(refetchTasks: () => Promise<unknown>) {
  const { t } = useInkadeTranslation();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const taskMutations = useLocalFirstTaskMutations();
  const [optimisticDoneIds, setOptimisticDoneIds] = useState<ReadonlySet<string>>(() => new Set());

  const handleToggleTask = async (item: TaskProjectionItem): Promise<void> => {
    const taskKey = item.id;
    const currentlyChecked = isTaskRecordDone(item) || optimisticDoneIds.has(taskKey);
    const nextChecked = !currentlyChecked;

    void triggerOutcomeHaptic(hapticsEnabled, "success");
    setOptimisticDoneIds((prev) => {
      const next = new Set(prev);
      if (nextChecked) next.add(taskKey);
      else next.delete(taskKey);
      return next;
    });

    try {
      await taskMutations.complete.mutateAsync({
        taskId: item.id,
        completed: nextChecked,
        baseVersion: item.version,
      });
      void refetchTasks();
    } catch (error) {
      setOptimisticDoneIds((prev) => {
        const next = new Set(prev);
        if (currentlyChecked) next.add(taskKey);
        else next.delete(taskKey);
        return next;
      });
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    }
  };

  return { optimisticDoneIds, handleToggleTask };
}

export function DailyFocusTasksCard({
  selectedDate,
  todayDate,
  isViewingToday = true,
  onOpenTasks,
  onOpenTask,
}: DailyFocusTasksCardProps): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const locale = i18n.language || "en-US";
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const [expanded, setExpanded] = useState(true);

  const tasksQuery = useInfiniteMobileTasks({ includeCompleted: true });
  const workflowQuery = useInkadeWorkflowStates();
  const workflowStatesById = useMemo(
    () => new Map<WorkflowStateId, WorkflowStateRecord>((workflowQuery.data ?? []).map((wf) => [wf.id, wf])),
    [workflowQuery.data],
  );
  const projectedTasks = useMemo(
    () => enrichTasksForProjection(tasksQuery.tasks, workflowStatesById),
    [tasksQuery.tasks, workflowStatesById],
  );
  const { optimisticDoneIds, handleToggleTask } = useDailyFocusTaskToggle(() => tasksQuery.refetch());
  const resolvedToday = useMemo(() => todayDate ?? todayLocalDateString(), [todayDate]);
  const dateLabels = useMemo(
    () => ({
      today: t("mobile.daily.today"),
      yesterday: t("mobile.daily.yesterday"),
      tomorrow: t("mobile.daily.tomorrow"),
    }),
    [t],
  );
  const focusTasks = useMemo(
    () => selectDailyFocusTasks(projectedTasks, selectedDate, 5),
    [projectedTasks, selectedDate],
  );
  const focusProgress = useMemo(
    () => computeDailyFocusProgress(projectedTasks, selectedDate, optimisticDoneIds),
    [optimisticDoneIds, projectedTasks, selectedDate],
  );
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;

  return (
    <View style={styles.section}>
      <View style={styles.headerRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("daily.toggleTodosAria")}
          accessibilityState={{ expanded }}
          hitSlop={4}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            setExpanded((prev) => !prev);
          }}
          style={({ pressed }) => [styles.headerToggle, pressed ? { opacity: 0.7 } : undefined]}
        >
          <Text
            maxFontSizeMultiplier={1.25}
            style={[styles.headerTitle, { color: theme.colors.mutedForeground }]}
          >
            {isViewingToday ? t("mobile.daily.focusTasks") : t("mobile.daily.dayFocusTasks")}
          </Text>
          <DailyFocusProgressRing progress={focusProgress} />
          {expanded ? (
            <AltArrowDownIcon size={14} color={theme.colors.statusIconForeground} />
          ) : (
            <AltArrowRightIcon size={14} color={theme.colors.statusIconForeground} />
          )}
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("mobile.library.viewTasks")}
          hitSlop={6}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            onOpenTasks();
          }}
          style={({ pressed }) => [
            styles.allTasksBtn,
            pressed ? { opacity: 0.72, transform: [{ scale: pressScale }] } : undefined,
          ]}
        >
          <Text
            maxFontSizeMultiplier={1.25}
            style={[styles.allTasksText, { color: theme.colors.actionTint }]}
          >
            {t("mobile.library.viewTasks")}
          </Text>
        </Pressable>
      </View>

      {expanded ? (
        <View style={styles.listWrap}>
          {focusTasks.length === 0 ? (
            <Text style={[styles.emptyText, { color: theme.colors.mutedForeground }]}>
              {t("mobile.daily.noTasksToday")}
            </Text>
          ) : (
            focusTasks.map((item: TaskRecord) => (
              <DailyFocusTaskRow
                key={item.id}
                item={item}
                isChecked={isTaskRecordDone(item) || optimisticDoneIds.has(item.id)}
                resolvedToday={resolvedToday}
                locale={locale}
                dateLabels={dateLabels}
                onToggle={(target) => void handleToggleTask(target)}
                onOpenTask={onOpenTask ?? (() => onOpenTasks())}
              />
            ))
          )}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 2 },
  headerRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 36 },
  headerToggle: { flex: 1, flexDirection: "row", alignItems: "center", gap: 7, minHeight: 36 },
  headerTitle: { fontSize: 13.5, lineHeight: 18, fontWeight: "600", letterSpacing: 0.1 },
  progressWrap: { flexDirection: "row", alignItems: "center", gap: 5 },
  countText: { fontSize: 12.5, lineHeight: 16, fontWeight: "600" },
  allTasksBtn: { minHeight: 36, minWidth: 44, paddingLeft: 8, alignItems: "flex-end", justifyContent: "center" },
  allTasksText: { fontSize: 13.5, lineHeight: 18, fontWeight: "600" },
  listWrap: { paddingTop: 6 },
  emptyText: { paddingVertical: 10, fontSize: 14.5, lineHeight: 20 },
  taskRow: { flexDirection: "row", alignItems: "flex-start", minHeight: 48 },
  checkboxLead: { marginLeft: -14 },
  taskBody: {
    flex: 1,
    minHeight: 48,
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
    paddingVertical: 11,
  },
  taskBodyContent: { flex: 1, gap: 2 },
  checkedTitle: { textDecorationLine: "line-through", opacity: 0.72 },
  taskSource: { fontSize: 12.5, lineHeight: 17 },
  dateBadgeRow: { flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 0, marginTop: 2 },
  dateUrgencyDot: { width: 6, height: 6, borderRadius: 3 },
  dateFlagText: { fontSize: 12.5, lineHeight: 18, fontWeight: "600" },
});
