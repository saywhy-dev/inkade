import {
  TASK_PRIORITIES,
  type AdeThreadBinding,
  type ProjectId,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type TaskPriority,
  type TaskRecord,
  type WorkflowStateId,
  type WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeProjects, useInkadeSpaces } from "@inkade/sdk/react";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { CalendarMinimalisticIcon } from "@solar-icons/react-native/linear/calendar-minimalistic";
import { FlagIcon } from "@solar-icons/react-native/linear/flag";
import { FolderIcon } from "@solar-icons/react-native/linear/folder";
import { LayersIcon } from "@solar-icons/react-native/linear/layers";
import React, { useEffect, useMemo, useState } from "react";
import { ScrollView, StyleSheet, Text, View, type StyleProp, type TextStyle } from "react-native";
import { MobileCard, MobileChip, MobileRow } from "../../components/native/index.ts";
import { selectActiveSpaces } from "../../lib/view-models.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import {
  classifyTaskDateTone,
  filterWorkflowStatesForTaskScope,
  resolveTaskPriorityLabelKey,
  type TaskDateVisualTone,
} from "./task-helpers.ts";
import { TaskInlineCalendarPicker } from "./TaskInlineCalendarPicker.tsx";
import { TaskStatusChipsRow } from "./TaskStatusChipsRow.tsx";
import { TaskDualTrackCapsules } from "./TaskMetaBadges.tsx";

function resolveDetailDateIconColor(tone: TaskDateVisualTone, theme: MobileTheme): string {
  if (tone === "overdue" || tone === "today") return theme.colors.todayFlag;
  return theme.colors.statusIconForeground;
}

function resolvePriorityFlagColor(
  priority: TaskPriority,
  selected: boolean,
  theme: MobileTheme,
): string {
  if (priority === TASK_PRIORITIES.byKey.P1) return theme.colors.destructive;
  if (selected) return theme.colors.actionTint;
  return theme.colors.statusIconForeground;
}

function TaskDetailStatusAndProjectSection({
  task,
  canWrite,
  project,
  spaces,
  projects,
  workflowStates = [],
  sectionLabelStyle,
  onChangeStatus,
  onChangeProject,
  onChangeSpace,
  onFilterByProject,
}: {
  readonly task: TaskRecord;
  readonly canWrite: boolean;
  readonly project?: ProjectRecord | null | undefined;
  readonly spaces: readonly Space[];
  readonly projects: readonly ProjectRecord[];
  readonly workflowStates?: readonly WorkflowStateRecord[] | undefined;
  readonly sectionLabelStyle: StyleProp<TextStyle>;
  readonly onChangeStatus?: ((task: TaskRecord, statusId: WorkflowStateId) => void) | undefined;
  readonly onChangeProject?: ((task: TaskRecord, projectId: ProjectId | null) => void) | undefined;
  readonly onChangeSpace?: ((task: TaskRecord, spaceId: SpaceId) => void) | undefined;
  readonly onFilterByProject?: ((project: ProjectRecord) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const [editingField, setEditingField] = useState<"space_picker" | "project_picker" | null>(null);

  useEffect(() => {
    setEditingField(null);
  }, [task.id]);

  const currentSpace = spaces.find((s) => s.id === task.spaceId) ?? null;
  const spaceProjects = useMemo(
    () => projects.filter((proj) => proj.spaceId === task.spaceId),
    [projects, task.spaceId],
  );
  const scopedWorkflowStates = useMemo(
    () => filterWorkflowStatesForTaskScope(workflowStates, task.spaceId, task.projectId),
    [task.projectId, task.spaceId, workflowStates],
  );
  const resolvedProject =
    project ?? projects.find((p) => p.id === task.projectId) ?? null;

  return (
    <>
      {scopedWorkflowStates.length > 0 && canWrite && onChangeStatus ? (
        <MobileCard surface="elevated" padding={14} style={styles.sectionCard}>
          <Text maxFontSizeMultiplier={1.2} style={sectionLabelStyle}>
            {t("tasks.workflowStatusLabel")}
          </Text>
          <TaskStatusChipsRow
            statusId={task.statusId}
            workflowStates={scopedWorkflowStates}
            onChangeStatus={(statusId) => onChangeStatus(task, statusId)}
          />
        </MobileCard>
      ) : null}

      <MobileCard surface="elevated" padding={14} style={styles.groupCard}>
        {spaces.length > 0 ? (
          <>
            <MobileRow
              testID="task-detail-space-row"
              surface="elevated"
              inset="none"
              showDivider={spaceProjects.length > 0 || Boolean(resolvedProject) || Boolean(onChangeProject) || editingField === "space_picker"}
              title={t("mobile.tasks.spaceLabel")}
              subtitle={currentSpace?.name ?? task.spaceId}
              leading={<LayersIcon size={17} color={theme.colors.statusIconForeground} />}
              trailing={
                canWrite && onChangeSpace ? (
                  <AltArrowRightIcon size={16} color={theme.colors.statusIconForeground} />
                ) : undefined
              }
              onPress={
                canWrite && onChangeSpace
                  ? () => setEditingField((prev) => (prev === "space_picker" ? null : "space_picker"))
                  : undefined
              }
            />
            {editingField === "space_picker" && canWrite && onChangeSpace ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.pickerScroll}>
                <View style={styles.pickerRow}>
                  {spaces.map((space) => (
                    <MobileChip
                      key={space.id}
                      testID={`task-detail-space-chip-${space.id}`}
                      label={space.name}
                      selected={task.spaceId === space.id}
                      onPress={() => {
                        if (space.id !== task.spaceId) onChangeSpace(task, space.id);
                        setEditingField(null);
                      }}
                    />
                  ))}
                </View>
              </ScrollView>
            ) : null}
          </>
        ) : null}

        <MobileRow
          testID="task-detail-project-row"
          surface="elevated"
          inset="none"
          showDivider={editingField === "project_picker"}
          title={t("mobile.tasks.projectLabel")}
          subtitle={
            resolvedProject
              ? `${resolvedProject.keyPrefix} · ${resolvedProject.name}`
              : t("mobile.tasks.projectNone")
          }
          leading={<FolderIcon size={17} color={theme.colors.statusIconForeground} />}
          trailing={
            canWrite && onChangeProject ? (
              <AltArrowRightIcon size={16} color={theme.colors.statusIconForeground} />
            ) : undefined
          }
          onPress={
            canWrite && onChangeProject
              ? () => setEditingField((prev) => (prev === "project_picker" ? null : "project_picker"))
              : undefined
          }
        />

        {editingField === "project_picker" && canWrite && onChangeProject ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.pickerScroll}>
            <View style={styles.pickerRow}>
              <MobileChip
                testID="task-detail-project-none"
                label={t("mobile.tasks.projectNone")}
                selected={task.projectId === null}
                onPress={() => {
                  onChangeProject(task, null);
                  setEditingField(null);
                }}
              />
              {spaceProjects.map((proj) => (
                <MobileChip
                  key={proj.id}
                  testID={`task-detail-project-chip-${proj.id}`}
                  label={`${proj.keyPrefix} · ${proj.name}`}
                  selected={task.projectId === proj.id}
                  onPress={() => {
                    onChangeProject(task, proj.id);
                    setEditingField(null);
                  }}
                />
              ))}
            </View>
          </ScrollView>
        ) : null}

        {resolvedProject && onFilterByProject ? (
          <View style={styles.filterChipWrap}>
            <MobileChip
              testID="task-detail-project-chip"
              label={`${resolvedProject.keyPrefix} · ${resolvedProject.name}`}
              tone="accent"
              onPress={() => onFilterByProject(resolvedProject)}
            />
          </View>
        ) : null}
      </MobileCard>
    </>
  );
}

function TaskDetailPrioritySection({
  task,
  canWrite,
  theme,
  sectionLabelStyle,
  onChangePriority,
}: {
  readonly task: TaskRecord;
  readonly canWrite: boolean;
  readonly theme: MobileTheme;
  readonly sectionLabelStyle: StyleProp<TextStyle>;
  readonly onChangePriority: (task: TaskRecord, priority: TaskPriority) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <MobileCard surface="elevated" padding={14} style={styles.sectionCard}>
      <Text maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier} style={sectionLabelStyle}>
        {t("mobile.library.taskPriority")}
      </Text>
      <View style={styles.chipsRow}>
        {TASK_PRIORITIES.values.map((priority) => {
          const selected = task.priority === priority;
          const shortKey = resolveTaskPriorityLabelKey(priority);
          return (
            <MobileChip
              key={priority}
              testID={`task-detail-priority-${priority}`}
              label={shortKey ? t(shortKey) : t("tasks.priorityShortNone")}
              selected={selected}
              disabled={!canWrite}
              tone={priority === TASK_PRIORITIES.byKey.P1 ? "destructive" : "default"}
              icon={
                priority !== TASK_PRIORITIES.byKey.None ? (
                  <FlagIcon size={14} color={resolvePriorityFlagColor(priority, selected, theme)} />
                ) : undefined
              }
              onPress={() => onChangePriority(task, priority)}
            />
          );
        })}
      </View>
    </MobileCard>
  );
}

export function TaskDetailMetaSection({
  task,
  canWrite = true,
  todayIso,
  isCompleted,
  project,
  spaces: spacesProp,
  projects: projectsProp,
  workflowStates = [],
  assigneeName,
  delegatedBinding,
  onDeferTomorrow,
  onUpdateDueDate,
  onUpdateScheduledDate,
  onChangePriority,
  onChangeStatus,
  onChangeProject,
  onChangeSpace,
  onOpenDelegate,
  onFilterByProject,
}: {
  readonly task: TaskRecord;
  readonly canWrite?: boolean | undefined;
  readonly todayIso: string;
  readonly isCompleted: boolean;
  readonly project?: ProjectRecord | null | undefined;
  readonly spaces?: readonly Space[] | undefined;
  readonly projects?: readonly ProjectRecord[] | undefined;
  readonly workflowStates?: readonly WorkflowStateRecord[] | undefined;
  readonly assigneeName?: string | null | undefined;
  readonly delegatedBinding?: AdeThreadBinding | null | undefined;
  readonly onDeferTomorrow: (task: TaskRecord) => void;
  readonly onUpdateDueDate?: ((task: TaskRecord, dueDate: string | null) => void) | undefined;
  readonly onUpdateScheduledDate?: ((task: TaskRecord, scheduledDate: string | null) => void) | undefined;
  readonly onChangePriority: (task: TaskRecord, priority: TaskPriority) => void;
  readonly onChangeStatus?: ((task: TaskRecord, statusId: WorkflowStateId) => void) | undefined;
  readonly onChangeProject?: ((task: TaskRecord, projectId: ProjectId | null) => void) | undefined;
  readonly onChangeSpace?: ((task: TaskRecord, spaceId: SpaceId) => void) | undefined;
  readonly onOpenDelegate?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onFilterByProject?: ((project: ProjectRecord) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const spacesQuery = useInkadeSpaces({ enabled: isConnected && !spacesProp });
  const projectsQuery = useInkadeProjects(
    { includeArchived: false },
    { enabled: isConnected && !projectsProp },
  );
  const spaces = useMemo(
    () => spacesProp ?? selectActiveSpaces(spacesQuery.data ?? []),
    [spacesProp, spacesQuery.data],
  );
  const projects = useMemo(
    () => projectsProp ?? (projectsQuery.data ?? []).filter((p) => p.archivedAt === null),
    [projectsProp, projectsQuery.data],
  );

  const [datePickerTarget, setDatePickerTarget] = useState<"scheduledDate" | "dueDate" | null>(null);

  useEffect(() => {
    setDatePickerTarget(null);
  }, [task.id]);

  const scheduledTone = classifyTaskDateTone(task.scheduledDate, todayIso, isCompleted);
  const dueTone = classifyTaskDateTone(task.dueDate, todayIso, isCompleted);
  const formatDateValue = (iso: string | null): string => {
    if (!iso) return t("mobile.library.tasksNoDate");
    return iso === todayIso ? t("mobile.daily.today") : iso;
  };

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
        canWrite={canWrite}
        project={project}
        spaces={spaces}
        projects={projects}
        workflowStates={workflowStates}
        sectionLabelStyle={sectionLabelStyle}
        onChangeStatus={onChangeStatus}
        onChangeProject={onChangeProject}
        onChangeSpace={onChangeSpace}
        onFilterByProject={onFilterByProject}
      />

      {task.assigneeId || task.delegatedBindingId ? (
        <MobileCard surface="elevated" padding={14} style={styles.sectionCard}>
          <Text maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier} style={sectionLabelStyle}>
            {t("tasks.delegateSectionTitle")}
          </Text>
          <TaskDualTrackCapsules
            task={task}
            assigneeName={assigneeName}
            delegatedBinding={delegatedBinding}
            onPressDelegate={onOpenDelegate}
          />
        </MobileCard>
      ) : null}

      <MobileCard surface="elevated" padding={14} style={styles.groupCard}>
        <MobileRow
          testID="task-detail-scheduled-date-row"
          surface="elevated"
          inset="none"
          showDivider
          title={t("mobile.tasks.scheduleLabel")}
          subtitle={formatDateValue(task.scheduledDate)}
          leading={
            <CalendarMinimalisticIcon
              size={17}
              color={resolveDetailDateIconColor(scheduledTone, theme)}
            />
          }
          trailing={
            canWrite ? (
              <View style={styles.dateActionsTrailing}>
                {!isCompleted ? (
                  <MobileChip
                    testID="task-detail-defer-tomorrow-chip"
                    label={t("mobile.daily.deferTomorrow")}
                    tone="accent"
                    onPress={() => onDeferTomorrow(task)}
                  />
                ) : null}
                <MobileChip
                  testID="task-detail-scheduled-date-pick-btn"
                  label={t("mobile.tasks.scheduleCustom")}
                  selected={datePickerTarget === "scheduledDate"}
                  onPress={() =>
                    setDatePickerTarget((prev) =>
                      prev === "scheduledDate" ? null : "scheduledDate",
                    )
                  }
                />
              </View>
            ) : undefined
          }
          onPress={
            canWrite
              ? () =>
                  setDatePickerTarget((prev) =>
                    prev === "scheduledDate" ? null : "scheduledDate",
                  )
              : undefined
          }
        />

        <MobileRow
          testID="task-detail-due-date-row"
          surface="elevated"
          inset="none"
          showDivider={canWrite && datePickerTarget !== null}
          title={t("mobile.library.taskDueDate")}
          subtitle={formatDateValue(task.dueDate)}
          leading={
            <CalendarMinimalisticIcon
              size={17}
              color={resolveDetailDateIconColor(dueTone, theme)}
            />
          }
          trailing={
            canWrite ? (
              <MobileChip
                testID="task-detail-due-date-pick-btn"
                label={t("mobile.tasks.scheduleCustom")}
                selected={datePickerTarget === "dueDate"}
                onPress={() =>
                  setDatePickerTarget((prev) => (prev === "dueDate" ? null : "dueDate"))
                }
              />
            ) : undefined
          }
          onPress={
            canWrite
              ? () => setDatePickerTarget((prev) => (prev === "dueDate" ? null : "dueDate"))
              : undefined
          }
        />

        {canWrite && datePickerTarget ? (
          <View style={styles.calendarWrap}>
            <TaskInlineCalendarPicker
              testIDPrefix="task-detail-date-picker"
              title={
                datePickerTarget === "dueDate"
                  ? t("mobile.library.taskDueDate")
                  : t("mobile.tasks.scheduleLabel")
              }
              selectedDate={
                datePickerTarget === "dueDate" ? task.dueDate : task.scheduledDate
              }
              todayIso={todayIso}
              onSelectDate={(nextDate) => {
                if (datePickerTarget === "dueDate") {
                  onUpdateDueDate?.(task, nextDate);
                } else {
                  onUpdateScheduledDate?.(task, nextDate);
                }
              }}
              onClose={() => setDatePickerTarget(null)}
            />
          </View>
        ) : null}
      </MobileCard>

      <TaskDetailPrioritySection
        task={task}
        canWrite={canWrite}
        theme={theme}
        sectionLabelStyle={sectionLabelStyle}
        onChangePriority={onChangePriority}
      />
    </>
  );
}

const styles = StyleSheet.create({
  sectionCard: { gap: 8 },
  groupCard: { paddingVertical: 4 },
  sectionLabel: { fontWeight: "600" },
  chipsRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  pickerScroll: { paddingVertical: 6 },
  pickerRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  filterChipWrap: { flexDirection: "row", paddingTop: 6, paddingBottom: 4 },
  dateActionsTrailing: { flexDirection: "row", alignItems: "center", gap: 6 },
  calendarWrap: { paddingTop: 8, paddingBottom: 4 },
});
