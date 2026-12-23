import {
  asEntityCommentId,
  asProjectId,
  asTaskId,
  MOBILE_TASKS_VIEW_MODES,
  type EntityCommentId,
  type MobileTasksViewMode,
  type ProjectId,
  type TaskId,
  TASK_SCHEDULED_STATES,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { FolderIcon } from "@solar-icons/react-native/linear/folder";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { SettingsIcon } from "@solar-icons/react-native/linear/settings";
import { useRouter, useLocalSearchParams } from "expo-router";
import { navigateToTab } from "../../navigation/mobile-navigation.ts";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet } from "react-native";
import {
  MobileHeader,
  MobileScreen,
  type MobileHeaderAction,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { buildMobileTaskRoutePath } from "../../shell/deep-link-mapper.ts";
import { useOptionalLocalVaultSession } from "../../providers/MobileSdkSyncProvider.tsx";
import { readLocalVaultTasks, useLocalVaultReplicaValue } from "../../shell/local-vault-queries.ts";
import { isMobileWorkspaceQueryEnabled } from "../../shell/mobile-session-mode.ts";
import { useRequireMobileConnection } from "../../shell/useRequireMobileConnection.tsx";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { MobileAgendaView } from "./agenda/MobileAgendaView.tsx";
import { MobileTasksViewSwitch } from "./MobileTasksViewSwitch.tsx";
import { NativeTasksList } from "./NativeTasksList.tsx";
import { useInfiniteMobileTasks } from "./useInfiniteMobileTasks.ts";
import { useTasksWidgetIntegration } from "./useTasksWidgetIntegration.ts";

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
    readonly widgetAction?: string | string[];
    readonly expectedCompleted?: string | string[];
    readonly workspaceId?: string | string[];
    readonly widgetError?: string | string[];
  }>();
  const paramWidgetAction = firstParam(params.widgetAction)?.trim();
  const paramWidgetError = firstParam(params.widgetError)?.trim();
  useTasksWidgetIntegration({
    taskId: firstParam(params.taskId)?.trim(),
    widgetAction: paramWidgetAction,
    expectedCompleted: firstParam(params.expectedCompleted)?.trim(),
    workspaceId: firstParam(params.workspaceId)?.trim(),
    widgetError: paramWidgetError,
  });
  const [viewMode, setViewMode] = useState<MobileTasksViewMode>("list");
  const paramProjectId = useMemo(() => {
    const raw = firstParam(params.projectId)?.trim();
    return raw ? asProjectId(raw) : null;
  }, [params.projectId]);
  const [selectedProjectId, setSelectedProjectId] = useState<ProjectId | null>(paramProjectId);
  const initialTaskId = useMemo(() => {
    const raw = firstParam(params.taskId)?.trim();
    return raw ? asTaskId(raw) : null;
  }, [params.taskId]);
  const initialCommentId = useMemo<EntityCommentId | null>(() => {
    const raw = firstParam(params.commentId)?.trim();
    return raw ? asEntityCommentId(raw) : null;
  }, [params.commentId]);
  const handledDeepLinkRef = useRef<string | null>(null);

  useEffect(() => {
    setSelectedProjectId(paramProjectId);
  }, [paramProjectId]);

  const isLocalOnly = useAppStore((s) => s.sessionMode === "local_only");
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const isQueryEnabled = useAppStore(isMobileWorkspaceQueryEnabled);
  const localVaultSession = useOptionalLocalVaultSession();
  const unscheduledCountQuery = useInfiniteMobileTasks(
    {
      scheduledState: TASK_SCHEDULED_STATES.byKey.Unscheduled,
      includeCompleted: false,
      ...(selectedProjectId ? { projectId: selectedProjectId } : {}),
    },
    { enabled: !isLocalOnly && isConnected, pageSize: 1 },
  );
  const localUnscheduledReader = useCallback(
    (replica: NonNullable<typeof localVaultSession>["observedReplicaStore"]) =>
      readLocalVaultTasks(replica, {
        scheduledState: TASK_SCHEDULED_STATES.byKey.Unscheduled,
        includeCompleted: false,
        ...(selectedProjectId ? { projectId: selectedProjectId } : {}),
      }),
    [selectedProjectId],
  );
  const localUnscheduled = useLocalVaultReplicaValue(
    localVaultSession,
    isLocalOnly && isQueryEnabled,
    localUnscheduledReader,
    [],
    `unscheduled:${selectedProjectId ? selectedProjectId : "all"}`,
  );
  const unscheduledCount = isLocalOnly ? localUnscheduled.data.length : unscheduledCountQuery.total;

  useEffect(() => {
    if (paramWidgetAction || paramWidgetError) {
      return;
    }
    if (!initialTaskId) {
      handledDeepLinkRef.current = null;
      return;
    }
    const sig = JSON.stringify([initialTaskId, initialCommentId, paramProjectId]);
    if (handledDeepLinkRef.current === sig) return;
    handledDeepLinkRef.current = sig;
    router.setParams({ taskId: undefined, commentId: undefined });
    router.push(
      buildMobileTaskRoutePath(initialTaskId, {
        projectId: paramProjectId ?? undefined,
        commentId: initialCommentId ?? undefined,
      }),
    );
  }, [initialCommentId, initialTaskId, paramProjectId, paramWidgetAction, paramWidgetError, router]);

  const handleOpenAgendaTask = useCallback(
    (taskId: TaskId) => {
      router.push(
        buildMobileTaskRoutePath(taskId, selectedProjectId ? { projectId: selectedProjectId } : undefined),
      );
    },
    [router, selectedProjectId],
  );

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
      {viewMode === MOBILE_TASKS_VIEW_MODES.byKey.Agenda ||
      viewMode === MOBILE_TASKS_VIEW_MODES.byKey.Unscheduled ? (
        <MobileAgendaView
          projectId={selectedProjectId}
          activePane={
            viewMode === MOBILE_TASKS_VIEW_MODES.byKey.Unscheduled ? "unscheduled" : "timeline"
          }
          onRequestTimeline={() => setViewMode(MOBILE_TASKS_VIEW_MODES.byKey.Agenda)}
          onOpenTaskDetail={handleOpenAgendaTask}
        />
      ) : (
        <NativeTasksList
          projectId={selectedProjectId}
          onProjectIdChange={setSelectedProjectId}
          showInlineControls={false}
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
