import {
  DEFAULT_ROW_GESTURE_CONTRACT,
  getSwipeActionSpecs,
  TASK_PRIORITIES,
  type AdeThreadBinding,
  type ProjectRecord,
  type TaskPriority,
  type TaskRecord,
  type WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { CalendarMinimalisticIcon } from "@solar-icons/react-native/linear/calendar-minimalistic";
import { CheckCircleIcon } from "@solar-icons/react-native/linear/check-circle";
import { NotesMinimalisticIcon } from "@solar-icons/react-native/linear/notes-minimalistic";
import { RepeatIcon } from "@solar-icons/react-native/linear/repeat";
import { SliderVerticalMinimalisticIcon } from "@solar-icons/react-native/linear/slider-vertical-minimalistic";
import { StarsMinimalisticIcon } from "@solar-icons/react-native/linear/stars-minimalistic";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  MobileRow,
  MobileTaskCheckbox,
  NativeInlineMarkdown,
} from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import {
  classifyTaskDateTone,
  getTaskEffectiveDate,
  isTaskOverdue,
  isTaskRecordDone,
  resolveTaskPriorityLabelKey,
  resolveTaskRowMicroIndicators,
  type MobileTaskListRow,
  type TaskDateVisualTone,
  type TaskProjectionItem,
} from "./task-helpers.ts";
import { TaskDualTrackCapsules, WorkflowStateBadge } from "./TaskMetaBadges.tsx";

export interface TaskListRowItemProps {
  readonly row: MobileTaskListRow;
  readonly todayIso: string;
  readonly canWrite?: boolean | undefined;
  readonly workflowState?: WorkflowStateRecord | null | undefined;
  readonly project?: ProjectRecord | null | undefined;
  readonly assigneeName?: string | null | undefined;
  readonly delegatedBinding?: AdeThreadBinding | null | undefined;
  readonly onSelectTask: (taskId: string) => void;
  readonly onToggleDone: (task: TaskRecord, isCompleted: boolean) => void;
  readonly onDeferTomorrow: (task: TaskRecord) => void;
  readonly onOpenQuickActions: (task: TaskRecord) => void;
}

function resolveTaskDateTextColor(
  tone: TaskDateVisualTone,
  isCompleted: boolean,
  theme: MobileTheme,
): string {
  if (!isCompleted && (tone === "overdue" || tone === "today")) return theme.colors.todayFlag;
  return theme.colors.mutedForeground;
}

function resolvePriorityDotColor(priority: TaskPriority, theme: MobileTheme): string {
  if (priority === TASK_PRIORITIES.byKey.P1) return theme.colors.todayFlag;
  if (priority === TASK_PRIORITIES.byKey.P2) return theme.colors.warning;
  if (priority === TASK_PRIORITIES.byKey.P3) return theme.colors.actionTint;
  return theme.colors.statusIconForeground;
}

function TaskSectionHeaderRow({
  row,
}: {
  readonly row: Extract<MobileTaskListRow, { readonly kind: "header" }>;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const captionStyle = {
    fontSize: theme.typography.caption.fontSize,
    lineHeight: theme.typography.caption.lineHeight,
    fontWeight: "600" as const,
    color: theme.colors.mutedForeground,
  };

  return (
    <View
      style={[
        styles.sectionHeader,
        {
          backgroundColor: theme.colors.canvas,
          borderBottomColor: theme.colors.hairline,
        },
      ]}
    >
      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
        style={captionStyle}
      >
        {t(row.titleKey)}
      </Text>
      <Text
        maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
        style={[theme.typography.tabularNums, captionStyle]}
      >
        {String(row.count)}
      </Text>
    </View>
  );
}

function TaskRowMetadata({
  task,
  todayIso,
  isCompleted,
  workflowState,
  project,
  assigneeName,
  delegatedBinding,
}: {
  readonly task: TaskProjectionItem;
  readonly todayIso: string;
  readonly isCompleted: boolean;
  readonly workflowState?: WorkflowStateRecord | null | undefined;
  readonly project?: ProjectRecord | null | undefined;
  readonly assigneeName?: string | null | undefined;
  readonly delegatedBinding?: AdeThreadBinding | null | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const effectiveDate = getTaskEffectiveDate(task);
  const priorityKey = resolveTaskPriorityLabelKey(task.priority);
  const dateVisualTone = classifyTaskDateTone(effectiveDate, todayIso, isCompleted);
  const isTodayOrOverdue =
    !isCompleted && (dateVisualTone === "overdue" || dateVisualTone === "today");
  const dateTextColor = resolveTaskDateTextColor(dateVisualTone, isCompleted, theme);
  const dateLabel = effectiveDate === todayIso ? t("mobile.daily.today") : effectiveDate;
  const priorityTextColor =
    !isCompleted && task.priority === TASK_PRIORITIES.byKey.P1 ? theme.colors.todayFlag : theme.colors.mutedForeground;
  const microKinds = resolveTaskRowMicroIndicators(task);
  const microIconColor = isCompleted
    ? theme.colors.mutedForeground
    : theme.colors.statusIconForeground;

  return (
    <View style={styles.metaCol}>
      <View style={styles.metaRow}>
        <View style={styles.metaItemsGroup}>
          {workflowState ? <WorkflowStateBadge state={workflowState} compact /> : null}
          {task.taskKey ? (
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
              style={[styles.metaText, theme.typography.tabularNums, { color: theme.colors.mutedForeground }]}
            >
              {task.taskKey}
            </Text>
          ) : null}
          {dateLabel ? (
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
              style={[
                theme.typography.tabularNums,
                styles.metaText,
                { color: dateTextColor, fontWeight: isTodayOrOverdue ? "500" : "400" },
              ]}
            >
              {dateLabel}
            </Text>
          ) : null}
          {priorityKey ? (
            <View style={styles.priorityMeta}>
              <View style={[styles.priorityDot, { backgroundColor: resolvePriorityDotColor(task.priority, theme) }]} />
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
                style={[styles.metaText, { color: priorityTextColor, fontWeight: "500" }]}
              >
                {t(priorityKey)}
              </Text>
            </View>
          ) : null}
          {project ? (
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
              style={[styles.metaText, styles.projectMetaText, { color: theme.colors.mutedForeground }]}
            >
              {project.name}
            </Text>
          ) : null}
        </View>

        {microKinds.length > 0 ? (
          <View testID={`task-row-${task.id}-micro-indicators`} style={styles.microIndicatorsRow}>
            {microKinds.map((kind) => {
              if (kind === "note") {
                return <NotesMinimalisticIcon key="note" size={13} color={microIconColor} />;
              }
              if (kind === "recurrence") {
                return <RepeatIcon key="recurrence" size={13} color={microIconColor} />;
              }
              return <StarsMinimalisticIcon key="delegate" size={13} color={theme.colors.actionTint} />;
            })}
          </View>
        ) : null}
      </View>

      {task.assigneeId || task.delegatedBindingId ? (
        <TaskDualTrackCapsules
          task={task}
          assigneeName={assigneeName}
          delegatedBinding={delegatedBinding}
          compact
        />
      ) : null}
    </View>
  );
}

export function TaskListRowItem({
  row,
  todayIso,
  canWrite = true,
  workflowState,
  project,
  assigneeName,
  delegatedBinding,
  onSelectTask,
  onToggleDone,
  onDeferTomorrow,
  onOpenQuickActions,
}: TaskListRowItemProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  if (row.kind === "header") {
    return <TaskSectionHeaderRow row={row} />;
  }

  const task = row.item;
  const isCompleted = isTaskRecordDone(task, workflowState);
  const overdue = isTaskOverdue(task, todayIso);
  const checkboxLabel = t("tasks.toggleTaskAria", { title: task.title });

  const leftSwipeActions = canWrite
    ? getSwipeActionSpecs("task", "left").map((spec) => ({
        key: spec.key,
        label: isCompleted ? t("tasks.batchReopen") : t("mobile.common.done"),
        tone: isCompleted ? ("default" as const) : spec.tone,
        icon: <CheckCircleIcon size={20} color={theme.colors.actionTintOnSolid} />,
        onPress: () => onToggleDone(task, isCompleted),
      }))
    : undefined;

  const rightSwipeActions =
    canWrite && !isCompleted
      ? getSwipeActionSpecs("task", "right").map((spec) => ({
          key: spec.key,
          label: t("mobile.daily.deferTomorrow"),
          tone: spec.tone,
          icon: <CalendarMinimalisticIcon size={20} color={theme.colors.actionTintOnSolid} />,
          onPress: () => onDeferTomorrow(task),
        }))
      : undefined;

  return (
    <MobileRow
      testID={`task-row-${row.key}`}
      surface="canvas"
      inset="none"
      title={
        <NativeInlineMarkdown
          text={task.title}
          variant="row"
          numberOfLines={2}
          muted={isCompleted}
          color={isCompleted ? theme.colors.mutedForeground : theme.colors.foreground}
          style={isCompleted ? styles.completedTitle : undefined}
        />
      }
      subtitle={
        <TaskRowMetadata
          task={task}
          todayIso={todayIso}
          isCompleted={isCompleted}
          workflowState={workflowState}
          project={project}
          assigneeName={assigneeName}
          delegatedBinding={delegatedBinding}
        />
      }
      leading={
        <MobileTaskCheckbox
          testID={`task-check-${row.key}`}
          checked={isCompleted}
          disabled={!canWrite}
          overdue={overdue}
          accessibilityLabel={checkboxLabel}
          onPress={() => onToggleDone(task, isCompleted)}
          style={styles.checkboxLead}
        />
      }
      onPress={() => {
        if (DEFAULT_ROW_GESTURE_CONTRACT.tap === "open_detail") onSelectTask(row.key);
      }}
      onLongPress={
        canWrite
          ? () => {
              if (DEFAULT_ROW_GESTURE_CONTRACT.longPress === "open_quick_actions") {
                onOpenQuickActions(task);
              }
            }
          : undefined
      }
      trailing={
        canWrite ? (
          <Pressable
            testID={`task-quick-action-${row.key}`}
            accessibilityRole="button"
            accessibilityLabel={t("mobile.tasks.quickActionsAria", { title: task.title })}
            hitSlop={8}
            onPress={() => onOpenQuickActions(task)}
            style={({ pressed }) => [styles.quickActionBtn, { opacity: pressed ? 0.55 : 1 }]}
          >
            <SliderVerticalMinimalisticIcon size={18} color={theme.colors.statusIconForeground} />
          </Pressable>
        ) : undefined
      }
      leftSwipeActions={leftSwipeActions}
      rightSwipeActions={rightSwipeActions}
    />
  );
}

const styles = StyleSheet.create({
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: 28,
    paddingBottom: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  metaCol: { gap: 4, marginTop: 2 },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  metaItemsGroup: {
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    minWidth: 0,
  },
  metaText: { fontSize: 12.5, lineHeight: 17 },
  projectMetaText: { flexShrink: 1 },
  priorityMeta: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 },
  priorityDot: { width: 6, height: 6, borderRadius: 3 },
  microIndicatorsRow: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 },
  checkboxLead: {},
  quickActionBtn: { minWidth: 36, minHeight: 44, alignItems: "center", justifyContent: "center" },
  completedTitle: { textDecorationLine: "line-through" },
});
