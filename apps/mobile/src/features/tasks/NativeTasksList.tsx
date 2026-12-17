import type { AdeThreadBinding, EntityCommentId, ProjectId, SpaceId, TaskId } from "@inkade/core";
import { router } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMobileWriteAccess } from "../../lib/useMobileWriteAccess.ts";
import { buildMobileThreadsRoutePath } from "../../shell/deep-link-mapper.ts";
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
  readonly initialCommentId?: EntityCommentId | null | undefined;
  readonly createSheetVisible?: boolean | undefined;
  readonly onCloseCreateSheet?: (() => void) | undefined;
  readonly bottomPadding?: number | undefined;
  readonly showInlineControls?: boolean | undefined;
  readonly onDetailClosed?: (() => void) | undefined;
}

export function NativeTasksList({
  spaceId = null,
  projectId = null,
  initialTaskId = null,
  initialCommentId = null,
  createSheetVisible,
  onCloseCreateSheet,
  bottomPadding,
  showInlineControls = true,
  onDetailClosed,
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

  const [selectedProjectId, setSelectedProjectId] = useState<ProjectId | null>(projectId);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(initialTaskId);
  const [focusedCommentId, setFocusedCommentId] = useState<EntityCommentId | null>(initialCommentId);
  const [internalCreateOpen, setInternalCreateOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    setSelectedProjectId(projectId);
  }, [projectId]);

  useEffect(() => {
    if (initialTaskId) {
      setSelectedTaskId(initialTaskId);
      setFocusedCommentId(initialCommentId ?? null);
    } else if (initialCommentId) {
      setFocusedCommentId(initialCommentId);
    }
  }, [initialCommentId, initialTaskId]);

  const lookups = useNativeTaskLookups({
    isConnected,
    isOnline,
    spaceId,
    workspaceId,
    selectedProjectId,
    selectedTaskId,
  });
  const actions = useMobileTaskActions();
  const writeAccess = useMobileWriteAccess({ spaceId, entityType: "task" });

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    void lookups.refetchAll().finally(() => setRefreshing(false));
  }, [lookups]);

  const handleOpenDelegate = useCallback((binding: AdeThreadBinding) => {
    setSelectedTaskId(null);
    setFocusedCommentId(null);
    router.push(buildMobileThreadsRoutePath({ threadId: binding.id }));
  }, []);

  const handleCloseDetail = useCallback(() => {
    setSelectedTaskId(null);
    setFocusedCommentId(null);
    onDetailClosed?.();
  }, [onDetailClosed]);

  const handleSelectTask = useCallback((taskId: string) => {
    setSelectedTaskId(taskId);
    setFocusedCommentId(null);
  }, []);

  const handleOpenCreate = useCallback(() => {
    setInternalCreateOpen(true);
  }, []);

  const effectiveCreateVisible = createSheetVisible === true || internalCreateOpen;
  const closeCreateSheet = useCallback(() => {
    setInternalCreateOpen(false);
    onCloseCreateSheet?.();
  }, [onCloseCreateSheet]);
  const selectedProject = selectedProjectId
    ? (lookups.projectsById.get(selectedProjectId) ?? null)
    : null;
  const canCreate =
    writeAccess.canWrite &&
    lookups.activeSpaces.some((s) => writeAccess.canWriteInSpace(s.id)) &&
    (!selectedProject || writeAccess.canWriteInSpace(selectedProject.spaceId));

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.canvas }]}>
      <TasksProjectFilterBar
        showInlineControls={showInlineControls}
        canCreate={canCreate}
        activeProjects={lookups.activeProjects}
        selectedProjectId={selectedProjectId}
        onOpenCreate={handleOpenCreate}
        onSelectProject={setSelectedProjectId}
      />
      <NativeTasksListBody
        lookups={lookups}
        actions={actions}
        writeAccess={writeAccess}
        canCreate={canCreate}
        refreshing={refreshing}
        resolvedBottomPadding={resolvedBottomPadding}
        hasActiveFilter={selectedProjectId !== null}
        onClearFilter={() => setSelectedProjectId(null)}
        onOpenCreate={handleOpenCreate}
        onRefresh={handleRefresh}
        onSelectTask={handleSelectTask}
      />
      <NativeTasksListOverlays
        selectedTaskId={selectedTaskId}
        focusedCommentId={focusedCommentId}
        taskDetail={lookups.taskDetail}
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
        writeAccess={writeAccess}
        actions={actions}
        onCloseDetail={handleCloseDetail}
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
