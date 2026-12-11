import type { ProjectRecord, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeProjects, useInkadeWorkflowStates } from "@inkade/sdk/react";
import { LegendList } from "@legendapp/list/react-native";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { CalendarMinimalisticIcon } from "@solar-icons/react-native/linear/calendar-minimalistic";
import { FolderIcon } from "@solar-icons/react-native/linear/folder";
import { router } from "expo-router";
import React, { useCallback, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { MobileEmptyState } from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import { buildThemeListExtraData } from "../../theme/tokens.ts";
import { useInfiniteMobileTasks } from "../tasks/useInfiniteMobileTasks.ts";
import { buildProjectSummaryModels, type ProjectSummaryCardModel } from "./project-helpers.ts";

export interface NativeProjectsListProps {
  readonly spaceId?: SpaceId | null | undefined;
  readonly spaceById?: ReadonlyMap<SpaceId, Space> | undefined;
  readonly bottomPadding?: number | undefined;
  readonly onSelectProject?: ((project: ProjectRecord) => void) | undefined;
}

function resolveProjectStatusTone(
  status: ProjectRecord["status"],
  theme: MobileTheme,
): { readonly fg: string; readonly bg: string } {
  if (status === "in_progress") {
    return { fg: theme.colors.actionTint, bg: theme.colors.actionTintSubtle };
  }
  if (status === "completed") {
    return { fg: theme.colors.success, bg: theme.colors.successSubtle };
  }
  if (status === "paused") {
    return { fg: theme.colors.warning, bg: theme.colors.warningSubtle };
  }
  return { fg: theme.colors.mutedForeground, bg: theme.colors.subtleSurface };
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
  const statusTone = resolveProjectStatusTone(project.status, theme);
  const progressRatio = model.totalTasks > 0 ? model.completedTasks / model.totalTasks : 0;

  return (
    <Pressable
      testID={`project-row-${project.id}`}
      accessibilityRole="button"
      accessibilityLabel={`${project.keyPrefix} ${project.name}`}
      onPress={() => onPress(project)}
      style={({ pressed }) => [
        styles.row,
        {
          paddingHorizontal: theme.spacing.screenX,
          backgroundColor: pressed ? theme.colors.subtleSurface : theme.colors.canvas,
          borderBottomColor: theme.colors.hairline,
        },
      ]}
    >
      <View style={styles.topLine}>
        <View style={[styles.keyPill, { backgroundColor: theme.colors.subtleSurface }]}>
          <Text maxFontSizeMultiplier={1.15} style={[styles.keyText, { color: theme.colors.foreground }]}>
            {project.keyPrefix}
          </Text>
        </View>
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={theme.typography.rowTitle.maxFontSizeMultiplier}
          style={[styles.title, { color: theme.colors.foreground }]}
        >
          {project.name}
        </Text>
        <View style={[styles.statusBadge, { backgroundColor: statusTone.bg }]}>
          <Text maxFontSizeMultiplier={1.15} style={[styles.statusText, { color: statusTone.fg }]}>
            {t(model.statusLabelKey)}
          </Text>
        </View>
      </View>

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
                backgroundColor: project.status === "completed" ? theme.colors.success : theme.colors.actionTint,
                width: `${Math.min(100, Math.round(progressRatio * 100))}%`,
              },
            ]}
          />
        </View>
      </View>

      <View style={styles.footerMeta}>
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
          style={[styles.metaText, theme.typography.tabularNums, { color: theme.colors.mutedForeground }]}
        >
          {t("projects.tasksCount", { completed: model.completedTasks, total: model.totalTasks })}
        </Text>
        {project.targetDate ? (
          <View style={styles.targetDateWrap}>
            <CalendarMinimalisticIcon size={12} color={theme.colors.mutedForeground} />
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
              style={[styles.metaText, theme.typography.tabularNums, { color: theme.colors.mutedForeground }]}
            >
              {project.targetDate}
            </Text>
          </View>
        ) : null}
        {spaceName ? (
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
            style={[styles.metaText, { color: theme.colors.mutedForeground }]}
          >
            {spaceName}
          </Text>
        ) : null}
        <View style={styles.trailingArrow}>
          <AltArrowRightIcon size={15} color={theme.colors.statusIconForeground} />
        </View>
      </View>
    </Pressable>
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
      router.push(`/tasks?projectId=${encodeURIComponent(project.id)}`);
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
  row: {
    paddingVertical: 14,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  topLine: { flexDirection: "row", alignItems: "center", gap: 8 },
  keyPill: { borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2 },
  keyText: { fontSize: 11.5, lineHeight: 15, fontWeight: "700", fontVariant: ["tabular-nums"] },
  title: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: "600" },
  statusBadge: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 },
  statusText: { fontSize: 11.5, lineHeight: 15, fontWeight: "600" },
  summary: { fontSize: 13.5, lineHeight: 19 },
  progressTrackWrap: { paddingVertical: 2 },
  progressTrack: { height: 4, borderRadius: 2, overflow: "hidden" },
  progressFill: { height: 4, borderRadius: 2 },
  footerMeta: { flexDirection: "row", alignItems: "center", gap: 10 },
  metaText: { fontSize: 12.5, lineHeight: 17 },
  targetDateWrap: { flexDirection: "row", alignItems: "center", gap: 4 },
  trailingArrow: { marginLeft: "auto" },
});
