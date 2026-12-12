import {
  todayLocalDateString,
  type AdeThreadBinding,
  type ProjectId,
  type ProjectRecord,
  type SpaceId,
  type WorkflowStateId,
  type WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeProjects,
  useInkadeSpaces,
  useInkadeThreadBindings,
  useInkadeWorkflowStates,
  useInkadeWorkspaceMembers,
} from "@inkade/sdk/react";
import { AddIcon } from "@solar-icons/react-native/linear/add";
import { ChecklistMinimalisticIcon } from "@solar-icons/react-native/linear/checklist-minimalistic";
import { CloseIcon } from "@solar-icons/react-native/linear/close";
import { FolderIcon } from "@solar-icons/react-native/linear/folder";
import { LegendList } from "@legendapp/list/react-native";
import React, { useCallback, useMemo } from "react";
import { ScrollView, StyleSheet } from "react-native";
import { MobileChip, MobileEmptyState, MobileUndoToast } from "../../components/native/index.ts";
import { selectActiveSpaces } from "../../lib/view-models.ts";
import type { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { buildThemeListExtraData } from "../../theme/tokens.ts";
import {
  enrichTasksForProjection,
  flattenTaskSections,
  groupMobileTasks,
  resolveTaskBinding,
  resolveTaskById,
  resolveTaskProject,
  type MobileTaskListRow,
} from "./task-helpers.ts";
import { TaskCreateSheet } from "./TaskCreateSheet.tsx";
import { TaskDetailSheet } from "./TaskDetailSheet.tsx";
import { TaskDetailStateSheet } from "./TaskDetailStateSheet.tsx";
import { TaskListRowItem } from "./TaskListRowItem.tsx";
import { useInfiniteMobileTasks } from "./useInfiniteMobileTasks.ts";
import { useMobileTaskActions } from "./useMobileTaskActions.ts";
import { useMobileTaskDetail } from "./useMobileTaskDetail.ts";

export function TasksProjectFilterBar({
  showInlineControls,
  activeProjects,
  selectedProjectId,
  onOpenCreate,
  onSelectProject,
}: {
  readonly showInlineControls: boolean;
  readonly activeProjects: readonly ProjectRecord[];
  readonly selectedProjectId: ProjectId | null;
  readonly onOpenCreate: () => void;
  readonly onSelectProject: (projectId: ProjectId | null) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  if (!showInlineControls && selectedProjectId === null && activeProjects.length === 0) {
    return null;
  }
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={[styles.filterBar, { paddingHorizontal: theme.spacing.screenX }]}
      style={styles.filterBarScroll}
    >
      {showInlineControls ? (
        <MobileChip
          testID="tasks-inline-create-btn"
          label={t("mobile.tasks.newTask")}
          tone="accent"
          icon={<AddIcon size={14} color={theme.colors.actionTint} />}
          onPress={onOpenCreate}
        />
      ) : null}
      {activeProjects.length > 0 ? (
        <MobileChip
          testID="tasks-filter-all-projects"
          label={t("mobile.tasks.allProjects")}
          selected={selectedProjectId === null}
          onPress={() => onSelectProject(null)}
        />
      ) : null}
      {activeProjects.map((proj) => (
        <MobileChip
          key={proj.id}
          testID={`tasks-filter-project-${proj.id}`}
          label={`${proj.keyPrefix} · ${proj.name}`}
          selected={selectedProjectId === proj.id}
          icon={
            selectedProjectId === proj.id ? (
              <CloseIcon size={13} color={theme.colors.actionTint} />
            ) : (
              <FolderIcon size={13} color={theme.colors.statusIconForeground} />
            )
          }
          onPress={() => onSelectProject(selectedProjectId === proj.id ? null : proj.id)}
        />
      ))}
    </ScrollView>
  );
}

export function useNativeTaskLookups(params: {
  readonly isConnected: boolean;
  readonly isOnline: boolean;
  readonly spaceId: SpaceId | null;
  readonly workspaceId: ReturnType<typeof useAppStore.getState>["activeWorkspaceId"];
  readonly selectedProjectId: ProjectId | null;
  readonly selectedTaskId: string | null;
}) {
  const { isConnected, isOnline, spaceId, workspaceId, selectedProjectId, selectedTaskId } = params;
  const tasksQuery = useInfiniteMobileTasks(
    {
      includeCompleted: true,
      ...(spaceId ? { spaceId } : {}),
      ...(selectedProjectId ? { projectId: selectedProjectId } : {}),
    },
    { enabled: isConnected },
  );
  const workflowQuery = useInkadeWorkflowStates({}, { enabled: isConnected });
  const projectsQuery = useInkadeProjects(
    { ...(spaceId ? { spaceId } : {}), includeArchived: false },
    { enabled: isConnected },
  );
  const spacesQuery = useInkadeSpaces({ enabled: isConnected });
  const bindingsQuery = useInkadeThreadBindings({}, { enabled: isConnected });
  const membersQuery = useInkadeWorkspaceMembers(workspaceId ?? undefined, {
    enabled: isConnected && isOnline,
  });

  const todayIso = todayLocalDateString();
  const activeSpaces = useMemo(() => selectActiveSpaces(spacesQuery.data ?? []), [spacesQuery.data]);
  const workflowStates = useMemo(() => workflowQuery.data ?? [], [workflowQuery.data]);
  const activeProjects = useMemo(
    () => (projectsQuery.data ?? []).filter((p) => p.archivedAt === null),
    [projectsQuery.data],
  );
  const workflowStatesById = useMemo(
    () => new Map<WorkflowStateId, WorkflowStateRecord>(workflowStates.map((wf) => [wf.id, wf])),
    [workflowStates],
  );
  const projectsById = useMemo(
    () => new Map<ProjectId, ProjectRecord>(activeProjects.map((proj) => [proj.id, proj])),
    [activeProjects],
  );
  const bindingsById = useMemo(
    () => new Map<string, AdeThreadBinding>((bindingsQuery.data ?? []).map((b) => [b.id, b])),
    [bindingsQuery.data],
  );
  const memberNameById = useMemo(
    () => new Map((membersQuery.data?.members ?? []).map((m) => [m.userId, m.name || m.email])),
    [membersQuery.data],
  );
  const projectedTasks = useMemo(
    () => enrichTasksForProjection(tasksQuery.tasks, workflowStatesById),
    [tasksQuery.tasks, workflowStatesById],
  );
  const rows = useMemo(
    () =>
      flattenTaskSections(
        groupMobileTasks(projectedTasks, {
          todayIso,
          spaceId,
          projectId: selectedProjectId,
          includeCompleted: true,
        }),
      ),
    [projectedTasks, selectedProjectId, spaceId, todayIso],
  );
  const selectedTask = useMemo(
    () => resolveTaskById(tasksQuery.tasks, selectedTaskId),
    [selectedTaskId, tasksQuery.tasks],
  );
  const taskDetail = useMobileTaskDetail(selectedTaskId, {
    enabled: isConnected,
    isOnline,
    placeholderTask: selectedTask,
  });
  const refetchAll = useCallback(
    () => Promise.all([tasksQuery.refetch(), projectsQuery.refetch(), workflowQuery.refetch()]),
    [projectsQuery, tasksQuery, workflowQuery],
  );

  return {
    todayIso,
    tasksQuery,
    activeSpaces,
    workflowStates,
    activeProjects,
    workflowStatesById,
    projectsById,
    bindingsById,
    memberNameById,
    rows,
    taskDetail,
    refetchAll,
  };
}

export function NativeTasksListOverlays({
  selectedTaskId,
  taskDetail,
  workflowStatesById,
  workflowStates,
  projectsById,
  memberNameById,
  bindingsById,
  effectiveCreateVisible,
  activeSpaces,
  activeProjects,
  spaceId,
  selectedProject,
  actions,
  resolvedToastBottomOffset,
  onCloseDetail,
  onOpenDelegate,
  onSelectProject,
  onCloseCreateSheet,
}: {
  readonly selectedTaskId: string | null;
  readonly taskDetail: ReturnType<typeof useMobileTaskDetail>;
  readonly workflowStatesById: ReadonlyMap<WorkflowStateId, WorkflowStateRecord>;
  readonly workflowStates: readonly WorkflowStateRecord[];
  readonly projectsById: ReadonlyMap<ProjectId, ProjectRecord>;
  readonly memberNameById: ReadonlyMap<string, string>;
  readonly bindingsById: ReadonlyMap<string, AdeThreadBinding>;
  readonly effectiveCreateVisible: boolean;
  readonly activeSpaces: ReturnType<typeof selectActiveSpaces>;
  readonly activeProjects: readonly ProjectRecord[];
  readonly spaceId: SpaceId | null;
  readonly selectedProject: ProjectRecord | null;
  readonly actions: ReturnType<typeof useMobileTaskActions>;
  readonly resolvedToastBottomOffset: number;
  readonly onCloseDetail: () => void;
  readonly onOpenDelegate: (binding: AdeThreadBinding) => void;
  readonly onSelectProject: (projectId: ProjectId) => void;
  readonly onCloseCreateSheet: () => void;
}): React.ReactElement {
  const selectedTask = taskDetail.task;
  const detailStateVisible = selectedTaskId !== null && taskDetail.status !== "ready";

  return (
    <>
      <TaskDetailSheet
        task={selectedTask}
        workflowState={selectedTask ? workflowStatesById.get(selectedTask.statusId) : null}
        workflowStates={workflowStates}
        project={selectedTask ? resolveTaskProject(selectedTask, projectsById) : null}
        assigneeName={
          selectedTask?.assigneeId
            ? (memberNameById.get(selectedTask.assigneeId) ?? selectedTask.assigneeId)
            : null
        }
        delegatedBinding={selectedTask ? resolveTaskBinding(selectedTask, bindingsById) : null}
        visible={taskDetail.status === "ready"}
        onClose={onCloseDetail}
        onToggleDone={(target, done) => void actions.toggleTaskDone(target, done)}
        onDeferTomorrow={(target) => void actions.deferTaskToTomorrow(target)}
        onChangePriority={(target, priority) => void actions.updateTaskPriority(target, priority)}
        onChangeStatus={(target, statusId) => void actions.updateTaskStatus(target, statusId)}
        onOpenDelegate={onOpenDelegate}
        onFilterByProject={(proj) => {
          onCloseDetail();
          onSelectProject(proj.id);
        }}
      />

      {detailStateVisible && taskDetail.status !== "idle" ? (
        <TaskDetailStateSheet
          status={taskDetail.status}
          onClose={onCloseDetail}
          onRetry={taskDetail.refetch}
        />
      ) : null}

      <TaskCreateSheet
        visible={effectiveCreateVisible}
        spaces={activeSpaces}
        projects={activeProjects}
        defaultSpaceId={spaceId ?? activeSpaces[0]?.id ?? null}
        defaultProjectId={selectedProject?.id ?? null}
        isSubmitting={actions.isMutating}
        onClose={onCloseCreateSheet}
        onCreate={actions.createFirstClassTask}
      />

      <MobileUndoToast
        visible={Boolean(actions.undoToast)}
        message={actions.undoToast?.message ?? ""}
        tone={actions.undoToast?.tone}
        onUndo={actions.undoToast?.onUndo}
        onDismiss={actions.dismissUndoToast}
        bottomOffset={resolvedToastBottomOffset}
      />
    </>
  );
}

export function NativeTasksListBody({
  lookups,
  actions,
  refreshing,
  resolvedBottomPadding,
  onRefresh,
  onSelectTask,
}: {
  readonly lookups: ReturnType<typeof useNativeTaskLookups>;
  readonly actions: ReturnType<typeof useMobileTaskActions>;
  readonly refreshing: boolean;
  readonly resolvedBottomPadding: number;
  readonly onRefresh: () => void;
  readonly onSelectTask: (taskId: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const renderRow = useCallback(
    ({ item: row }: { readonly item: MobileTaskListRow }) => {
      const task = row.kind === "task" ? row.item : null;
      return (
        <TaskListRowItem
          row={row}
          todayIso={lookups.todayIso}
          workflowState={task ? lookups.workflowStatesById.get(task.statusId) : undefined}
          project={task ? resolveTaskProject(task, lookups.projectsById) : undefined}
          assigneeName={
            task?.assigneeId
              ? (lookups.memberNameById.get(task.assigneeId) ?? task.assigneeId)
              : null
          }
          delegatedBinding={task ? resolveTaskBinding(task, lookups.bindingsById) : undefined}
          onSelectTask={onSelectTask}
          onToggleDone={(tItem, done) => void actions.toggleTaskDone(tItem, done)}
          onDeferTomorrow={(tItem) => void actions.deferTaskToTomorrow(tItem)}
        />
      );
    },
    [actions, lookups, onSelectTask],
  );

  if (lookups.tasksQuery.isPending && lookups.tasksQuery.tasks.length === 0) {
    return <MobileEmptyState variant="loading" testID="tasks-list-loading" />;
  }
  if (lookups.tasksQuery.isError && lookups.tasksQuery.tasks.length === 0) {
    return (
      <MobileEmptyState
        variant="error"
        testID="tasks-list-error"
        onAction={() => void lookups.tasksQuery.refetch()}
      />
    );
  }

  return (
    <LegendList
      testID="tasks-list"
      data={lookups.rows}
      extraData={buildThemeListExtraData(theme)}
      keyExtractor={(item) => item.key}
      getItemType={(item) => item.kind}
      estimatedItemSize={76}
      recycleItems
      refreshing={refreshing}
      onRefresh={onRefresh}
      onEndReachedThreshold={0.4}
      onEndReached={() => {
        if (lookups.tasksQuery.hasNextPage && !lookups.tasksQuery.isFetchingNextPage) {
          void lookups.tasksQuery.fetchNextPage();
        }
      }}
      renderItem={renderRow}
      contentContainerStyle={{ paddingBottom: resolvedBottomPadding }}
      ListEmptyComponent={
        <MobileEmptyState
          title={t("mobile.library.tasksEmpty")}
          icon={<ChecklistMinimalisticIcon size={24} color={theme.colors.mutedForeground} />}
        />
      }
    />
  );
}

const styles = StyleSheet.create({
  filterBarScroll: { flexGrow: 0, maxHeight: 46 },
  filterBar: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 6 },
});
