import {
  TASK_PRIORITIES,
  type AdeThreadBinding,
  type ProjectId,
  type ProjectMilestoneId,
  type ProjectMilestoneRecord,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type TaskPriority,
  type TaskRecord,
  type WorkflowStateId,
  type WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import {
  useInkadeProjectMilestones,
  useInkadeProjects,
  useInkadeSpaces,
} from "@inkade/sdk/react";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { CalendarMinimalisticIcon } from "@solar-icons/react-native/linear/calendar-minimalistic";
import { FlagIcon } from "@solar-icons/react-native/linear/flag";
import { FolderIcon } from "@solar-icons/react-native/linear/folder";
import { LayersIcon } from "@solar-icons/react-native/linear/layers";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ScrollView, StyleSheet, Text, View, type StyleProp, type TextStyle } from "react-native";
import { MobileCard, MobileChip, MobileRow } from "../../components/native/index.ts";
import { selectActiveSpaces } from "../../lib/view-models.ts";
import { useOptionalLocalVaultSession } from "../../providers/MobileSdkSyncProvider.tsx";
import {
  readLocalVaultProjects,
  readLocalVaultSpaces,
  useLocalVaultReplicaValue,
} from "../../shell/local-vault-queries.ts";
import { isMobileWorkspaceQueryEnabled } from "../../shell/mobile-session-mode.ts";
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

type DetailPickerField = "space_picker" | "project_picker" | "milestone_picker" | null;

function TaskDetailSpaceRow({
  task,
  canWrite,
  spaces,
  currentSpace,
  showDivider,
  isPickerOpen,
  onTogglePicker,
  onSelectSpace,
}: {
  readonly task: TaskRecord;
  readonly canWrite: boolean;
  readonly spaces: readonly Space[];
  readonly currentSpace: Space | null;
  readonly showDivider: boolean;
  readonly isPickerOpen: boolean;
  readonly onTogglePicker: () => void;
  readonly onSelectSpace: ((task: TaskRecord, spaceId: SpaceId) => void) | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  if (spaces.length === 0) return null;
  const editable = canWrite && Boolean(onSelectSpace);
  return (
    <>
      <MobileRow
        testID="task-detail-space-row"
        surface="elevated"
        inset="none"
        showDivider={showDivider}
        title={t("mobile.tasks.spaceLabel")}
        subtitle={currentSpace ? currentSpace.name : t("mobile.tasks.spaceFallback")}
        leading={<LayersIcon size={17} color={theme.colors.statusIconForeground} />}
        trailing={
          editable ? <AltArrowRightIcon size={16} color={theme.colors.statusIconForeground} /> : undefined
        }
        onPress={editable ? onTogglePicker : undefined}
      />
      {isPickerOpen && editable && onSelectSpace ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.pickerScroll}>
          <View style={styles.pickerRow}>
            {spaces.map((space) => (
              <MobileChip
                key={space.id}
                testID={`task-detail-space-chip-${space.id}`}
                label={space.name}
                selected={task.spaceId === space.id}
                onPress={() => {
                  if (space.id !== task.spaceId) onSelectSpace(task, space.id);
                  onTogglePicker();
                }}
              />
            ))}
          </View>
        </ScrollView>
      ) : null}
    </>
  );
}

function TaskDetailProjectRow({
  task,
  canWrite,
  resolvedProject,
  spaceProjects,
  isPickerOpen,
  onTogglePicker,
  onSelectProject,
  onFilterByProject,
}: {
  readonly task: TaskRecord;
  readonly canWrite: boolean;
  readonly resolvedProject: ProjectRecord | null;
  readonly spaceProjects: readonly ProjectRecord[];
  readonly isPickerOpen: boolean;
  readonly onTogglePicker: () => void;
  readonly onSelectProject: ((task: TaskRecord, projectId: ProjectId | null) => void) | undefined;
  readonly onFilterByProject: ((project: ProjectRecord) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const editable = canWrite && Boolean(onSelectProject);
  const openProjectChip =
    resolvedProject && onFilterByProject ? (
      <MobileChip
        testID="task-detail-project-chip"
        label={t("common.contextOpen")}
        tone="accent"
        onPress={() => onFilterByProject(resolvedProject)}
      />
    ) : null;
  let trailing: React.ReactElement | undefined;
  if (openProjectChip && editable) {
    trailing = (
      <View style={styles.dateActionsTrailing}>
        {openProjectChip}
        <AltArrowRightIcon size={16} color={theme.colors.statusIconForeground} />
      </View>
    );
  } else if (openProjectChip) {
    trailing = openProjectChip;
  } else if (editable) {
    trailing = <AltArrowRightIcon size={16} color={theme.colors.statusIconForeground} />;
  }
  return (
    <>
      <MobileRow
        testID="task-detail-project-row"
        surface="elevated"
        inset="none"
        showDivider={isPickerOpen}
        title={t("mobile.tasks.projectLabel")}
        subtitle={
          resolvedProject
            ? `${resolvedProject.keyPrefix} · ${resolvedProject.name}`
            : t("mobile.tasks.projectNone")
        }
        leading={<FolderIcon size={17} color={theme.colors.statusIconForeground} />}
        trailing={trailing}
        onPress={editable ? onTogglePicker : undefined}
      />
      {isPickerOpen && editable && onSelectProject ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.pickerScroll}>
          <View style={styles.pickerRow}>
            <MobileChip
              testID="task-detail-project-none"
              label={t("mobile.tasks.projectNone")}
              selected={task.projectId === null}
              onPress={() => {
                onSelectProject(task, null);
                onTogglePicker();
              }}
            />
            {spaceProjects.map((proj) => (
              <MobileChip
                key={proj.id}
                testID={`task-detail-project-chip-${proj.id}`}
                label={`${proj.keyPrefix} · ${proj.name}`}
                selected={task.projectId === proj.id}
                onPress={() => {
                  onSelectProject(task, proj.id);
                  onTogglePicker();
                }}
              />
            ))}
          </View>
        </ScrollView>
      ) : null}
    </>
  );
}

function TaskDetailMilestoneRow({
  task,
  canWrite,
  isLocalOnly,
  milestones,
  currentMilestone,
  isPickerOpen,
  onTogglePicker,
  onSelectMilestone,
}: {
  readonly task: TaskRecord;
  readonly canWrite: boolean;
  readonly isLocalOnly: boolean;
  readonly milestones: readonly ProjectMilestoneRecord[];
  readonly currentMilestone: ProjectMilestoneRecord | null;
  readonly isPickerOpen: boolean;
  readonly onTogglePicker: () => void;
  readonly onSelectMilestone:
    | ((task: TaskRecord, milestoneId: ProjectMilestoneId | null) => void)
    | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const showLocalUnavailable = isLocalOnly && Boolean(task.projectId);
  if (!task.projectId || (!showLocalUnavailable && milestones.length === 0 && task.milestoneId === null)) {
    return null;
  }
  const editable =
    !isLocalOnly && canWrite && Boolean(onSelectMilestone) && milestones.length > 0;
  let subtitle: string;
  if (showLocalUnavailable) {
    subtitle = task.milestoneId
      ? t("mobile.tasks.milestoneLocalUnavailableWithId", { id: task.milestoneId })
      : t("mobile.tasks.milestoneLocalUnavailable");
  } else {
    subtitle = currentMilestone ? currentMilestone.name : t("tasks.noMilestoneOption");
  }
  return (
    <>
      <MobileRow
        testID="task-detail-milestone-row"
        surface="elevated"
        inset="none"
        showDivider={isPickerOpen}
        title={t("tasks.milestoneLabel")}
        subtitle={subtitle}
        leading={<FlagIcon size={16} color={theme.colors.statusIconForeground} />}
        trailing={
          editable ? <AltArrowRightIcon size={16} color={theme.colors.statusIconForeground} /> : undefined
        }
        onPress={editable ? onTogglePicker : undefined}
      />
      {isPickerOpen && editable && onSelectMilestone ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.pickerScroll}>
          <View style={styles.pickerRow}>
            <MobileChip
              testID="task-detail-milestone-none"
              label={t("tasks.noMilestoneOption")}
              selected={task.milestoneId === null}
              onPress={() => {
                onSelectMilestone(task, null);
                onTogglePicker();
              }}
            />
            {milestones.map((ms) => (
              <MobileChip
                key={ms.id}
                testID={`task-detail-milestone-chip-${ms.id}`}
                label={ms.name}
                selected={task.milestoneId === ms.id}
                onPress={() => {
                  onSelectMilestone(task, ms.id);
                  onTogglePicker();
                }}
              />
            ))}
          </View>
        </ScrollView>
      ) : null}
    </>
  );
}

function TaskDetailStatusAndProjectSection({
  task,
  canWrite,
  isLocalOnly,
  project,
  spaces,
  projects,
  milestones = [],
  workflowStates = [],
  sectionLabelStyle,
  onChangeStatus,
  onChangeProject,
  onChangeMilestone,
  onChangeSpace,
  onFilterByProject,
}: {
  readonly task: TaskRecord;
  readonly canWrite: boolean;
  readonly isLocalOnly: boolean;
  readonly project?: ProjectRecord | null | undefined;
  readonly spaces: readonly Space[];
  readonly projects: readonly ProjectRecord[];
  readonly milestones?: readonly ProjectMilestoneRecord[] | undefined;
  readonly workflowStates?: readonly WorkflowStateRecord[] | undefined;
  readonly sectionLabelStyle: StyleProp<TextStyle>;
  readonly onChangeStatus?: ((task: TaskRecord, statusId: WorkflowStateId) => void) | undefined;
  readonly onChangeProject?: ((task: TaskRecord, projectId: ProjectId | null) => void) | undefined;
  readonly onChangeMilestone?: ((task: TaskRecord, milestoneId: ProjectMilestoneId | null) => void) | undefined;
  readonly onChangeSpace?: ((task: TaskRecord, spaceId: SpaceId) => void) | undefined;
  readonly onFilterByProject?: ((project: ProjectRecord) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [editingField, setEditingField] = useState<DetailPickerField>(null);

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
  const currentMilestone = task.milestoneId
    ? (milestones.find((ms) => ms.id === task.milestoneId) ?? null)
    : null;
  const toggleField = (field: Exclude<DetailPickerField, null>) => {
    setEditingField((prev) => (prev === field ? null : field));
  };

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
        <TaskDetailSpaceRow
          task={task}
          canWrite={canWrite}
          spaces={spaces}
          currentSpace={currentSpace}
          showDivider={
            spaceProjects.length > 0 ||
            Boolean(resolvedProject) ||
            Boolean(onChangeProject) ||
            editingField === "space_picker"
          }
          isPickerOpen={editingField === "space_picker"}
          onTogglePicker={() => toggleField("space_picker")}
          onSelectSpace={onChangeSpace}
        />

        <TaskDetailProjectRow
          task={task}
          canWrite={canWrite}
          resolvedProject={resolvedProject}
          spaceProjects={spaceProjects}
          isPickerOpen={editingField === "project_picker"}
          onTogglePicker={() => toggleField("project_picker")}
          onSelectProject={onChangeProject}
          onFilterByProject={onFilterByProject}
        />

        <TaskDetailMilestoneRow
          task={task}
          canWrite={canWrite}
          isLocalOnly={isLocalOnly}
          milestones={milestones}
          currentMilestone={currentMilestone}
          isPickerOpen={editingField === "milestone_picker"}
          onTogglePicker={() => toggleField("milestone_picker")}
          onSelectMilestone={onChangeMilestone}
        />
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
  onChangeMilestone,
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
  readonly onChangeMilestone?: ((task: TaskRecord, milestoneId: ProjectMilestoneId | null) => void) | undefined;
  readonly onChangeSpace?: ((task: TaskRecord, spaceId: SpaceId) => void) | undefined;
  readonly onOpenDelegate?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onFilterByProject?: ((project: ProjectRecord) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const isLocalOnly = useAppStore((s) => s.sessionMode === "local_only");
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const isQueryEnabled = useAppStore(isMobileWorkspaceQueryEnabled);
  const remoteEnabled = !isLocalOnly && isConnected;
  const localVaultSession = useOptionalLocalVaultSession();
  const spacesQuery = useInkadeSpaces({ enabled: remoteEnabled && !spacesProp });
  const projectsQuery = useInkadeProjects(
    { includeArchived: false },
    { enabled: remoteEnabled && !projectsProp },
  );
  const milestonesQuery = useInkadeProjectMilestones(task.projectId ? task.projectId : undefined, {
    enabled: remoteEnabled && Boolean(task.projectId),
  });
  const readTaskDetailSpaces = useCallback(
    (replica: LocalReplicaStore) => readLocalVaultSpaces(replica, { includeArchived: false }),
    [],
  );
  const readTaskDetailProjects = useCallback(
    (replica: LocalReplicaStore) => readLocalVaultProjects(replica),
    [],
  );
  const localSpaces = useLocalVaultReplicaValue(
    localVaultSession,
    isLocalOnly && isQueryEnabled && !spacesProp,
    readTaskDetailSpaces,
    [],
    "task-detail-spaces",
  );
  const localProjects = useLocalVaultReplicaValue(
    localVaultSession,
    isLocalOnly && isQueryEnabled && !projectsProp,
    readTaskDetailProjects,
    [],
    "task-detail-projects",
  );
  const milestones = useMemo<readonly ProjectMilestoneRecord[]>(() => {
    if (!task.projectId || isLocalOnly || !milestonesQuery.data) return [];
    return milestonesQuery.data;
  }, [isLocalOnly, milestonesQuery.data, task.projectId]);
  const spaces = useMemo(
    () => spacesProp ?? selectActiveSpaces(isLocalOnly ? localSpaces.data : (spacesQuery.data ?? [])),
    [isLocalOnly, localSpaces.data, spacesProp, spacesQuery.data],
  );
  const projects = useMemo(
    () =>
      projectsProp ??
      (isLocalOnly ? localProjects.data : (projectsQuery.data ?? []).filter((p) => p.archivedAt === null)),
    [isLocalOnly, localProjects.data, projectsProp, projectsQuery.data],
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
        isLocalOnly={isLocalOnly}
        project={project}
        spaces={spaces}
        projects={projects}
        milestones={milestones}
        workflowStates={workflowStates}
        sectionLabelStyle={sectionLabelStyle}
        onChangeStatus={onChangeStatus}
        onChangeProject={onChangeProject}
        onChangeMilestone={onChangeMilestone}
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
  dateActionsTrailing: { flexDirection: "row", alignItems: "center", gap: 6 },
  calendarWrap: { paddingTop: 8, paddingBottom: 4 },
});
