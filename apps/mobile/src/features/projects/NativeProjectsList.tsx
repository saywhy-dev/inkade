import type { ProjectRecord, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeProjects,
  useInkadeSpaces,
} from "@inkade/sdk/react";
import { LegendList } from "@legendapp/list/react-native";
import { AddCircleIcon } from "@solar-icons/react-native/linear/add-circle";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { CalendarMinimalisticIcon } from "@solar-icons/react-native/linear/calendar-minimalistic";
import { FolderIcon } from "@solar-icons/react-native/linear/folder";
import { useRouter } from "expo-router";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  MobileBadge,
  MobileButton,
  MobileCard,
  MobileEmptyState,
  MobileProgressBar,
  MobileSectionHeader,
  useTabDockBottomPadding,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useMobileWriteAccess } from "../../lib/useMobileWriteAccess.ts";
import { selectActiveSpaces } from "../../lib/view-models.ts";
import { useOptionalLocalVaultSession } from "../../providers/MobileSdkSyncProvider.tsx";
import { buildMobileProjectRoutePath } from "../../shell/deep-link-mapper.ts";
import {
  readLocalVaultProjects,
  readLocalVaultSpaces,
  useLocalVaultReplicaValue,
} from "../../shell/local-vault-queries.ts";
import { isMobileWorkspaceQueryEnabled } from "../../shell/mobile-session-mode.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { buildThemeListExtraData } from "../../theme/tokens.ts";
import {
  buildProjectSummaryModels,
  resolveProjectStatusBadgeTone,
  type ProjectSummaryCardModel,
} from "./project-helpers.ts";
import { ProjectFormSheet } from "./ProjectFormSheet.tsx";
import { PROJECT_STATUSES } from "@inkade/core";

export interface NativeProjectsListProps {
  readonly spaceId?: SpaceId | null | undefined;
  readonly spaceById?: ReadonlyMap<SpaceId, Space> | undefined;
  readonly bottomPadding?: number | undefined;
  readonly onSelectProject?: ((project: ProjectRecord) => void) | undefined;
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

  return (
    <View style={[styles.cardWrap, { paddingHorizontal: theme.spacing.screenX }]}>
      <MobileCard
        testID={`project-row-${project.id}`}
        surface="canvas"
        padding={14}
        accessibilityLabel={`${project.keyPrefix} ${project.name}`}
        style={styles.card}
        onPress={() => onPress(project)}
      >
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
          <AltArrowRightIcon size={15} color={theme.colors.statusIconForeground} />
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

        <MobileProgressBar
          value={progressRatio}
          tone={project.status === PROJECT_STATUSES.byKey.Completed ? "success" : "accent"}
          height={4}
        />

        <View style={styles.metaRow}>
          <Text
            maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
            style={[
              theme.typography.tabularNums,
              {
                color: theme.colors.mutedForeground,
                fontSize: theme.typography.caption.fontSize,
                lineHeight: theme.typography.caption.lineHeight,
              },
            ]}
          >
            {t("projects.tasksCount", {
              completed: model.completedTasks,
              total: model.totalTasks,
            })}
          </Text>
          {project.targetDate ? (
            <View style={styles.metaItem}>
              <CalendarMinimalisticIcon size={12} color={theme.colors.mutedForeground} />
              <Text
                maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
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
          {spaceName ? (
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
              style={{
                color: theme.colors.mutedForeground,
                fontSize: theme.typography.caption.fontSize,
                lineHeight: theme.typography.caption.lineHeight,
              }}
            >
              {spaceName}
            </Text>
          ) : null}
        </View>
      </MobileCard>
    </View>
  );
}

export function NativeProjectsList({
  spaceId = null,
  spaceById,
  bottomPadding,
  onSelectProject,
}: NativeProjectsListProps): React.ReactElement {
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const resolvedBottomPadding = useTabDockBottomPadding(bottomPadding);
  const isLocalOnly = useAppStore((s) => s.sessionMode === "local_only");
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const isQueryEnabled = useAppStore(isMobileWorkspaceQueryEnabled);
  const remoteEnabled = !isLocalOnly && isConnected;
  const localVaultSession = useOptionalLocalVaultSession();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const [refreshing, setRefreshing] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const writeAccess = useMobileWriteAccess({ spaceId, entityType: "project" });

  useEffect(() => {
    setCreateOpen(false);
    setRefreshing(false);
  }, [spaceId]);

  const projectsQuery = useInkadeProjects(
    { ...(spaceId ? { spaceId } : {}), includeArchived: false },
    { enabled: remoteEnabled },
  );
  const spacesQuery = useInkadeSpaces({ enabled: remoteEnabled });
  const localProjectsReader = useCallback(
    (replica: NonNullable<typeof localVaultSession>["observedReplicaStore"]) =>
      readLocalVaultProjects(replica, { ...(spaceId ? { spaceId } : {}) }),
    [spaceId],
  );
  const localSpacesReader = useCallback(
    (replica: NonNullable<typeof localVaultSession>["observedReplicaStore"]) =>
      readLocalVaultSpaces(replica, { includeArchived: false }),
    [],
  );
  const localProjects = useLocalVaultReplicaValue(
    localVaultSession,
    isLocalOnly && isQueryEnabled,
    localProjectsReader,
    [],
    `projects-list:${spaceId ? spaceId : "all"}`,
  );
  const localSpaces = useLocalVaultReplicaValue(
    localVaultSession,
    isLocalOnly && isQueryEnabled,
    localSpacesReader,
    [],
    "projects-spaces",
  );

  const activeSpaces = useMemo(() => {
    const fromQuery = selectActiveSpaces(isLocalOnly ? localSpaces.data : (spacesQuery.data ?? []));
    if (fromQuery.length > 0) return fromQuery;
    return spaceById ? [...spaceById.values()] : [];
  }, [isLocalOnly, localSpaces.data, spaceById, spacesQuery.data]);

  let canCreateProject = false;
  if (!isLocalOnly) {
    canCreateProject = spaceId
      ? writeAccess.canWriteInSpace(spaceId)
      : activeSpaces.some((space) => writeAccess.canWriteInSpace(space.id));
  }

  const models = useMemo(
    () => buildProjectSummaryModels(isLocalOnly ? localProjects.data : (projectsQuery.data ?? [])),
    [isLocalOnly, localProjects.data, projectsQuery.data],
  );

  const handlePressProject = useCallback(
    (project: ProjectRecord) => {
      void triggerSelectionHaptic(hapticsEnabled);
      if (onSelectProject) {
        onSelectProject(project);
        return;
      }
      router.push(buildMobileProjectRoutePath(project.id));
    },
    [router, hapticsEnabled, onSelectProject],
  );

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    const task = isLocalOnly ? localProjects.refetch() : projectsQuery.refetch();
    void task.finally(() => {
      setRefreshing(false);
    });
  }, [isLocalOnly, localProjects, projectsQuery]);

  const effectivePending = isLocalOnly ? localProjects.isPending : projectsQuery.isPending;
  const effectiveError = isLocalOnly ? false : projectsQuery.isError;
  if (effectivePending && models.length === 0) {
    return <MobileEmptyState variant="loading" />;
  }
  if (effectiveError && models.length === 0) {
    return <MobileEmptyState variant="error" onAction={() => void projectsQuery.refetch()} />;
  }

  return (
    <View style={styles.root}>
      <LegendList
        data={models}
        extraData={buildThemeListExtraData(theme)}
        keyExtractor={(item) => item.project.id}
        estimatedItemSize={120}
        recycleItems
        refreshing={refreshing}
        onRefresh={handleRefresh}
        contentContainerStyle={{ paddingTop: 6, paddingBottom: resolvedBottomPadding }}
        ListHeaderComponent={
          <View style={[styles.listHeader, { paddingHorizontal: theme.spacing.screenX }]}>
            <MobileSectionHeader
              title={t("mobile.projects.title")}
              count={models.length}
              icon={<FolderIcon size={14} color={theme.colors.statusIconForeground} />}
            />
            {canCreateProject ? (
              <MobileButton
                testID="projects-create-btn"
                variant="tonal"
                size="compact"
                label={t("mobile.projects.createBtn")}
                icon={<AddCircleIcon size={15} color={theme.colors.actionTint} />}
                onPress={() => setCreateOpen(true)}
              />
            ) : null}
          </View>
        }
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
            actionLabel={writeAccess.canWrite ? t("mobile.projects.createBtn") : undefined}
            onAction={writeAccess.canWrite ? () => setCreateOpen(true) : undefined}
            icon={<FolderIcon size={24} color={theme.colors.mutedForeground} />}
          />
        }
      />

      <ProjectFormSheet
        visible={createOpen}
        mode="create"
        spaces={activeSpaces}
        defaultSpaceId={spaceId ?? activeSpaces[0]?.id}
        onClose={() => setCreateOpen(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  listHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingBottom: 10,
  },
  cardWrap: { paddingBottom: 10 },
  card: { gap: 8 },
  topLine: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: "600" },
  summary: { fontSize: 13.5, lineHeight: 19 },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 12, flexWrap: "wrap" },
  metaItem: { flexDirection: "row", alignItems: "center", gap: 4 },
});
