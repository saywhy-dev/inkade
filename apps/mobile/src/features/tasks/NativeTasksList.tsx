import {
  todayLocalDateString,
  type SpaceId,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeTasks } from "@inkade/sdk/react";
import { LegendList } from "@legendapp/list/react-native";
import { ChecklistMinimalisticIcon } from "@solar-icons/react-native/linear/checklist-minimalistic";
import { router } from "expo-router";
import React, { useCallback, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  MobileEmptyState,
  MobileUndoToast,
} from "../../components/native/index.ts";
import { FLOATING_DOCK_HEIGHT } from "../../shell/FloatingCapsuleTabBar.tsx";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { buildThemeListExtraData } from "../../theme/tokens.ts";
import {
  flattenTaskSections,
  getMobileTaskRowKey,
  groupMobileTasks,
  type MobileTaskListRow,
} from "./task-helpers.ts";
import { TaskDetailSheet } from "./TaskDetailSheet.tsx";
import { TaskListRowItem } from "./TaskListRowItem.tsx";
import { useMobileTaskActions } from "./useMobileTaskActions.ts";

export interface NativeTasksListProps {
  readonly spaceId?: SpaceId | null | undefined;
  readonly bottomPadding?: number | undefined;
  readonly toastBottomOffset?: number | undefined;
}

const EMPTY_TASKS: readonly WorkspaceTaskItem[] = [];

export function NativeTasksList({
  spaceId = null,
  bottomPadding,
  toastBottomOffset,
}: NativeTasksListProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const resolvedBottomPadding =
    bottomPadding ?? Math.max(112, Math.max(insets.bottom, 10) + 96);
  const resolvedToastBottomOffset = toastBottomOffset ?? FLOATING_DOCK_HEIGHT + 24;

  const tasksQuery = useInkadeTasks(
    {
      status: "all",
      ...(spaceId ? { spaceId } : {}),
      limit: 300,
    },
    { enabled: isConnected },
  );

  const actions = useMobileTaskActions();
  const [selectedTaskKey, setSelectedTaskKey] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const todayIso = todayLocalDateString();
  const allTasks = tasksQuery.data ?? EMPTY_TASKS;

  const rows = useMemo(() => {
    const sections = groupMobileTasks(allTasks, { todayIso, spaceId, includeCompleted: true });
    return flattenTaskSections(sections);
  }, [allTasks, spaceId, todayIso]);

  const selectedTask = useMemo(() => {
    if (!selectedTaskKey) return null;
    return allTasks.find((item) => getMobileTaskRowKey(item) === selectedTaskKey) ?? null;
  }, [allTasks, selectedTaskKey]);

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    void tasksQuery.refetch().finally(() => {
      setRefreshing(false);
    });
  }, [tasksQuery]);

  const handleOpenDocument = useCallback((documentId: string) => {
    router.push(`/doc/${documentId}`);
  }, []);

  const handleToggleDone = useCallback(
    (task: WorkspaceTaskItem) => {
      void actions.toggleTaskDone(task);
    },
    [actions],
  );

  const handleDeferTomorrow = useCallback(
    (task: WorkspaceTaskItem) => {
      void actions.deferTaskToTomorrow(task);
    },
    [actions],
  );

  const themeExtraData = buildThemeListExtraData(theme);

  const renderRow = useCallback(
    ({ item: row }: { readonly item: MobileTaskListRow }) => (
      <TaskListRowItem
        row={row}
        todayIso={todayIso}
        onSelectTask={setSelectedTaskKey}
        onToggleDone={handleToggleDone}
        onDeferTomorrow={handleDeferTomorrow}
      />
    ),
    [handleDeferTomorrow, handleToggleDone, todayIso],
  );

  if (tasksQuery.isPending && allTasks.length === 0) {
    return <MobileEmptyState variant="loading" />;
  }

  if (tasksQuery.isError && allTasks.length === 0) {
    return (
      <MobileEmptyState
        variant="error"
        onAction={() => void tasksQuery.refetch()}
      />
    );
  }

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.canvas }]}>
      <LegendList
        data={rows}
        extraData={themeExtraData}
        keyExtractor={(item) => item.key}
        getItemType={(item) => item.kind}
        estimatedItemSize={68}
        recycleItems
        refreshing={refreshing}
        onRefresh={handleRefresh}
        renderItem={renderRow}
        contentContainerStyle={{ paddingBottom: resolvedBottomPadding }}
        ListEmptyComponent={
          <MobileEmptyState
            title={t("mobile.library.tasksEmpty")}
            icon={<ChecklistMinimalisticIcon size={24} color={theme.colors.mutedForeground} />}
          />
        }
      />

      <TaskDetailSheet
        task={selectedTask}
        visible={Boolean(selectedTask)}
        onClose={() => setSelectedTaskKey(null)}
        onToggleDone={(task) => void actions.toggleTaskDone(task)}
        onDeferTomorrow={(task) => void actions.deferTaskToTomorrow(task)}
        onChangePriority={(task, priority) => void actions.updateTaskPriority(task, priority)}
        onOpenDocument={handleOpenDocument}
      />

      <MobileUndoToast
        visible={Boolean(actions.undoToast)}
        message={actions.undoToast?.message ?? ""}
        tone={actions.undoToast?.tone}
        onUndo={actions.undoToast?.onUndo}
        onDismiss={actions.dismissUndoToast}
        bottomOffset={resolvedToastBottomOffset}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
});
