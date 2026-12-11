import type { AdeThreadBinding, ProjectId, SpaceId, TaskId } from "@inkade/core";
import { router } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MobileEmptyState } from "../../components/native/index.ts";
import { FLOATING_DOCK_HEIGHT } from "../../shell/FloatingCapsuleTabBar.tsx";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  NativeTasksListBody,
  NativeTasksListOverlays,
  TasksProjectFilterBar,
  useNativeTaskLookups,
} from "./NativeTasksListParts.tsx";
import { useMobileTaskActions } from "./useMobileTaskActions.ts";

export interface NativeTasksListProps {
  readonly spaceId?: SpaceId | null | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly initialTaskId?: TaskId | null | undefined;
  readonly createSheetVisible?: boolean | undefined;
  readonly onCloseCreateSheet?: (() => void) | undefined;
  readonly bottomPadding?: number | undefined;
  readonly toastBottomOffset?: number | undefined;
  readonly showInlineControls?: boolean | undefined;
}

export function NativeTasksList({
  spaceId = null,
  projectId = null,
  initialTaskId = null,
  createSheetVisible,
  onCloseCreateSheet,
  bottomPadding,
  toastBottomOffset,
  showInlineControls = true,
}: NativeTasksListProps): React.ReactElement {
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const connection = useAppStore((s) => s.connection);
  const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
  const isOnline = useAppStore((s) => s.isOnline);
  const isConnected = connection.status === "connected";
  const workspaceId =
    activeWorkspaceId ?? (connection.status === "connected" ? connection.whoami.workspaceId : null);
  const resolvedBottomPadding = bottomPadding ?? Math.max(112, Math.max(insets.bottom, 10) + 96);
  const resolvedToastBottomOffset = toastBottomOffset ?? FLOATING_DOCK_HEIGHT + 24;

  const [selectedProjectId, setSelectedProjectId] = useState<ProjectId | null>(projectId);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(initialTaskId);
  const [internalCreateOpen, setInternalCreateOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    setSelectedProjectId(projectId);
  }, [projectId]);

  useEffect(() => {
    if (initialTaskId) setSelectedTaskId(initialTaskId);
  }, [initialTaskId]);

  const lookups = useNativeTaskLookups({
    isConnected,
    isOnline,
    spaceId,
    workspaceId,
    selectedProjectId,
    selectedTaskId,
  });
  const actions = useMobileTaskActions();

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    void lookups.refetchAll().finally(() => setRefreshing(false));
  }, [lookups]);

  const handleOpenDelegate = useCallback((binding: AdeThreadBinding) => {
    setSelectedTaskId(null);
    router.push(`/(tabs)/threads?threadId=${encodeURIComponent(binding.id)}`);
  }, []);

  if (lookups.tasksQuery.isPending && lookups.tasksQuery.tasks.length === 0) {
    return <MobileEmptyState variant="loading" />;
  }
  if (lookups.tasksQuery.isError && lookups.tasksQuery.tasks.length === 0) {
    return <MobileEmptyState variant="error" onAction={() => void lookups.tasksQuery.refetch()} />;
  }

  const effectiveCreateVisible = createSheetVisible ?? internalCreateOpen;
  const closeCreateSheet = onCloseCreateSheet ?? (() => setInternalCreateOpen(false));
  const selectedProject = selectedProjectId
    ? (lookups.projectsById.get(selectedProjectId) ?? null)
    : null;

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.canvas }]}>
      <TasksProjectFilterBar
        showInlineControls={showInlineControls}
        activeProjects={lookups.activeProjects}
        selectedProjectId={selectedProjectId}
        onOpenCreate={() => setInternalCreateOpen(true)}
        onSelectProject={setSelectedProjectId}
      />
      <NativeTasksListBody
        lookups={lookups}
        actions={actions}
        refreshing={refreshing}
        resolvedBottomPadding={resolvedBottomPadding}
        onRefresh={handleRefresh}
        onSelectTask={setSelectedTaskId}
      />
      <NativeTasksListOverlays
        selectedTask={lookups.selectedTask}
        workflowStatesById={lookups.workflowStatesById}
        workflowStates={lookups.workflowStates}
        projectsById={lookups.projectsById}
        memberNameById={lookups.memberNameById}
        bindingsById={lookups.bindingsById}
        effectiveCreateVisible={effectiveCreateVisible}
        activeSpaces={lookups.activeSpaces}
        activeProjects={lookups.activeProjects}
        spaceId={spaceId}
        selectedProject={selectedProject}
        actions={actions}
        resolvedToastBottomOffset={resolvedToastBottomOffset}
        onCloseDetail={() => setSelectedTaskId(null)}
        onOpenDelegate={handleOpenDelegate}
        onSelectProject={setSelectedProjectId}
        onCloseCreateSheet={closeCreateSheet}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
});
