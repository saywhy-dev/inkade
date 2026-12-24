import {
  AUDIT_PRINCIPAL_KINDS,
  type AdeThreadBinding,
  type PaginatedTaskListResponse,
  type ProjectId,
  type ProjectRecord,
  type ProjectWithTaskStats,
  type Space,
  type SpaceId,
  type TaskRecord,
  type WorkflowStateId,
  type WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeThreadBindings,
  useInkadeWorkflowStates,
  useInkadeWorkspaceMembers,
} from "@inkade/client-runtime";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { AddIcon } from "@solar-icons/react-native/linear/add";
import { ChecklistMinimalisticIcon } from "@solar-icons/react-native/linear/checklist-minimalistic";
import { FolderIcon } from "@solar-icons/react-native/linear/folder";
import { LegendList } from "@legendapp/list/react-native";
import React, { useCallback, useEffect, useMemo, useState } from "react";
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
import {
  useMobileWorkspaceDataAdapter,
  useWorkspaceAdapterValue,
} from "../../providers/workspace-data-adapter-context.ts";
import { getWorkspaceAdapterEpoch, useIsLocalVaultMode } from "../../shell/local-only-capability-ui.ts";
import { useAppStore } from "../../store/app-store.ts";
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
import { useMobileTaskActions } from "./useMobileTaskActions.ts";
import { useTodayLocalIso } from "./useTodayLocalIso.ts";

const ALL_PROJECTS_KEY = "__all_projects__";
const EMPTY_PROJECTS: readonly ProjectWithTaskStats[] = [];
const EMPTY_SPACES: readonly Space[] = [];
const TASKS_PAGE_SIZE = 200;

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
  readonly isQueryEnabled?: boolean | undefined;
  readonly isOnline: boolean;
  readonly spaceId: SpaceId | null;
  readonly workspaceId: ReturnType<typeof useAppStore.getState>["activeWorkspaceId"];
  readonly selectedProjectId: ProjectId | null;
}) {
  const {
    isConnected,
    isQueryEnabled = isConnected,
    isOnline,
    spaceId,
    workspaceId,
    selectedProjectId,
  } = params;
  const queryClient = useQueryClient();
  const adapter = useMobileWorkspaceDataAdapter();
  const isLocalVaultMode = useIsLocalVaultMode();
  const principalKind = useAppStore((s) =>
    s.connection.status === "connected" ? s.connection.whoami.principalKind : null,
  );
  const remoteCollabEnabled = !isLocalVaultMode && isConnected;
  const adapterEpoch = getWorkspaceAdapterEpoch(adapter);
  const tasksQueryKey = useMemo(
    () =>
      [
        "workspace-adapter-tasks-list",
        adapter ? adapter.mode : "none",
        adapterEpoch,
        spaceId ? spaceId : "all",
        selectedProjectId ? selectedProjectId : "all",
      ] as const,
    [adapter, adapterEpoch, selectedProjectId, spaceId],
  );
  const tasksEnabled = isQueryEnabled && adapter !== null;
  const rawTasksQuery = useInfiniteQuery<PaginatedTaskListResponse, Error>({
    queryKey: tasksQueryKey,
    enabled: tasksEnabled,
    initialPageParam: null as string | null,
    staleTime: 0,
    gcTime: 0,
    queryFn: ({ pageParam }) => {
      if (!adapter) {
        return Promise.resolve({ tasks: [], total: 0, hasMore: false, nextCursor: null });
      }
      const cursor = typeof pageParam === "string" && pageParam.length > 0 ? pageParam : undefined;
      return adapter.tasks.listPage({
        includeCompleted: true,
        ...(spaceId ? { spaceId } : {}),
        ...(selectedProjectId ? { projectId: selectedProjectId } : {}),
        limit: TASKS_PAGE_SIZE,
        ...(cursor ? { cursor } : {}),
      });
    },
    getNextPageParam: (lastPage) =>
      lastPage.hasMore && lastPage.nextCursor ? lastPage.nextCursor : undefined,
  });
  useEffect(() => {
    if (!tasksEnabled || !adapter) return;
    return adapter.subscribe(() => {
      void queryClient.invalidateQueries({ queryKey: tasksQueryKey });
    });
  }, [adapter, queryClient, tasksEnabled, tasksQueryKey]);

  const effectiveTasks = useMemo(() => {
    const out: TaskRecord[] = [];
    for (const page of rawTasksQuery.data?.pages ?? []) out.push(...page.tasks);
    return out;
  }, [rawTasksQuery.data]);
  const lastTasksPage = rawTasksQuery.data?.pages[rawTasksQuery.data.pages.length - 1];
  const tasksQuery = useMemo(
    () => ({
      tasks: effectiveTasks,
      total: lastTasksPage?.total ?? effectiveTasks.length,
      isPending: rawTasksQuery.isPending,
      isError: rawTasksQuery.isError,
      hasNextPage: rawTasksQuery.hasNextPage,
      isFetchingNextPage: rawTasksQuery.isFetchingNextPage,
      fetchNextPage: rawTasksQuery.fetchNextPage,
      refetch: rawTasksQuery.refetch,
    }),
    [effectiveTasks, lastTasksPage?.total, rawTasksQuery],
  );

  const workflowQuery = useInkadeWorkflowStates({}, { enabled: remoteCollabEnabled });
  const projectsQuery = useWorkspaceAdapterValue(
    adapter,
    isQueryEnabled,
    (activeAdapter) =>
      activeAdapter.projects.list({ ...(spaceId ? { spaceId } : {}), includeArchived: false }),
    EMPTY_PROJECTS,
    `tasks-projects:${spaceId ? spaceId : "all"}`,
  );
  const spacesQuery = useWorkspaceAdapterValue(
    adapter,
    isQueryEnabled,
    (activeAdapter) => activeAdapter.spaces.list({ includeArchived: false }),
    EMPTY_SPACES,
    "task-spaces",
  );
  const bindingsQuery = useInkadeThreadBindings({}, { enabled: remoteCollabEnabled });
  const membersQuery = useInkadeWorkspaceMembers(workspaceId ?? undefined, {
    enabled:
      remoteCollabEnabled &&
      isOnline &&
      principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User,
  });

  const todayIso = useTodayLocalIso();
  const activeSpaces = useMemo(() => selectActiveSpaces(spacesQuery.data), [spacesQuery.data]);
  const workflowStates = useMemo(
    () => (isLocalVaultMode ? [] : (workflowQuery.data ?? [])),
    [isLocalVaultMode, workflowQuery.data],
  );
  const activeProjects = useMemo(
    () => projectsQuery.data.filter((p) => p.archivedAt === null),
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
      Promise.all([
        rawTasksQuery.refetch(),
        projectsQuery.refetch(),
        spacesQuery.refetch(),
        ...(remoteCollabEnabled ? [workflowQuery.refetch()] : []),
      ]),
    [projectsQuery, rawTasksQuery, remoteCollabEnabled, spacesQuery, workflowQuery],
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
