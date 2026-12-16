import type { ProjectRecord, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeProjects, useInkadeWorkflowStates } from "@inkade/sdk/react";
import { LegendList } from "@legendapp/list/react-native";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { CalendarMinimalisticIcon } from "@solar-icons/react-native/linear/calendar-minimalistic";
import { FolderIcon } from "@solar-icons/react-native/linear/folder";
import { router } from "expo-router";
import React, { useCallback, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  MobileBadge,
  MobileEmptyState,
  MobileRow,
  type MobileBadgeTone,
  type MobileRowMetaItem,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { buildThemeListExtraData } from "../../theme/tokens.ts";
import { useInfiniteMobileTasks } from "../tasks/useInfiniteMobileTasks.ts";
import { buildProjectSummaryModels, type ProjectSummaryCardModel } from "./project-helpers.ts";
import { buildMobileTasksTabRoutePath } from "../../shell/deep-link-mapper.ts";

export interface NativeProjectsListProps {
  readonly spaceId?: SpaceId | null | undefined;
  readonly spaceById?: ReadonlyMap<SpaceId, Space> | undefined;
  readonly bottomPadding?: number | undefined;
  readonly onSelectProject?: ((project: ProjectRecord) => void) | undefined;
}

function resolveProjectStatusBadgeTone(status: ProjectRecord["status"]): MobileBadgeTone {
  if (status === "in_progress") return "accent";
  if (status === "completed") return "success";
  if (status === "paused") return "warning";
  return "default";
}

function ProjectCardRow({
  model,
  spaceName,
  onPress,
}: {
  readonly model: ProjectSummaryCardModel;
  readonly spaceName?: string | undefined;
  readonly onPress: (project: ProjectRecord) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const { project } = model;
  const progressRatio = model.totalTasks > 0 ? model.completedTasks / model.totalTasks : 0;

  const metaItems: MobileRowMetaItem[] = [
    {
      key: "tasks",
      label: t("projects.tasksCount", {
        completed: model.completedTasks,
        total: model.totalTasks,
      }),
    },
  ];
  if (project.targetDate) {
    metaItems.push({
      key: "target-date",
      label: project.targetDate,
      icon: <CalendarMinimalisticIcon size={12} color={theme.colors.mutedForeground} />,
    });
  }
  if (spaceName) {
    metaItems.push({ key: "space", label: spaceName });
  }

  return (
    <MobileRow
      testID={`project-row-${project.id}`}
      density="card"
      surface="canvas"
      accessibilityLabel={`${project.keyPrefix} ${project.name}`}
      onPress={() => onPress(project)}
      trailing={<AltArrowRightIcon size={15} color={theme.colors.statusIconForeground} />}
      meta={metaItems}
      title={
        <View style={styles.topLine}>
          <MobileBadge label={project.keyPrefix} size="sm" rounded="control" />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={theme.typography.rowTitle.maxFontSizeMultiplier}
            style={[styles.title, { color: theme.colors.foreground }]}
          >
            {project.name}
          </Text>
          <MobileBadge
            label={t(model.statusLabelKey)}
            tone={resolveProjectStatusBadgeTone(project.status)}
            size="sm"
          />
        </View>
      }
      subtitle={
        <View style={styles.cardBody}>
          {project.summary.trim().length > 0 ? (
            <Text
              numberOfLines={2}
              maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
              style={[styles.summary, { color: theme.colors.mutedForeground }]}
            >
              {project.summary.trim()}
            </Text>
          ) : null}
          <View style={styles.progressTrackWrap}>
            <View style={[styles.progressTrack, { backgroundColor: theme.colors.subtleSurface }]}>
              <View
                style={[
                  styles.progressFill,
                  {
                    backgroundColor:
                      project.status === "completed"
                        ? theme.colors.success
                        : theme.colors.actionTint,
                    width: `${Math.min(100, Math.round(progressRatio * 100))}%`,
                  },
                ]}
              />
            </View>
          </View>
        </View>
      }
    />
  );
}

export function NativeProjectsList({
  spaceId = null,
  spaceById,
  bottomPadding = 112,
  onSelectProject,
}: NativeProjectsListProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const [refreshing, setRefreshing] = useState(false);

  const projectsQuery = useInkadeProjects(
    { ...(spaceId ? { spaceId } : {}), includeArchived: false },
    { enabled: isConnected },
  );
  const tasksQuery = useInfiniteMobileTasks(
    { includeCompleted: true, ...(spaceId ? { spaceId } : {}) },
    { enabled: isConnected },
  );
  const workflowQuery = useInkadeWorkflowStates({}, { enabled: isConnected });

  const models = useMemo(
    () =>
      buildProjectSummaryModels(
        projectsQuery.data ?? [],
        tasksQuery.tasks,
        workflowQuery.data ?? [],
      ),
    [projectsQuery.data, tasksQuery.tasks, workflowQuery.data],
  );

  const handlePressProject = useCallback(
    (project: ProjectRecord) => {
      void triggerSelectionHaptic(hapticsEnabled);
      if (onSelectProject) {
        onSelectProject(project);
        return;
      }
      router.push(buildMobileTasksTabRoutePath({ projectId: project.id }));
    },
    [hapticsEnabled, onSelectProject],
  );

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    void Promise.all([projectsQuery.refetch(), tasksQuery.refetch()]).finally(() => {
      setRefreshing(false);
    });
  }, [projectsQuery, tasksQuery]);

  if (projectsQuery.isPending && models.length === 0) {
    return <MobileEmptyState variant="loading" />;
  }
  if (projectsQuery.isError && models.length === 0) {
    return <MobileEmptyState variant="error" onAction={() => void projectsQuery.refetch()} />;
  }

  return (
    <LegendList
      data={models}
      extraData={buildThemeListExtraData(theme)}
      keyExtractor={(item) => item.project.id}
      estimatedItemSize={106}
      recycleItems
      refreshing={refreshing}
      onRefresh={handleRefresh}
      contentContainerStyle={{ paddingBottom: bottomPadding }}
      renderItem={({ item }) => (
        <ProjectCardRow
          model={item}
          spaceName={spaceById?.get(item.project.spaceId)?.name}
          onPress={handlePressProject}
        />
      )}
      ListEmptyComponent={
        <MobileEmptyState
          title={t("projects.emptyTitle")}
          description={t("projects.emptyDesc")}
          icon={<FolderIcon size={24} color={theme.colors.mutedForeground} />}
        />
      }
    />
  );
}

const styles = StyleSheet.create({
  topLine: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: "600" },
  cardBody: { gap: 6 },
  summary: { fontSize: 13.5, lineHeight: 19 },
  progressTrackWrap: { paddingVertical: 2 },
  progressTrack: { height: 4, borderRadius: 2, overflow: "hidden" },
  progressFill: { height: 4, borderRadius: 2 },
});
