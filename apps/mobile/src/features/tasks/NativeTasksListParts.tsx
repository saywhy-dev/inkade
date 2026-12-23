import {
  type AdeThreadBinding,
  type ProjectId,
  type ProjectRecord,
  type SpaceId,
  type TaskRecord,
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
} from "@inkade/client-runtime";
import { AddIcon } from "@solar-icons/react-native/linear/add";
import { ChecklistMinimalisticIcon } from "@solar-icons/react-native/linear/checklist-minimalistic";
import { FolderIcon } from "@solar-icons/react-native/linear/folder";
import { LegendList } from "@legendapp/list/react-native";
import React, { useCallback, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import {
  MOBILE_NATIVE_I18N_KEYS,
  MobileBadge,
  MobileButton,
  MobileChip,
  MobileEmptyState,
  MobileFilterBar,
  type MobileFilterOption,
} from "../../components/native/index.ts";
import { useMobileWriteAccess, type MobileWriteAccess } from "../../lib/useMobileWriteAccess.ts";
import { selectActiveSpaces } from "../../lib/view-models.ts";
import type { LocalVaultSession } from "../../api/local-vault-session.ts";
import {
  readLocalVaultProjects,
  readLocalVaultSpaces,
  readLocalVaultTasks,
  useLocalVaultReplicaValue,
} from "../../shell/local-vault-queries.ts";
import type { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { buildThemeListExtraData } from "../../theme/tokens.ts";
import {
  enrichTasksForProjection,
  flattenTaskSections,
  groupMobileTasks,
  resolveTaskBinding,
  resolveTaskProject,
  type MobileTaskListRow,
} from "./task-helpers.ts";
import { TaskCreateSheet } from "./TaskCreateSheet.tsx";
import { MobileTaskQuickSheet } from "./MobileTaskQuickSheet.tsx";
import { TaskListRowItem } from "./TaskListRowItem.tsx";
import { useInfiniteMobileTasks } from "./useInfiniteMobileTasks.ts";
import { useMobileTaskActions } from "./useMobileTaskActions.ts";
import { useTodayLocalIso } from "./useTodayLocalIso.ts";

const ALL_PROJECTS_KEY = "__all_projects__";

export function TasksProjectFilterBar({
  showInlineControls,
  canCreate = true,
  activeProjects,
  selectedProjectId,
  onOpenCreate,
  onSelectProject,
}: {
  readonly showInlineControls: boolean;
  readonly canCreate?: boolean | undefined;
  readonly activeProjects: readonly ProjectRecord[];
  readonly selectedProjectId: ProjectId | null;
  readonly onOpenCreate: () => void;
  readonly onSelectProject: (projectId: ProjectId | null) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const filterOptions = useMemo<readonly MobileFilterOption<string>[]>(
    () => [
      {
        key: ALL_PROJECTS_KEY,
        label: t("mobile.tasks.allProjects"),
        testID: "tasks-filter-all-projects",
      },
      ...activeProjects.map((proj) => ({
        key: proj.id,
        label: `${proj.keyPrefix} · ${proj.name}`,
        icon: <FolderIcon size={13} color={theme.colors.statusIconForeground} />,
        testID: `tasks-filter-project-${proj.id}`,
      })),
    ],
    [activeProjects, t, theme.colors.statusIconForeground],
  );

  if ((!showInlineControls || !canCreate) && selectedProjectId === null && activeProjects.length === 0) {
    return null;
  }

  return (
    <View style={styles.filterBarWrap}>
      <MobileFilterBar
        testID="tasks-project-filter-bar"
        options={selectedProjectId !== null || activeProjects.length > 0 ? filterOptions : []}
        selectedKey={selectedProjectId ?? ALL_PROJECTS_KEY}
        allKey={ALL_PROJECTS_KEY}
        onSelect={(next) => {
          onSelectProject(!next || next === ALL_PROJECTS_KEY ? null : (next as ProjectId));
        }}
        leadingAction={
          showInlineControls && canCreate ? (
            <MobileChip
              testID="tasks-inline-create-btn"
              label={t("mobile.tasks.newTask")}
              tone="accent"
              icon={<AddIcon size={14} color={theme.colors.actionTint} />}
              onPress={onOpenCreate}
            />
          ) : undefined
        }
      />
    </View>
  );
}

export function useNativeTaskLookups(params: {
  readonly isConnected: boolean;
  readonly isLocalOnly?: boolean | undefined;
  readonly isQueryEnabled?: boolean | undefined;
  readonly localVaultSession?: LocalVaultSession | null | undefined;
  readonly isOnline: boolean;
  readonly spaceId: SpaceId | null;
  readonly workspaceId: ReturnType<typeof useAppStore.getState>["activeWorkspaceId"];
  readonly selectedProjectId: ProjectId | null;
}) {
  const {
    isConnected,
    isLocalOnly = false,
    isQueryEnabled = isConnected,
    localVaultSession = null,
    isOnline,
    spaceId,
    workspaceId,
    selectedProjectId,
  } = params;
  const remoteEnabled = !isLocalOnly && isConnected;
  const tasksQuery = useInfiniteMobileTasks(
    {
      includeCompleted: true,
      ...(spaceId ? { spaceId } : {}),
      ...(selectedProjectId ? { projectId: selectedProjectId } : {}),
    },
    { enabled: remoteEnabled },
  );
  const workflowQuery = useInkadeWorkflowStates({}, { enabled: remoteEnabled });
  const projectsQuery = useInkadeProjects(
    { ...(spaceId ? { spaceId } : {}), includeArchived: false },
    { enabled: remoteEnabled },
  );
  const spacesQuery = useInkadeSpaces({ enabled: remoteEnabled });
  const bindingsQuery = useInkadeThreadBindings({}, { enabled: remoteEnabled });
  const membersQuery = useInkadeWorkspaceMembers(workspaceId ?? undefined, {
    enabled: remoteEnabled && isOnline,
  });

  const localTasksReader = useCallback(
    (replica: LocalVaultSession["observedReplicaStore"]) =>
      readLocalVaultTasks(replica, {
        includeCompleted: true,
        ...(spaceId ? { spaceId } : {}),
        ...(selectedProjectId ? { projectId: selectedProjectId } : {}),
      }),
    [selectedProjectId, spaceId],
  );
  const localProjectsReader = useCallback(
    (replica: LocalVaultSession["observedReplicaStore"]) =>
      readLocalVaultProjects(replica, { ...(spaceId ? { spaceId } : {}) }),
    [spaceId],
  );
  const localSpacesReader = useCallback(
    (replica: LocalVaultSession["observedReplicaStore"]) =>
      readLocalVaultSpaces(replica, { includeArchived: false }),
    [],
  );
  const localTasks = useLocalVaultReplicaValue(
    localVaultSession,
    isLocalOnly && isQueryEnabled,
    localTasksReader,
    [],
    `tasks:${spaceId ? spaceId : "all"}:${selectedProjectId ? selectedProjectId : "all"}`,
  );
  const localProjects = useLocalVaultReplicaValue(
    localVaultSession,
    isLocalOnly && isQueryEnabled,
    localProjectsReader,
    [],
    `projects:${spaceId ? spaceId : "all"}`,
  );
  const localSpaces = useLocalVaultReplicaValue(
    localVaultSession,
    isLocalOnly && isQueryEnabled,
    localSpacesReader,
    [],
    "task-spaces",
  );

  const todayIso = useTodayLocalIso();
  const activeSpaces = useMemo(
    () => selectActiveSpaces(isLocalOnly ? localSpaces.data : (spacesQuery.data ?? [])),
    [isLocalOnly, localSpaces.data, spacesQuery.data],
  );
  const workflowStates = useMemo(
    () => (isLocalOnly ? [] : (workflowQuery.data ?? [])),
    [isLocalOnly, workflowQuery.data],
  );
  const activeProjects = useMemo(
    () =>
      isLocalOnly
        ? localProjects.data
        : (projectsQuery.data ?? []).filter((p) => p.archivedAt === null),
    [isLocalOnly, localProjects.data, projectsQuery.data],
  );
  const effectiveTasks = isLocalOnly ? localTasks.data : tasksQuery.tasks;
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
    () => enrichTasksForProjection(effectiveTasks, workflowStatesById),
    [effectiveTasks, workflowStatesById],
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
  const refetchAll = useCallback(
    () =>
      isLocalOnly
        ? Promise.all([localTasks.refetch(), localProjects.refetch(), localSpaces.refetch()])
        : Promise.all([tasksQuery.refetch(), projectsQuery.refetch(), workflowQuery.refetch()]),
    [isLocalOnly, localProjects, localSpaces, localTasks, projectsQuery, tasksQuery, workflowQuery],
  );

  return {
    todayIso,
    tasksQuery: isLocalOnly
      ? {
          ...tasksQuery,
          tasks: localTasks.data,
          total: localTasks.data.length,
          isPending: localTasks.isPending,
          isError: false,
          hasNextPage: false,
          isFetchingNextPage: false,
          refetch: localTasks.refetch,
        }
      : tasksQuery,
    activeSpaces,
    workflowStates,
    activeProjects,
    workflowStatesById,
    projectsById,
    bindingsById,
    memberNameById,
    rows,
    refetchAll,
  };
}

export function NativeTasksListOverlays({
  effectiveCreateVisible,
  activeSpaces,
  activeProjects,
  spaceId,
  selectedProject,
  writeAccess,
  actions,
  onCloseCreateSheet,
}: {
  readonly effectiveCreateVisible: boolean;
  readonly activeSpaces: ReturnType<typeof selectActiveSpaces>;
  readonly activeProjects: readonly ProjectRecord[];
  readonly spaceId: SpaceId | null;
  readonly selectedProject: ProjectRecord | null;
  readonly writeAccess: MobileWriteAccess;
  readonly actions: ReturnType<typeof useMobileTaskActions>;
  readonly onCloseCreateSheet: () => void;
}): React.ReactElement {
  const writableSpaces = useMemo(
    () => activeSpaces.filter((s) => writeAccess.canWriteInSpace(s.id)),
    [activeSpaces, writeAccess],
  );
  const canCreate =
    writableSpaces.length > 0 &&
    (!selectedProject || writeAccess.canWriteInSpace(selectedProject.spaceId));
  const writableProjects = useMemo(
    () => activeProjects.filter((proj) => writeAccess.canWriteInSpace(proj.spaceId)),
    [activeProjects, writeAccess],
  );

  return (
    <TaskCreateSheet
      visible={effectiveCreateVisible && canCreate}
      spaces={writableSpaces}
      projects={writableProjects}
      defaultSpaceId={spaceId ?? writableSpaces[0]?.id ?? null}
      defaultProjectId={selectedProject?.id ?? null}
      isSubmitting={actions.isMutating}
      onClose={onCloseCreateSheet}
      onCreate={actions.createFirstClassTask}
    />
  );
}

export function NativeTasksListBody({
  lookups,
  actions,
  writeAccess,
  canCreate = true,
  refreshing,
  resolvedBottomPadding,
  hasActiveFilter = false,
  onClearFilter,
  onOpenCreate,
  onRefresh,
  onSelectTask,
}: {
  readonly lookups: ReturnType<typeof useNativeTaskLookups>;
  readonly actions: ReturnType<typeof useMobileTaskActions>;
  readonly writeAccess?: MobileWriteAccess | undefined;
  readonly canCreate?: boolean | undefined;
  readonly refreshing: boolean;
  readonly resolvedBottomPadding: number;
  readonly hasActiveFilter?: boolean | undefined;
  readonly onClearFilter?: (() => void) | undefined;
  readonly onOpenCreate: () => void;
  readonly onRefresh: () => void;
  readonly onSelectTask: (taskId: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const fallbackWriteAccess = useMobileWriteAccess({ entityType: "task" });
  const effectiveWriteAccess = writeAccess ?? fallbackWriteAccess;
  const [quickTaskId, setQuickTaskId] = useState<string | null>(null);
  const [quickError, setQuickError] = useState<string | null>(null);
  const quickTask = quickTaskId
    ? (lookups.tasksQuery.tasks.find((task) => task.id === quickTaskId) ?? null)
    : null;
  const canWriteQuickTask = quickTask
    ? effectiveWriteAccess.canWriteInSpace(quickTask.spaceId)
    : false;
  const handleOpenQuickActions = useCallback(
    (task: TaskRecord) => {
      if (!effectiveWriteAccess.canWriteInSpace(task.spaceId)) {
        return;
      }
      setQuickError(null);
      setQuickTaskId(task.id);
    },
    [effectiveWriteAccess],
  );
  const closeQuickSheet = useCallback(() => {
    setQuickError(null);
    setQuickTaskId(null);
  }, []);
  const runQuickAction = useCallback(
    async (action: () => Promise<boolean>): Promise<void> => {
      setQuickError(null);
      try {
        const ok = await action();
        if (ok) {
          setQuickTaskId(null);
        } else {
          setQuickError(t("tasks.detailSaveFailed"));
        }
      } catch {
        setQuickError(t("tasks.detailSaveFailed"));
      }
    },
    [t],
  );
  const renderRow = useCallback(
    ({ item: row }: { readonly item: MobileTaskListRow }) => {
      let task: TaskRecord | null = null;
      if (row.kind === "task") {
        task = row.item;
      }
      const canWriteRow = task ? effectiveWriteAccess.canWriteInSpace(task.spaceId) : false;
      return (
        <TaskListRowItem
          row={row}
          todayIso={lookups.todayIso}
          canWrite={canWriteRow}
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
          onOpenQuickActions={handleOpenQuickActions}
        />
      );
    },
    [actions, effectiveWriteAccess, handleOpenQuickActions, lookups, onSelectTask],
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
    <>
      {!canCreate && lookups.tasksQuery.tasks.length > 0 ? (
        <View
          testID="tasks-readonly-banner"
          style={[styles.readOnlyBanner, { paddingHorizontal: theme.spacing.screenX }]}
        >
          <MobileBadge label={t(MOBILE_NATIVE_I18N_KEYS.common.scopeReadOnlyHint)} size="sm" />
        </View>
      ) : null}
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
        contentContainerStyle={{
          paddingHorizontal: theme.spacing.screenX,
          paddingBottom: resolvedBottomPadding,
        }}
        ListEmptyComponent={
          hasActiveFilter || lookups.tasksQuery.tasks.length > 0 ? (
            <MobileEmptyState
              testID="tasks-filtered-empty"
              title={t("tasks.emptyTitle")}
              icon={<ChecklistMinimalisticIcon size={24} color={theme.colors.mutedForeground} />}
              actionLabel={hasActiveFilter && onClearFilter ? t("mobile.tasks.allProjects") : undefined}
              onAction={hasActiveFilter ? onClearFilter : undefined}
            />
          ) : (
            <View testID="tasks-empty-state" style={styles.emptyWrap}>
              <MobileEmptyState
                compact
                title={t("mobile.library.tasksEmpty")}
                description={
                  canCreate
                    ? t("mobile.tasks.emptyDescription")
                    : t(MOBILE_NATIVE_I18N_KEYS.common.scopeReadOnlyHint)
                }
                icon={
                  <ChecklistMinimalisticIcon size={24} color={theme.colors.mutedForeground} />
                }
              />
              {canCreate ? (
                <MobileButton
                  testID="tasks-empty-create-btn"
                  variant="primary"
                  label={t("mobile.tasks.emptyCreateCta")}
                  onPress={onOpenCreate}
                />
              ) : null}
            </View>
          )
        }
      />
      <MobileTaskQuickSheet
        visible={quickTask !== null && canWriteQuickTask}
        task={quickTask}
        workflowStates={lookups.workflowStates}
        project={quickTask ? resolveTaskProject(quickTask, lookups.projectsById) : null}
        todayIso={lookups.todayIso}
        errorMessage={quickError}
        onClose={closeQuickSheet}
        onToggleDone={(target, done) => {
          void runQuickAction(() => actions.toggleTaskDone(target, done));
        }}
        onChangeStatus={(target, statusId) => {
          void runQuickAction(() => actions.updateTaskStatus(target, statusId));
        }}
        onReschedule={(target, patch) => {
          void runQuickAction(() => actions.rescheduleTask(target, patch));
        }}
        onUpdateDueDate={(target, dueDate) => {
          void runQuickAction(() => actions.updateTaskDueDate(target, dueDate));
        }}
        onOpenDetail={(target) => {
          closeQuickSheet();
          onSelectTask(target.id);
        }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  filterBarWrap: { paddingBottom: 6 },
  readOnlyBanner: { paddingTop: 6, paddingBottom: 2, alignItems: "flex-start" },
  emptyWrap: { alignItems: "center", gap: 6 },
});
