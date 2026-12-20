import { asEntityCommentId, asProjectId, asTaskId, type EntityCommentId, type TaskId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { FolderIcon } from "@solar-icons/react-native/linear/folder";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { SettingsIcon } from "@solar-icons/react-native/linear/settings";
import { useRouter, useLocalSearchParams } from "expo-router";
import { navigateToTab } from "../../navigation/mobile-navigation.ts";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet } from "react-native";
import {
  MobileHeader,
  MobileScreen,
  type MobileHeaderAction,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useRequireMobileConnection } from "../../shell/useRequireMobileConnection.tsx";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { MobileAgendaView } from "./agenda/MobileAgendaView.tsx";
import {
  MobileTasksViewSwitch,
  type MobileTasksViewMode,
} from "./MobileTasksViewSwitch.tsx";
import { NativeTasksList } from "./NativeTasksList.tsx";
import { isTaskRecordDone } from "./task-helpers.ts";
import { useInfiniteMobileTasks } from "./useInfiniteMobileTasks.ts";

function firstParam(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

/**
 * Primary Tasks tab screen: root-style header with unified [search, settings]
 * slots and a single-row control band pairing view switch with compact actions.
 */
export function MobileTasksTabScreen(): React.ReactElement {
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const connectionGate = useRequireMobileConnection();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const params = useLocalSearchParams<{
    readonly projectId?: string | string[];
    readonly taskId?: string | string[];
    readonly commentId?: string | string[];
  }>();
  const [viewMode, setViewMode] = useState<MobileTasksViewMode>("list");
  const [agendaDetailTaskId, setAgendaDetailTaskId] = useState<TaskId | null>(null);

  const projectId = useMemo(() => {
    const raw = firstParam(params.projectId)?.trim();
    return raw ? asProjectId(raw) : null;
  }, [params.projectId]);
  const initialTaskId = useMemo(() => {
    const raw = firstParam(params.taskId)?.trim();
    return raw ? asTaskId(raw) : null;
  }, [params.taskId]);
  const initialCommentId = useMemo<EntityCommentId | null>(() => {
    const raw = firstParam(params.commentId)?.trim();
    return raw ? asEntityCommentId(raw) : null;
  }, [params.commentId]);

  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const tasksQuery = useInfiniteMobileTasks(
    { includeCompleted: true, ...(projectId ? { projectId } : {}) },
    { enabled: isConnected },
  );
  const unscheduledCount = useMemo(
    () =>
      tasksQuery.tasks.filter(
        (task) =>
          task.trashedAt === null &&
          !isTaskRecordDone(task) &&
          task.scheduledDate === null,
      ).length,
    [tasksQuery.tasks],
  );

  useEffect(() => {
    if (initialTaskId || initialCommentId) {
      setViewMode("list");
    }
  }, [initialCommentId, initialTaskId]);

  const handleDetailClosed = useCallback(() => {
    setAgendaDetailTaskId(null);
    router.setParams({ taskId: undefined, commentId: undefined });
  }, [router]);

  const handleOpenAgendaTask = useCallback((taskId: TaskId) => {
    setAgendaDetailTaskId(taskId);
    setViewMode("list");
  }, []);

  const headerActions = useMemo<readonly MobileHeaderAction[]>(
    () => [
      {
        key: "search",
        icon: <MagnifierIcon size={21} color={theme.colors.statusIconForeground} />,
        accessibilityLabel: t("mobile.search.title"),
        testID: "tasks-search-btn",
        onPress: () => router.push("/search"),
      },
      {
        key: "settings",
        icon: <SettingsIcon size={21} color={theme.colors.statusIconForeground} />,
        accessibilityLabel: t("mobile.settings.title"),
        testID: "tasks-settings-btn",
        onPress: () => router.push("/settings"),
      },
    ],
    [router, t, theme.colors.statusIconForeground],
  );

  if (connectionGate) return connectionGate;

  return (
    <MobileScreen surface="canvas" testID="tasks-screen">
      <MobileHeader
        variant="root"
        title={t("mobile.tabs.tasks")}
        actions={headerActions}
        testID="tasks-header"
      />
      <MobileTasksViewSwitch
        value={viewMode}
        unscheduledCount={unscheduledCount}
        onChange={setViewMode}
        trailing={
          <Pressable
            testID="tasks-open-projects-btn"
            accessibilityRole="button"
            accessibilityLabel={t("projects.title")}
            hitSlop={6}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              navigateToTab(router, "library", { view: "projects" });
            }}
            style={({ pressed }) => [
              styles.iconBtn,
              {
                backgroundColor: theme.colors.subtleSurface,
                borderColor: theme.colors.surfaceRim,
                borderRadius: 19,
                opacity: pressed ? 0.78 : 1,
              },
            ]}
          >
            <FolderIcon size={17} color={theme.colors.statusIconForeground} />
          </Pressable>
        }
      />
      {viewMode === "agenda" || viewMode === "unscheduled" ? (
        <MobileAgendaView
          projectId={projectId}
          activePane={viewMode === "unscheduled" ? "unscheduled" : "timeline"}
          onRequestTimeline={() => setViewMode("agenda")}
          onOpenTaskDetail={handleOpenAgendaTask}
        />
      ) : (
        <NativeTasksList
          projectId={projectId}
          initialTaskId={agendaDetailTaskId ?? initialTaskId}
          initialCommentId={agendaDetailTaskId ? null : initialCommentId}
          showInlineControls={false}
          onDetailClosed={handleDetailClosed}
        />
      )}
    </MobileScreen>
  );
}

const styles = StyleSheet.create({
  iconBtn: {
    width: 38,
    height: 38,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
  },
});
