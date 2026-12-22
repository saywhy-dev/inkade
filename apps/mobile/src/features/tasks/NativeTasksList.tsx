import type { ProjectId, SpaceId } from "@inkade/core";
import { useRouter } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useTabDockBottomPadding } from "../../components/native/index.ts";
import { useMobileWriteAccess } from "../../lib/useMobileWriteAccess.ts";
import { useOptionalLocalVaultSession } from "../../providers/MobileSdkSyncProvider.tsx";
import { buildMobileTaskRoutePath } from "../../shell/deep-link-mapper.ts";
import { isMobileWorkspaceQueryEnabled } from "../../shell/mobile-session-mode.ts";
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
  readonly onProjectIdChange?: ((projectId: ProjectId | null) => void) | undefined;
  readonly createSheetVisible?: boolean | undefined;
  readonly onCloseCreateSheet?: (() => void) | undefined;
  readonly bottomPadding?: number | undefined;
  readonly showInlineControls?: boolean | undefined;
}

export function NativeTasksList({
  spaceId = null,
  projectId = null,
  onProjectIdChange,
  createSheetVisible,
  onCloseCreateSheet,
  bottomPadding,
  showInlineControls = true,
}: NativeTasksListProps): React.ReactElement {
  const router = useRouter();
  const { theme } = useMobileTheme();
  const resolvedBottomPadding = useTabDockBottomPadding(bottomPadding);
  const connection = useAppStore((s) => s.connection);
  const sessionMode = useAppStore((s) => s.sessionMode);
  const isLocalOnly = sessionMode === "local_only";
  const isQueryEnabled = isMobileWorkspaceQueryEnabled({ connection, sessionMode });
  const localVaultSession = useOptionalLocalVaultSession();
  const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
  const isOnline = useAppStore((s) => s.isOnline);
  const isConnected = connection.status === "connected";
  const workspaceId =
    activeWorkspaceId ?? (connection.status === "connected" ? connection.whoami.workspaceId : null);

  const [selectedProjectId, setSelectedProjectId] = useState<ProjectId | null>(projectId);
  const [internalCreateOpen, setInternalCreateOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    setSelectedProjectId(projectId);
  }, [projectId]);

  const handleSelectProject = useCallback(
    (nextProjectId: ProjectId | null) => {
      setSelectedProjectId(nextProjectId);
      onProjectIdChange?.(nextProjectId);
    },
    [onProjectIdChange],
  );

  const lookups = useNativeTaskLookups({
    isConnected,
    isLocalOnly,
    isQueryEnabled,
    localVaultSession,
    isOnline,
    spaceId,
    workspaceId,
    selectedProjectId,
  });
  const actions = useMobileTaskActions();
  const writeAccess = useMobileWriteAccess({ spaceId, entityType: "task" });

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    void lookups.refetchAll().finally(() => setRefreshing(false));
  }, [lookups]);

  const handleSelectTask = useCallback(
    (taskId: string) => {
      router.push(
        buildMobileTaskRoutePath(taskId, selectedProjectId ? { projectId: selectedProjectId } : undefined),
      );
    },
    [router, selectedProjectId],
  );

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
  const canCreate = isLocalOnly
    ? Boolean(localVaultSession?.principal.canWrite)
    : lookups.activeSpaces.some((s) => writeAccess.canWriteInSpace(s.id)) &&
      (!selectedProject || writeAccess.canWriteInSpace(selectedProject.spaceId));

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.canvas }]}>
      <TasksProjectFilterBar
        showInlineControls={showInlineControls}
        canCreate={canCreate}
        activeProjects={lookups.activeProjects}
        selectedProjectId={selectedProjectId}
        onOpenCreate={handleOpenCreate}
        onSelectProject={handleSelectProject}
      />
      <NativeTasksListBody
        lookups={lookups}
        actions={actions}
        writeAccess={writeAccess}
        canCreate={canCreate}
        refreshing={refreshing}
        resolvedBottomPadding={resolvedBottomPadding}
        hasActiveFilter={selectedProjectId !== null}
        onClearFilter={() => handleSelectProject(null)}
        onOpenCreate={handleOpenCreate}
        onRefresh={handleRefresh}
        onSelectTask={handleSelectTask}
      />
      <NativeTasksListOverlays
        effectiveCreateVisible={effectiveCreateVisible}
        activeSpaces={lookups.activeSpaces}
        activeProjects={lookups.activeProjects}
        spaceId={spaceId}
        selectedProject={selectedProject}
        writeAccess={writeAccess}
        actions={actions}
        onCloseCreateSheet={closeCreateSheet}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
});
