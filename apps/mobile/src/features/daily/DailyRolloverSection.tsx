import {
  formatMinutesAsHm,
  type OutlineNode,
  type ProjectedYesterdayRolloverItem,
  type TaskId,
  type TaskRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { HistoryIcon } from "@solar-icons/react-native/linear/history";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { MobileButton, MobileTaskCheckbox } from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export interface DailyRolloverTasksState {
  readonly items: readonly ProjectedYesterdayRolloverItem<TaskRecord>[];
  readonly canWrite: boolean;
  readonly schedulingTaskId: TaskId | null;
  readonly completingTaskId: TaskId | null;
  readonly onScheduleToday: (task: TaskRecord) => void;
  readonly onCompleteTask: (task: TaskRecord) => void;
}

const EMPTY_ROLLOVER_TASKS: readonly ProjectedYesterdayRolloverItem<TaskRecord>[] = [];

export interface DailyRolloverSectionProps {
  readonly rolloverTodos: readonly OutlineNode[];
  readonly rolloverSourceDate?: string | null | undefined;
  readonly isPending: boolean;
  readonly onRollover: () => void;
  readonly onDismiss: () => void;
  readonly rolloverTasksState?: DailyRolloverTasksState | undefined;
  readonly onOpenTask?: ((taskId: TaskId) => void) | undefined;
}

function formatDueHint(
  originalDueDate: string | null,
  originalDueTimeMin: number | null,
): string | null {
  if (!originalDueDate) return null;
  if (originalDueTimeMin === null) return originalDueDate;
  return `${originalDueDate} ${formatMinutesAsHm(originalDueTimeMin)}`;
}

/**
 * Yesterday-incomplete rollover prompt rendered inside Daily's unified `InsetGroup surface="trough"`.
 * Keeps original unfinished/overdue tasks clearly separated from yesterday's outline todo nodes.
 */
export function DailyRolloverSection({
  rolloverTodos,
  rolloverSourceDate = null,
  isPending,
  onRollover,
  onDismiss,
  rolloverTasksState,
  onOpenTask,
}: DailyRolloverSectionProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const rolloverTasks = rolloverTasksState ? rolloverTasksState.items : EMPTY_ROLLOVER_TASKS;

  if (rolloverTasks.length === 0 && rolloverTodos.length === 0) return null;

  return (
    <View
      testID="daily-rollover-section"
      style={[styles.container, { borderTopColor: theme.colors.hairline }]}
    >
      {rolloverTasks.length > 0 ? (
        <View testID="daily-rollover-tasks-block" style={styles.block}>
          <View style={styles.headerRow}>
            <HistoryIcon size={15} color={theme.colors.actionTint} />
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.25}
              style={[styles.title, { color: theme.colors.foreground }]}
            >
              {t("daily.yesterdayRolloverTasksTitle")}
            </Text>
            <Text
              maxFontSizeMultiplier={1.2}
              style={[styles.countText, { color: theme.colors.mutedForeground }]}
            >
              {t("daily.yesterdayRolloverTasksCount", { count: rolloverTasks.length })}
            </Text>
          </View>
          <View style={styles.taskList}>
            {rolloverTasks.map((entry) => {
              const { task } = entry;
              const taskTitle = task.title || t("common.untitled");
              const originLabel =
                entry.origin === "yesterday"
                  ? t("daily.yesterdayRolloverOriginYesterday", { date: entry.sourceDate })
                  : t("daily.yesterdayRolloverOriginOverdue", { date: entry.sourceDate });
              const dueHint = formatDueHint(entry.originalDueDate, entry.originalDueTimeMin);
              const isBusy =
                rolloverTasksState?.schedulingTaskId === task.id ||
                rolloverTasksState?.completingTaskId === task.id;
              const canWrite = Boolean(rolloverTasksState?.canWrite);

              return (
                <View
                  key={entry.instanceKey}
                  testID={`daily-rollover-task-${task.id}`}
                  style={styles.taskRow}
                >
                  <View style={styles.taskTopRow}>
                    <MobileTaskCheckbox
                      checked={false}
                      disabled={!canWrite || isBusy}
                      accessibilityLabel={t("daily.completeTaskAria", { title: taskTitle })}
                      onPress={() => rolloverTasksState?.onCompleteTask(task)}
                    />
                    <Pressable
                      testID={`daily-rollover-task-open-${task.id}`}
                      accessibilityRole="button"
                      disabled={!onOpenTask}
                      onPress={() => onOpenTask?.(task.id)}
                      style={styles.taskTitleWrap}
                    >
                      <Text
                        numberOfLines={2}
                        maxFontSizeMultiplier={1.25}
                        style={[styles.taskTitle, { color: theme.colors.foreground }]}
                      >
                        {taskTitle}
                      </Text>
                    </Pressable>
                  </View>
                  <View style={styles.taskMetaRow}>
                    <View style={styles.metaLabels}>
                      <Text
                        testID={`daily-rollover-task-origin-${task.id}`}
                        maxFontSizeMultiplier={1.2}
                        style={[styles.metaText, { color: theme.colors.mutedForeground }]}
                      >
                        {originLabel}
                      </Text>
                      {dueHint ? (
                        <Text
                          testID={`daily-rollover-task-due-${task.id}`}
                          maxFontSizeMultiplier={1.2}
                          style={[styles.metaText, { color: theme.colors.todayFlag }]}
                        >
                          {t("daily.yesterdayRolloverOriginalDue", { date: dueHint })}
                        </Text>
                      ) : null}
                    </View>
                    <MobileButton
                      testID={`daily-rollover-task-schedule-${task.id}`}
                      variant="secondary"
                      size="compact"
                      loading={rolloverTasksState?.schedulingTaskId === task.id}
                      disabled={!canWrite || isBusy}
                      label={t("daily.yesterdayRolloverScheduleToday")}
                      onPress={() => rolloverTasksState?.onScheduleToday(task)}
                    />
                  </View>
                </View>
              );
            })}
          </View>
        </View>
      ) : null}

      {rolloverTodos.length > 0 ? (
        <View
          testID="daily-rollover-outline-block"
          style={[
            styles.block,
            rolloverTasks.length > 0
              ? [styles.outlineDivider, { borderTopColor: theme.colors.hairline }]
              : undefined,
          ]}
        >
          <View style={styles.headerRow}>
            <HistoryIcon size={15} color={theme.colors.actionTint} />
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.25}
              style={[styles.title, { color: theme.colors.foreground }]}
            >
              {rolloverTasks.length > 0
                ? t("daily.yesterdayRolloverOutlineTitle")
                : t("mobile.daily.rolloverTitle")}
            </Text>
            {rolloverSourceDate ? (
              <Text
                maxFontSizeMultiplier={1.2}
                style={[styles.countText, { color: theme.colors.mutedForeground }]}
              >
                {t("daily.yesterdayRolloverOutlineFromDate", { date: rolloverSourceDate })}
              </Text>
            ) : null}
          </View>

          <Text
            maxFontSizeMultiplier={1.25}
            style={[styles.description, { color: theme.colors.mutedForeground }]}
          >
            {t("mobile.daily.rolloverDescription", { count: rolloverTodos.length })}
          </Text>

          <View style={styles.actionsRow}>
            <MobileButton
              testID="daily-rollover-action-btn"
              variant="primary"
              size="compact"
              loading={isPending}
              label={t("mobile.daily.rolloverAction")}
              onPress={onRollover}
            />
            <MobileButton
              testID="daily-rollover-dismiss-btn"
              variant="ghost"
              size="compact"
              disabled={isPending}
              label={t("outline.rolloverDismiss")}
              onPress={onDismiss}
            />
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  block: {
    gap: 6,
  },
  outlineDivider: {
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  title: {
    flex: 1,
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "600",
  },
  countText: {
    fontSize: 12,
    lineHeight: 16,
  },
  description: {
    fontSize: 13,
    lineHeight: 18,
  },
  taskList: {
    gap: 8,
    paddingTop: 2,
  },
  taskRow: {
    gap: 4,
  },
  taskTopRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  taskTitleWrap: {
    flex: 1,
    paddingTop: 2,
  },
  taskTitle: {
    fontSize: 14,
    lineHeight: 19,
    fontWeight: "500",
  },
  taskMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingLeft: 32,
  },
  metaLabels: {
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  metaText: {
    fontSize: 12,
    lineHeight: 16,
  },
  actionsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingTop: 4,
  },
});
