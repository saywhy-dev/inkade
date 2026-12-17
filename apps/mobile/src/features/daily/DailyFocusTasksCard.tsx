import {
  type TaskId,
  type TaskRecord,
  type WorkflowStateId,
  type WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeWorkflowStates, useLocalFirstTaskMutations } from "@inkade/sdk/react";
import React, { useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Circle, Svg } from "react-native-svg";
import {
  MobileEmptyState,
  MobileRow,
  MobileSectionHeader,
  MobileTaskCheckbox,
  NativeInlineMarkdown,
} from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useMobileWriteAccess } from "../../lib/useMobileWriteAccess.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { enrichTasksForProjection, isTaskRecordDone, type TaskProjectionItem } from "../tasks/task-helpers.ts";
import { useInfiniteMobileTasks } from "../tasks/useInfiniteMobileTasks.ts";
import { useTodayLocalIso } from "../tasks/useTodayLocalIso.ts";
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
  canToggle,
  resolvedToday,
  locale,
  dateLabels,
  onToggle,
  onOpenTask,
}: {
  readonly item: TaskProjectionItem;
  readonly isChecked: boolean;
  readonly canToggle: boolean;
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
    <MobileRow
      surface="trough"
      showDivider={false}
      alignLeadingToTop
      onPress={() => onOpenTask?.(item.id)}
      leading={
        <MobileTaskCheckbox
          checked={isChecked}
          disabled={!canToggle}
          overdue={isTodayFlag}
          accessibilityLabel={t("tasks.toggleTaskAria", { title: item.title })}
          onPress={() => onToggle(item)}
        />
      }
      title={
        <NativeInlineMarkdown
          text={item.title}
          variant="row"
          numberOfLines={2}
          muted={isChecked}
          color={isChecked ? theme.colors.mutedForeground : theme.colors.foreground}
          style={isChecked ? styles.checkedTitle : undefined}
        />
      }
      subtitle={item.taskKey ?? undefined}
      trailing={
        dateBadge ? (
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
        ) : undefined
      }
    />
  );
}

function useDailyFocusTaskToggle(
  refetchTasks: () => Promise<unknown>,
  canToggleTask: (item: TaskProjectionItem) => boolean,
) {
  const { t } = useInkadeTranslation();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const taskMutations = useLocalFirstTaskMutations();
  const [optimisticDoneIds, setOptimisticDoneIds] = useState<ReadonlySet<string>>(() => new Set());
  const toggleSeqRef = useRef<Map<string, number>>(new Map());

  const handleToggleTask = async (item: TaskProjectionItem): Promise<void> => {
    if (!canToggleTask(item)) return;
    const taskKey = item.id;
    const currentlyChecked = isTaskRecordDone(item) || optimisticDoneIds.has(taskKey);
    const nextChecked = !currentlyChecked;
    const toggleSeq = (toggleSeqRef.current.get(taskKey) ?? 0) + 1;
    toggleSeqRef.current.set(taskKey, toggleSeq);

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
    } catch (error) {
      if (toggleSeqRef.current.get(taskKey) === toggleSeq) {
        toggleSeqRef.current.delete(taskKey);
        setOptimisticDoneIds((prev) => {
          const next = new Set(prev);
          if (currentlyChecked) next.add(taskKey);
          else next.delete(taskKey);
          return next;
        });
      }
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
      return;
    }

    // Once the server/local replica query has refreshed, drop the optimistic override so a later
    // cross-tab uncomplete/reopen renders from authoritative task data instead of a stale check.
    try {
      await refetchTasks();
    } catch {
      // Best-effort refresh: the completed mutation already succeeded, so never roll it back.
    }
    if (toggleSeqRef.current.get(taskKey) !== toggleSeq) return;
    toggleSeqRef.current.delete(taskKey);
    setOptimisticDoneIds((prev) => {
      if (!prev.has(taskKey)) return prev;
      const next = new Set(prev);
      next.delete(taskKey);
      return next;
    });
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
  const [expanded, setExpanded] = useState(true);

  const tasksQuery = useInfiniteMobileTasks({ includeCompleted: true });
  const workflowQuery = useInkadeWorkflowStates();
  const taskWriteAccess = useMobileWriteAccess({ entityType: "task" });
  const canToggleTask = (item: TaskProjectionItem): boolean =>
    taskWriteAccess.canWrite && taskWriteAccess.canWriteInSpace(item.spaceId);
  const workflowStatesById = useMemo(
    () => new Map<WorkflowStateId, WorkflowStateRecord>((workflowQuery.data ?? []).map((wf) => [wf.id, wf])),
    [workflowQuery.data],
  );
  const projectedTasks = useMemo(
    () => enrichTasksForProjection(tasksQuery.tasks, workflowStatesById),
    [tasksQuery.tasks, workflowStatesById],
  );
  const { optimisticDoneIds, handleToggleTask } = useDailyFocusTaskToggle(
    () => tasksQuery.refetch(),
    canToggleTask,
  );
  const fallbackToday = useTodayLocalIso();
  const resolvedToday = todayDate ?? fallbackToday;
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

  return (
    <View style={styles.section}>
      <MobileSectionHeader
        tone="eyebrow"
        title={isViewingToday ? t("mobile.daily.focusTasks") : t("mobile.daily.dayFocusTasks")}
        toggleAccessibilityLabel={t("daily.toggleTodosAria")}
        icon={<DailyFocusProgressRing progress={focusProgress} />}
        collapsible
        collapsed={!expanded}
        onToggleCollapse={() => setExpanded((prev) => !prev)}
        actionLabel={t("mobile.library.viewTasks")}
        onAction={onOpenTasks}
      />

      {expanded ? (
        <View style={styles.listWrap}>
          {focusTasks.length === 0 ? (
            <MobileEmptyState compact title={t("mobile.daily.noTasksToday")} />
          ) : (
            focusTasks.map((item: TaskRecord) => (
              <DailyFocusTaskRow
                key={item.id}
                item={item}
                isChecked={isTaskRecordDone(item) || optimisticDoneIds.has(item.id)}
                canToggle={canToggleTask(item)}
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
  progressWrap: { flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 0 },
  countText: { fontSize: 12.5, lineHeight: 16, fontWeight: "600" },
  listWrap: { paddingTop: 2 },
  checkedTitle: { textDecorationLine: "line-through", opacity: 0.72 },
  dateBadgeRow: { flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 0, marginTop: 2 },
  dateUrgencyDot: { width: 6, height: 6, borderRadius: 3 },
  dateFlagText: { fontSize: 12.5, lineHeight: 18, fontWeight: "600" },
});
