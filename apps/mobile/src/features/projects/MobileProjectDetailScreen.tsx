import {
  DOCUMENT_KINDS,
  PROJECT_STATUSES,
  TASK_PRIORITIES,
  type DocumentSummary,
  type ProjectId,
  type Space,
  type TaskPriority,
  type TaskRecord,
  type WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeWorkflowStates } from "@inkade/client-runtime";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { CalendarMinimalisticIcon } from "@solar-icons/react-native/linear/calendar-minimalistic";
import { CheckSquareIcon } from "@solar-icons/react-native/linear/check-square";
import { FolderIcon } from "@solar-icons/react-native/linear/folder";
import { PenIcon } from "@solar-icons/react-native/linear/pen";
import { useRouter } from "expo-router";
import React, { useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import {
  InsetGroup,
  MobileBadge,
  MobileButton,
  MobileCard,
  MobileEmptyState,
  MobileHeader,
  MobileProgressBar,
  MobileRow,
  MobileScreen,
  MobileSegmentedControl,
  MobileTaskCheckbox,
  NativeInlineMarkdown,
  resolveCompactHitSlop,
  resolveMobileTouchTarget,
  type MobileHeaderAction,
  type MobileSegmentedOption,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useMobileWriteAccess } from "../../lib/useMobileWriteAccess.ts";
import { selectActiveSpaces } from "../../lib/view-models.ts";
import { useMobileBackAction } from "../../navigation/mobile-navigation.ts";
import {
  useMobileWorkspaceDataAdapter,
  useWorkspaceAdapterValue,
} from "../../providers/workspace-data-adapter-context.ts";
import {
  buildMobileSpaceRoutePath,
  buildMobileTaskRoutePath,
} from "../../shell/deep-link-mapper.ts";
import { useIsLocalVaultMode } from "../../shell/local-only-capability-ui.ts";
import { isMobileWorkspaceQueryEnabled } from "../../shell/mobile-session-mode.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { resolveSpaceColor, type MobileTheme } from "../../theme/tokens.ts";
import { TaskCreateSheet } from "../tasks/TaskCreateSheet.tsx";
import { WorkflowStateBadge } from "../tasks/TaskMetaBadges.tsx";
import {
  classifyTaskDateTone,
  getTaskEffectiveDate,
  isTaskOverdue,
  isTaskRecordDone,
  resolveTaskPriorityLabelKey,
} from "../tasks/task-helpers.ts";
import { useMobileTaskActions } from "../tasks/useMobileTaskActions.ts";
import { useTodayLocalIso } from "../tasks/useTodayLocalIso.ts";
import {
  resolveProjectStatusBadgeTone,
  resolveProjectStatusLabelKey,
} from "./project-helpers.ts";
import { ProjectFormSheet } from "./ProjectFormSheet.tsx";
import { ProjectOverviewTab } from "./ProjectOverviewTab.tsx";

type ProjectDetailTab = "tasks" | "overview";

export interface MobileProjectDetailScreenProps {
  readonly projectId: ProjectId | undefined;
}

function resolveProjectPriorityDotColor(priority: TaskPriority, theme: MobileTheme): string {
  if (priority === TASK_PRIORITIES.byKey.P1) return theme.colors.todayFlag;
  if (priority === TASK_PRIORITIES.byKey.P2) return theme.colors.warning;
  if (priority === TASK_PRIORITIES.byKey.P3) return theme.colors.actionTint;
  return theme.colors.statusIconForeground;
}

function ProjectTaskRowMeta({
  task,
  todayIso,
  isCompleted,
  workflowState,
}: {
  readonly task: TaskRecord;
  readonly todayIso: string;
  readonly isCompleted: boolean;
  readonly workflowState: WorkflowStateRecord | null;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const effectiveDate = getTaskEffectiveDate(task);
  const priorityKey = resolveTaskPriorityLabelKey(task.priority);
  const showState = Boolean(workflowState && !workflowState.isDefault && !isCompleted);
  if (!showState && !effectiveDate && !priorityKey) return null;

  const dateTone = classifyTaskDateTone(effectiveDate, todayIso, isCompleted);
  const isTodayOrOverdue = !isCompleted && (dateTone === "overdue" || dateTone === "today");
  const dateColor = isTodayOrOverdue ? theme.colors.todayFlag : theme.colors.mutedForeground;
  const dateLabel = effectiveDate === todayIso ? t("mobile.daily.today") : effectiveDate;
  const priorityColor =
    !isCompleted && task.priority === TASK_PRIORITIES.byKey.P1
      ? theme.colors.todayFlag
      : theme.colors.mutedForeground;

  return (
    <View style={styles.taskMetaRow}>
      {showState && workflowState ? <WorkflowStateBadge state={workflowState} compact /> : null}
      {dateLabel ? (
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
          style={[
            theme.typography.tabularNums,
            styles.taskMetaText,
            { color: dateColor, fontWeight: isTodayOrOverdue ? "500" : "400" },
          ]}
        >
          {dateLabel}
        </Text>
      ) : null}
      {priorityKey ? (
        <View style={styles.priorityMeta}>
          <View
            style={[
              styles.priorityDot,
              { backgroundColor: resolveProjectPriorityDotColor(task.priority, theme) },
            ]}
          />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
            style={[styles.taskMetaText, { color: priorityColor, fontWeight: "500" }]}
          >
            {t(priorityKey)}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function ProjectTasksTabContent({
  tasks,
  projectId,
  todayIso,
  canWrite,
  workflowStateById,
  onToggleTask,
  onCreateTask,
}: {
  readonly tasks: readonly TaskRecord[];
  readonly projectId: ProjectId;
  readonly todayIso: string;
  readonly canWrite: boolean;
  readonly workflowStateById: ReadonlyMap<string, WorkflowStateRecord>;
  readonly onToggleTask: (task: TaskRecord, isCompleted: boolean) => void;
  readonly onCreateTask?: (() => void) | undefined;
}): React.ReactElement {
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  if (tasks.length === 0) {
    return (
      <View style={styles.emptyWrap}>
        <MobileEmptyState
          testID="project-tasks-empty"
          title={t("mobile.library.tasksEmpty")}
          icon={<CheckSquareIcon size={24} color={theme.colors.mutedForeground} />}
        />
        {canWrite && onCreateTask ? (
          <View style={styles.emptyActionWrap}>
            <MobileButton
              testID="project-tasks-empty-create-btn"
              variant="primary"
              size="md"
              label={t("mobile.tasks.createTitle")}
              onPress={onCreateTask}
            />
          </View>
        ) : null}
      </View>
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.tasksScroll} testID="project-tasks-list">
      <InsetGroup surface="canvas" inset="screen">
        {tasks.map((task, idx) => {
          const workflowState = workflowStateById.get(task.statusId) ?? null;
          const isCompleted = isTaskRecordDone(task, workflowState);
          const overdue = isTaskOverdue(task, todayIso);
          return (
            <MobileRow
              key={task.id}
              testID={`project-task-row-${task.id}`}
              inset="none"
              surface="canvas"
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
                <ProjectTaskRowMeta
                  task={task}
                  todayIso={todayIso}
                  isCompleted={isCompleted}
                  workflowState={workflowState}
                />
              }
              showDivider={idx < tasks.length - 1}
              leading={
                <MobileTaskCheckbox
                  checked={isCompleted}
                  disabled={!canWrite}
                  overdue={overdue}
                  accessibilityLabel={
                    !canWrite
                      ? `${t("tasks.toggleTaskAria", { title: task.title })} (${t("mobile.tasks.readOnlyCheckboxHint")})`
                      : t("tasks.toggleTaskAria", { title: task.title })
                  }
                  onPress={() => onToggleTask(task, isCompleted)}
                />
              }
              trailing={<AltArrowRightIcon size={15} color={theme.colors.statusIconForeground} />}
              onPress={() =>
                router.push(
                  buildMobileTaskRoutePath(task.id, {
                    projectId,
                  }),
                )
              }
            />
          );
        })}
      </InsetGroup>
    </ScrollView>
  );
}

const EMPTY_SPACES: readonly Space[] = [];
const EMPTY_TASKS: readonly TaskRecord[] = [];
const EMPTY_DOCS: readonly DocumentSummary[] = [];

export function MobileProjectDetailScreen({
  projectId,
}: MobileProjectDetailScreenProps): React.ReactElement {
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const adapter = useMobileWorkspaceDataAdapter();
  const isLocalVaultMode = useIsLocalVaultMode();
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const isQueryEnabled = useAppStore(isMobileWorkspaceQueryEnabled);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const todayIso = useTodayLocalIso();

  const [activeTab, setActiveTab] = useState<ProjectDetailTab>("tasks");
  const [editOpen, setEditOpen] = useState(false);
  const [createTaskOpen, setCreateTaskOpen] = useState(false);

  useEffect(() => {
    setActiveTab("tasks");
    setEditOpen(false);
    setCreateTaskOpen(false);
  }, [projectId]);

  const projectQuery = useWorkspaceAdapterValue(
    adapter,
    isQueryEnabled && Boolean(projectId),
    (activeAdapter) => (projectId ? activeAdapter.projects.get(projectId) : Promise.resolve(null)),
    null,
    `project-detail:${projectId ? projectId : "none"}`,
  );
  const spacesQuery = useWorkspaceAdapterValue(
    adapter,
    isQueryEnabled,
    (activeAdapter) => activeAdapter.spaces.list({ includeArchived: false }),
    EMPTY_SPACES,
    "project-detail-spaces",
  );
  const workflowStatesQuery = useInkadeWorkflowStates({}, { enabled: !isLocalVaultMode && isConnected });
  const project = projectQuery.data ?? undefined;
  const projectNotFoundError =
    !project && !projectQuery.isPending && (projectQuery.error !== null || projectQuery.data === null);
  const projectWriteAccess = useMobileWriteAccess({
    spaceId: project?.spaceId,
    entityType: "project",
  });
  const taskWriteAccess = useMobileWriteAccess({
    spaceId: project?.spaceId,
    entityType: "task",
  });
  const taskActions = useMobileTaskActions();

  const tasksQuery = useWorkspaceAdapterValue(
    adapter,
    isQueryEnabled && Boolean(project),
    (activeAdapter) =>
      project
        ? activeAdapter.tasks.list({
            includeCompleted: true,
            limit: 200,
            projectId: project.id,
          })
        : Promise.resolve(EMPTY_TASKS),
    EMPTY_TASKS,
    `project-detail-tasks:${project ? project.id : "none"}`,
  );
  const docsQuery = useWorkspaceAdapterValue(
    adapter,
    isQueryEnabled && Boolean(project?.spaceId) && activeTab === "overview",
    (activeAdapter) =>
      project?.spaceId
        ? activeAdapter.documents.list({
            spaceId: project.spaceId,
            kind: DOCUMENT_KINDS.byKey.Article,
            limit: 100,
          })
        : Promise.resolve(EMPTY_DOCS),
    EMPTY_DOCS,
    `project-detail-docs:${project ? project.spaceId : "none"}`,
  );

  const workflowStateById = useMemo(() => {
    const map = new Map<string, WorkflowStateRecord>();
    const rawStates = workflowStatesQuery.data;
    if (rawStates) {
      for (const state of rawStates) {
        map.set(state.id, state);
      }
    }
    return map;
  }, [workflowStatesQuery.data]);

  const activeSpaces = useMemo(() => selectActiveSpaces(spacesQuery.data), [spacesQuery.data]);
  const space = useMemo(
    () => activeSpaces.find((s) => s.id === project?.spaceId),
    [activeSpaces, project?.spaceId],
  );
  const tasks = useMemo(
    () => tasksQuery.data.filter((task) => task.trashedAt === null && task.canceledAt === null),
    [tasksQuery.data],
  );
  const overviewDocs = docsQuery.data;

  const totalTasks = project ? Math.max(project.taskStats.totalTaskCount, tasks.length) : 0;
  const completedTasks = project
    ? Math.max(
        project.taskStats.completedTaskCount,
        tasks.filter((task) => task.completedAt !== null).length,
      )
    : 0;
  const progressRatio = totalTasks > 0 ? completedTasks / totalTasks : 0;

  const tabOptions = useMemo<readonly MobileSegmentedOption<ProjectDetailTab>[]>(
    () => [
      {
        value: "tasks",
        label: t("mobile.projects.tabTasks"),
        count: totalTasks,
        testID: "project-tab-tasks",
      },
      {
        value: "overview",
        label: t("mobile.projects.tabOverview"),
        testID: "project-tab-overview",
      },
    ],
    [t, totalTasks],
  );

  const headerActions = useMemo<readonly MobileHeaderAction[]>(
    () =>
      project && projectWriteAccess.canWrite
        ? [
            {
              key: "edit",
              testID: "project-edit-btn",
              accessibilityLabel: t("mobile.projects.editTitle"),
              icon: <PenIcon size={18} color={theme.colors.statusIconForeground} />,
              onPress: () => setEditOpen(true),
            },
          ]
        : [],
    [project, projectWriteAccess.canWrite, t, theme.colors.statusIconForeground],
  );

  const handleBack = useMobileBackAction("/(tabs)/library?view=projects");

  const handleToggleTask = (task: TaskRecord, isCompleted: boolean): void => {
    if (!taskWriteAccess.canWrite) return;
    void taskActions.toggleTaskDone(task, isCompleted);
  };

  if (!projectId || projectNotFoundError) {
    return (
      <MobileScreen surface="groupedCanvas" testID="project-detail-screen">
        <MobileHeader
          variant="detail"
          title={t("mobile.projects.detailTitle")}
          onBack={handleBack}
          testID="project-detail-header"
        />
        <MobileEmptyState
          testID="project-not-found"
          title={t("mobile.projects.noProject")}
          description={t("mobile.projects.noProjectDesc")}
          actionLabel={t("mobile.projects.backToProjects")}
          onAction={() => router.replace("/(tabs)/library?view=projects")}
          icon={<FolderIcon size={24} color={theme.colors.mutedForeground} />}
        />
      </MobileScreen>
    );
  }

  if (!project) {
    return (
      <MobileScreen surface="groupedCanvas" testID="project-detail-screen">
        <MobileHeader
          variant="detail"
          title={t("mobile.projects.detailTitle")}
          onBack={handleBack}
          testID="project-detail-header"
        />
        <MobileEmptyState variant="loading" />
      </MobileScreen>
    );
  }

  return (
    <MobileScreen surface="groupedCanvas" testID="project-detail-screen">
      <MobileHeader
        variant="detail"
        title={project.name}
        actions={headerActions}
        onBack={handleBack}
        bordered
        testID="project-detail-header"
      />

      <View
        style={[
          styles.heroWrap,
          { paddingHorizontal: theme.spacing.screenX },
        ]}
      >
        <MobileCard surface="elevated" padding={14} testID="project-hero-card" style={styles.heroCard}>
          <View style={styles.heroTopRow}>
            <MobileBadge label={project.keyPrefix} size="sm" rounded="control" />
            <MobileBadge
              label={t(resolveProjectStatusLabelKey(project.status))}
              tone={resolveProjectStatusBadgeTone(project.status)}
              size="sm"
            />
            {project.targetDate ? (
              <View style={styles.targetDateWrap}>
                <CalendarMinimalisticIcon size={13} color={theme.colors.mutedForeground} />
                <Text
                  style={{
                    color: theme.colors.mutedForeground,
                    fontSize: theme.typography.caption.fontSize,
                    lineHeight: theme.typography.caption.lineHeight,
                  }}
                >
                  {project.targetDate}
                </Text>
              </View>
            ) : null}
          </View>

          {project.summary.trim().length > 0 ? (
            <Text
              numberOfLines={2}
              style={{
                color: theme.colors.mutedForeground,
                fontSize: theme.typography.bodySecondary.fontSize,
                lineHeight: theme.typography.bodySecondary.lineHeight,
              }}
            >
              {project.summary.trim()}
            </Text>
          ) : null}

          {space ? (
            <Pressable
              testID="project-space-breadcrumb"
              accessibilityRole="button"
              accessibilityLabel={`${t("mobile.projects.spaceBreadcrumb")}: ${space.name}`}
              hitSlop={resolveCompactHitSlop(22, resolveMobileTouchTarget(theme), 8)}
              onPress={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                router.push(buildMobileSpaceRoutePath(space.id));
              }}
              style={styles.breadcrumbRow}
            >
              <View
                style={[styles.spaceDot, { backgroundColor: resolveSpaceColor(space.color) }]}
              />
              <Text
                style={{
                  color: theme.colors.actionTint,
                  fontSize: theme.typography.caption.fontSize,
                  lineHeight: theme.typography.caption.lineHeight,
                  fontWeight: "600",
                }}
              >
                {space.name}
              </Text>
              <AltArrowRightIcon size={13} color={theme.colors.actionTint} />
            </Pressable>
          ) : null}

          <View style={styles.progressBlock}>
            <MobileProgressBar
              testID="project-hero-progress"
              value={progressRatio}
              tone={project.status === PROJECT_STATUSES.byKey.Completed ? "success" : "accent"}
              height={5}
            />
            <Text
              testID="project-hero-progress-label"
              style={[
                theme.typography.tabularNums,
                {
                  color: theme.colors.mutedForeground,
                  fontSize: theme.typography.caption.fontSize,
                  lineHeight: theme.typography.caption.lineHeight,
                },
              ]}
            >
              {t("mobile.projects.progressLabel", {
                completed: completedTasks,
                total: totalTasks,
              })}
            </Text>
          </View>
        </MobileCard>
      </View>

      <View>
        <MobileSegmentedControl
          testID="project-detail-tabs"
          variant="underline"
          options={tabOptions}
          value={activeTab}
          onChange={setActiveTab}
          accessibilityLabel={project.name}
        />
      </View>

      <View style={styles.body}>
        {activeTab === "tasks" ? (
          <ProjectTasksTabContent
            tasks={tasks}
            projectId={project.id}
            todayIso={todayIso}
            canWrite={taskWriteAccess.canWrite}
            workflowStateById={workflowStateById}
            onToggleTask={handleToggleTask}
            onCreateTask={taskWriteAccess.canWrite ? () => setCreateTaskOpen(true) : undefined}
          />
        ) : (
          <ProjectOverviewTab
            project={project}
            tasks={tasks}
            spaceArticles={overviewDocs}
          />
        )}
      </View>

      {createTaskOpen ? (
        <TaskCreateSheet
          visible={createTaskOpen}
          spaces={activeSpaces}
          projects={[project]}
          defaultSpaceId={project.spaceId}
          defaultProjectId={project.id}
          isSubmitting={taskActions.isMutating}
          onClose={() => setCreateTaskOpen(false)}
          onCreate={(input) => taskActions.createFirstClassTask(input)}
        />
      ) : null}

      <ProjectFormSheet
        visible={editOpen}
        mode="edit"
        project={project}
        spaces={activeSpaces}
        onClose={() => setEditOpen(false)}
        onDeleted={handleBack}
      />
    </MobileScreen>
  );
}

const styles = StyleSheet.create({
  heroWrap: {
    paddingTop: 12,
    paddingBottom: 8,
  },
  heroCard: {
    gap: 10,
  },
  heroTopRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
  },
  targetDateWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginLeft: "auto",
  },
  breadcrumbRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    alignSelf: "flex-start",
    paddingVertical: 2,
  },
  spaceDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  progressBlock: {
    gap: 6,
  },
  body: {
    flex: 1,
  },
  tasksScroll: {
    paddingTop: 14,
    paddingBottom: 40,
  },
  emptyWrap: {
    flex: 1,
    justifyContent: "center",
  },
  emptyActionWrap: {
    alignItems: "center",
    paddingBottom: 24,
  },
  taskMetaRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    marginTop: 2,
  },
  taskMetaText: {
    fontSize: 12.5,
    lineHeight: 17,
  },
  priorityMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
  },
  priorityDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  completedTitle: {
    textDecorationLine: "line-through",
  },
});
