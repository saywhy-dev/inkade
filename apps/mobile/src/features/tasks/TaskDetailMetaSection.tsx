import type {
  AdeThreadBinding,
  ProjectRecord,
  TaskPriority,
  TaskRecord,
  WorkflowStateId,
  WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { CalendarMinimalisticIcon } from "@solar-icons/react-native/linear/calendar-minimalistic";
import { FlagIcon } from "@solar-icons/react-native/linear/flag";
import React from "react";
import { ScrollView, StyleSheet, Text, View, type StyleProp, type TextStyle } from "react-native";
import { MobileChip } from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import {
  classifyTaskDateTone,
  getTaskEffectiveDate,
  resolveTaskPriorityLabelKey,
  type TaskDateVisualTone,
} from "./task-helpers.ts";
import { TaskDualTrackCapsules } from "./TaskMetaBadges.tsx";

const PRIORITY_CHOICES: readonly TaskPriority[] = ["p1", "p2", "p3", "p4", "none"];

function resolveDetailDateIconColor(tone: TaskDateVisualTone, theme: MobileTheme): string {
  if (tone === "overdue" || tone === "today") return theme.colors.todayFlag;
  return theme.colors.statusIconForeground;
}

function resolvePriorityFlagColor(
  priority: TaskPriority,
  selected: boolean,
  theme: MobileTheme,
): string {
  if (priority === "p1") return theme.colors.destructive;
  if (selected) return theme.colors.actionTint;
  return theme.colors.statusIconForeground;
}

function TaskDetailStatusAndProjectSection({
  task,
  project,
  workflowStates,
  sectionLabelStyle,
  onChangeStatus,
  onFilterByProject,
}: {
  readonly task: TaskRecord;
  readonly project?: ProjectRecord | null | undefined;
  readonly workflowStates: readonly WorkflowStateRecord[];
  readonly sectionLabelStyle: StyleProp<TextStyle>;
  readonly onChangeStatus?: ((task: TaskRecord, statusId: WorkflowStateId) => void) | undefined;
  readonly onFilterByProject?: ((project: ProjectRecord) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      {workflowStates.length > 0 && onChangeStatus ? (
        <View style={styles.section}>
          <Text maxFontSizeMultiplier={1.2} style={sectionLabelStyle}>
            {t("tasks.workflowStatusLabel")}
          </Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <View style={styles.horizontalRow}>
              {workflowStates.map((wf) => (
                <MobileChip
                  key={wf.id}
                  label={wf.name}
                  selected={task.statusId === wf.id}
                  onPress={() => onChangeStatus(task, wf.id)}
                />
              ))}
            </View>
          </ScrollView>
        </View>
      ) : null}

      {project ? (
        <View style={styles.section}>
          <Text maxFontSizeMultiplier={1.2} style={sectionLabelStyle}>
            {t("tasks.projectLabel")}
          </Text>
          <View style={styles.chipsRow}>
            <MobileChip
              testID="task-detail-project-chip"
              label={`${project.keyPrefix} · ${project.name}`}
              tone="accent"
              onPress={onFilterByProject ? () => onFilterByProject(project) : undefined}
            />
          </View>
        </View>
      ) : null}
    </>
  );
}

function TaskDetailPrioritySection({
  task,
  theme,
  sectionLabelStyle,
  onChangePriority,
}: {
  readonly task: TaskRecord;
  readonly theme: MobileTheme;
  readonly sectionLabelStyle: StyleProp<TextStyle>;
  readonly onChangePriority: (task: TaskRecord, priority: TaskPriority) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <View style={styles.section}>
      <Text maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier} style={sectionLabelStyle}>
        {t("mobile.library.taskPriority")}
      </Text>
      <View style={styles.chipsRow}>
        {PRIORITY_CHOICES.map((priority) => {
          const selected = task.priority === priority;
          const shortKey = resolveTaskPriorityLabelKey(priority);
          return (
            <MobileChip
              key={priority}
              label={shortKey ? t(shortKey) : t("tasks.priorityShortNone")}
              selected={selected}
              tone={priority === "p1" ? "destructive" : "default"}
              icon={
                priority !== "none" ? (
                  <FlagIcon size={14} color={resolvePriorityFlagColor(priority, selected, theme)} />
                ) : undefined
              }
              onPress={() => onChangePriority(task, priority)}
            />
          );
        })}
      </View>
    </View>
  );
}

export function TaskDetailMetaSection({
  task,
  todayIso,
  isCompleted,
  project,
  workflowStates,
  assigneeName,
  delegatedBinding,
  onDeferTomorrow,
  onChangePriority,
  onChangeStatus,
  onOpenDelegate,
  onFilterByProject,
}: {
  readonly task: TaskRecord;
  readonly todayIso: string;
  readonly isCompleted: boolean;
  readonly project?: ProjectRecord | null | undefined;
  readonly workflowStates: readonly WorkflowStateRecord[];
  readonly assigneeName?: string | null | undefined;
  readonly delegatedBinding?: AdeThreadBinding | null | undefined;
  readonly onDeferTomorrow: (task: TaskRecord) => void;
  readonly onChangePriority: (task: TaskRecord, priority: TaskPriority) => void;
  readonly onChangeStatus?: ((task: TaskRecord, statusId: WorkflowStateId) => void) | undefined;
  readonly onOpenDelegate?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onFilterByProject?: ((project: ProjectRecord) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const effectiveDate = getTaskEffectiveDate(task);
  const visualDateTone = classifyTaskDateTone(effectiveDate, todayIso, isCompleted);
  const isDueTodayOrOverdue =
    !isCompleted && (visualDateTone === "overdue" || visualDateTone === "today");

  let dateLabel = t("mobile.library.tasksNoDate");
  if (effectiveDate) {
    dateLabel = effectiveDate === todayIso ? t("mobile.daily.today") : effectiveDate;
  }

  const sectionLabelStyle = [
    styles.sectionLabel,
    {
      fontSize: theme.typography.caption.fontSize,
      lineHeight: theme.typography.caption.lineHeight,
      color: theme.colors.mutedForeground,
    },
  ];

  return (
    <>
      <TaskDetailStatusAndProjectSection
        task={task}
        project={project}
        workflowStates={workflowStates}
        sectionLabelStyle={sectionLabelStyle}
        onChangeStatus={onChangeStatus}
        onFilterByProject={onFilterByProject}
      />

      {task.assigneeId || task.delegatedBindingId ? (
        <View style={styles.section}>
          <Text maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier} style={sectionLabelStyle}>
            {t("tasks.delegateSectionTitle")}
          </Text>
          <TaskDualTrackCapsules
            task={task}
            assigneeName={assigneeName}
            delegatedBinding={delegatedBinding}
            onPressDelegate={onOpenDelegate}
          />
        </View>
      ) : null}

      <View style={styles.section}>
        <Text maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier} style={sectionLabelStyle}>
          {t("mobile.library.taskDueDate")}
        </Text>
        <View style={styles.chipsRow}>
          <View style={styles.bareDateRow}>
            <CalendarMinimalisticIcon size={16} color={resolveDetailDateIconColor(visualDateTone, theme)} />
            <Text
              maxFontSizeMultiplier={1.25}
              style={[
                styles.bareDateLabel,
                theme.typography.tabularNums,
                {
                  color: isDueTodayOrOverdue ? theme.colors.todayFlag : theme.colors.foreground,
                  fontWeight: isDueTodayOrOverdue ? "600" : "500",
                },
              ]}
            >
              {dateLabel}
            </Text>
          </View>
          {!isCompleted ? (
            <MobileChip
              label={t("mobile.daily.deferTomorrow")}
              tone="accent"
              onPress={() => onDeferTomorrow(task)}
            />
          ) : null}
        </View>
      </View>

      <TaskDetailPrioritySection
        task={task}
        theme={theme}
        sectionLabelStyle={sectionLabelStyle}
        onChangePriority={onChangePriority}
      />
    </>
  );
}

const styles = StyleSheet.create({
  section: { gap: 8 },
  sectionLabel: { fontWeight: "600" },
  horizontalRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  chipsRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 },
  bareDateRow: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 36, paddingHorizontal: 2 },
  bareDateLabel: { fontSize: 14.5, lineHeight: 20 },
});
