import type { ProjectId, TaskRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeDocuments,
  useInkadeProject,
  useInkadeSpaces,
  useInkadeTasks,
  useLocalFirstTaskMutations,
} from "@inkade/sdk/react";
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
  MobileCard,
  MobileEmptyState,
  MobileHeader,
  MobileProgressBar,
  MobileRow,
  MobileScreen,
  MobileSegmentedControl,
  MobileTaskCheckbox,
  resolveCompactHitSlop,
  resolveMobileTouchTarget,
  type MobileHeaderAction,
  type MobileSegmentedOption,
} from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { selectActiveSpaces } from "../../lib/view-models.ts";
import { useMobileBackAction } from "../../navigation/mobile-navigation.ts";
import {
  buildMobileSpaceRoutePath,
  buildMobileTaskRoutePath,
} from "../../shell/deep-link-mapper.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { resolveSpaceColor } from "../../theme/tokens.ts";
import {
  resolveProjectStatusBadgeTone,
  resolveProjectStatusLabelKey,
} from "./project-helpers.ts";
import { ProjectFormSheet } from "./ProjectFormSheet.tsx";
import { ProjectOverviewTab } from "./ProjectOverviewTab.tsx";
import { PROJECT_STATUSES } from "@inkade/core";

type ProjectDetailTab = "tasks" | "overview";

export interface MobileProjectDetailScreenProps {
  readonly projectId: ProjectId | undefined;
}

function ProjectTasksTabContent({
  tasks,
  projectId,
  onToggleTask,
}: {
  readonly tasks: readonly TaskRecord[];
  readonly projectId: ProjectId;
  readonly onToggleTask: (task: TaskRecord) => void;
}): React.ReactElement {
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  if (tasks.length === 0) {
    return (
      <MobileEmptyState
        testID="project-tasks-empty"
        title={t("mobile.library.tasksEmpty")}
        icon={<CheckSquareIcon size={24} color={theme.colors.mutedForeground} />}
      />
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.tasksScroll} testID="project-tasks-list">
      <InsetGroup surface="canvas" inset="screen">
        {tasks.map((task, idx) => (
          <MobileRow
            key={task.id}
            testID={`project-task-row-${task.id}`}
            inset="none"
            surface="canvas"
            title={task.title}
            meta={task.scheduledDate ? [{ key: "date", label: task.scheduledDate }] : undefined}
            showDivider={idx < tasks.length - 1}
            leading={
              <MobileTaskCheckbox
                checked={task.completedAt !== null}
                accessibilityLabel={t("tasks.toggleTaskAria", { title: task.title })}
                onPress={() => onToggleTask(task)}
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
        ))}
      </InsetGroup>
    </ScrollView>
  );
}

export function MobileProjectDetailScreen({
  projectId,
}: MobileProjectDetailScreenProps): React.ReactElement {
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const [activeTab, setActiveTab] = useState<ProjectDetailTab>("tasks");
  const [editOpen, setEditOpen] = useState(false);

  useEffect(() => {
    setActiveTab("tasks");
    setEditOpen(false);
  }, [projectId]);

  const projectQuery = useInkadeProject(projectId, {
    enabled: isConnected && Boolean(projectId),
  });
  const spacesQuery = useInkadeSpaces({ enabled: isConnected });
  const project = projectQuery.data;

  const tasksQuery = useInkadeTasks(
    {
      includeCompleted: true,
      limit: 200,
      ...(project ? { projectId: project.id } : {}),
    },
    { enabled: isConnected && Boolean(project) },
  );
  const docsQuery = useInkadeDocuments(
    { spaceId: project?.spaceId, kind: "article", limit: 100 },
    { enabled: isConnected && Boolean(project?.spaceId) && activeTab === "overview" },
  );
  const taskMutations = useLocalFirstTaskMutations();

  const activeSpaces = useMemo(
    () => selectActiveSpaces(spacesQuery.data ?? []),
    [spacesQuery.data],
  );
  const space = useMemo(
    () => activeSpaces.find((s) => s.id === project?.spaceId),
    [activeSpaces, project?.spaceId],
  );
  const tasks = useMemo(
    () => (tasksQuery.data ?? []).filter((task) => task.trashedAt === null && task.canceledAt === null),
    [tasksQuery.data],
  );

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
      project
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
    [project, t, theme.colors.statusIconForeground],
  );

  const handleBack = useMobileBackAction("/(tabs)/library?view=projects");

  const handleToggleTask = (task: TaskRecord): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    void taskMutations.complete
      .mutateAsync({
        taskId: task.id,
        completed: task.completedAt === null,
        baseVersion: task.version,
      })
      .then(() => {
        showToast({ message: t("mobile.tasks.statusUpdatedToast"), tone: "success" });
      })
      .catch((err) => {
        showToast({ message: formatErrorMessage(err, t), tone: "error" });
      });
  };

  if (!projectId || (projectQuery.isError && !project)) {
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
            onToggleTask={handleToggleTask}
          />
        ) : (
          <ProjectOverviewTab
            project={project}
            tasks={tasks}
            spaceArticles={docsQuery.data ?? []}
          />
        )}
      </View>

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
});
