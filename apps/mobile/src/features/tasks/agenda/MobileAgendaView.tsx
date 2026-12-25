/**
 * Connected native Agenda screen: real `useInkadeCalendarEvents`, the first-class task
 * cache, and the existing `useMobileTaskActions` mutations, wired into the presentational
 * `MobileAgendaSurface`. `apps/mobile/app/tasks.tsx` only owns the List/Agenda switch.
 */
import {
  asTaskId,
  type PaginatedTaskListResponse,
  type ProjectId,
  type ProjectWithTaskStats,
  type Space,
  type TaskId,
  type TaskRecord,
  type WorkflowStateId,
  TASK_SCHEDULED_STATES,
} from "@inkade/core";
import { dedupeTaskInstances } from "@inkade/core/pure";
import {
  useInkadeCalendarEvents,
  useInkadeWorkflowStates,
  type WorkspaceDataAdapter,
} from "@inkade/client-runtime";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSerialSheetTransition } from "../../../components/native/index.ts";
import { useMobileWriteAccess } from "../../../lib/useMobileWriteAccess.ts";
import { selectActiveSpaces } from "../../../lib/view-models.ts";
import {
  useMobileWorkspaceDataAdapter,
  useWorkspaceAdapterValue,
} from "../../../providers/workspace-data-adapter-context.ts";
import {
  getWorkspaceAdapterEpoch,
  useIsLocalVaultMode,
} from "../../../shell/local-only-capability-ui.ts";
import { isMobileWorkspaceQueryEnabled } from "../../../shell/mobile-session-mode.ts";
import { useAppStore } from "../../../store/app-store.ts";
import { useMobileTheme } from "../../../theme/ThemeProvider.tsx";
import { TaskCreateSheet } from "../TaskCreateSheet.tsx";
import {
  localIsoDateRangeToUtcBounds,
  resolveDeviceTimeZone,
} from "../task-helpers.ts";
import type { MobileTaskCreateInput } from "../task-quick-syntax.ts";
import { useMobileTaskActions } from "../useMobileTaskActions.ts";
import { useTodayLocalIso } from "../useTodayLocalIso.ts";
import {
  AGENDA_DEFAULT_DURATION_MIN,
  type AgendaRangeMode,
  type AgendaSchedulePatch,
} from "./agenda-geometry.ts";
import { toAgendaExternalEventInput, toAgendaTaskInput } from "./agenda-inputs.ts";
import { resolveAgendaDateRange } from "./agenda-layout.ts";
import { MobileAgendaSurface } from "./MobileAgendaSurface.tsx";
import { useAgendaNowMinute } from "./useAgendaClock.ts";

export interface MobileAgendaViewProps {
  readonly projectId?: ProjectId | null | undefined;
  readonly activePane?: "timeline" | "unscheduled" | undefined;
  readonly onRequestTimeline?: (() => void) | undefined;
  readonly createSheetVisible?: boolean | undefined;
  readonly onCloseCreateSheet?: (() => void) | undefined;
  readonly onOpenTaskDetail: (taskId: TaskId) => void;
}

interface AgendaCreateSlot {
  readonly date: string;
  readonly startMin: number;
}

const AGENDA_TASKS_PAGE_SIZE = 200;
const EMPTY_SPACES: readonly Space[] = [];
const EMPTY_PROJECTS: readonly ProjectWithTaskStats[] = [];

function useAgendaAdapterTasks(params: {
  readonly adapter: WorkspaceDataAdapter | null;
  readonly enabled: boolean;
  readonly scopeKey: string;
  readonly projectId: ProjectId | null;
  readonly includeCompleted: boolean;
  readonly scheduledState?: (typeof TASK_SCHEDULED_STATES.values)[number] | undefined;
}) {
  const { adapter, enabled, scopeKey, projectId, includeCompleted, scheduledState } = params;
  const queryClient = useQueryClient();
  const adapterEpoch = getWorkspaceAdapterEpoch(adapter);
  const queryKey = useMemo(
    () =>
      [
        "workspace-adapter-tasks-list",
        "agenda",
        scopeKey,
        adapter ? adapter.mode : "none",
        adapterEpoch,
        projectId ? projectId : "all",
        includeCompleted ? "all" : "open",
        scheduledState ?? "any",
      ] as const,
    [adapter, adapterEpoch, includeCompleted, projectId, scheduledState, scopeKey],
  );
  const queryEnabled = enabled && adapter !== null;
  const query = useInfiniteQuery<PaginatedTaskListResponse, Error>({
    queryKey,
    enabled: queryEnabled,
    initialPageParam: null as string | null,
    staleTime: 0,
    gcTime: 0,
    queryFn: ({ pageParam }) => {
      if (!adapter) {
        return Promise.resolve({ tasks: [], total: 0, hasMore: false, nextCursor: null });
      }
      const cursor = typeof pageParam === "string" && pageParam.length > 0 ? pageParam : undefined;
      return adapter.tasks.listPage({
        includeCompleted,
        ...(scheduledState ? { scheduledState } : {}),
        ...(projectId ? { projectId } : {}),
        limit: AGENDA_TASKS_PAGE_SIZE,
        ...(cursor ? { cursor } : {}),
      });
    },
    getNextPageParam: (lastPage) =>
      lastPage.hasMore && lastPage.nextCursor ? lastPage.nextCursor : undefined,
  });
  useEffect(() => {
    if (!queryEnabled || !adapter) return;
    return adapter.subscribe(() => {
      void queryClient.invalidateQueries({ queryKey });
    });
  }, [adapter, queryClient, queryEnabled, queryKey]);

  const tasks = useMemo<readonly TaskRecord[]>(() => {
    const raw: TaskRecord[] = [];
    for (const page of query.data?.pages ?? []) {
      raw.push(...page.tasks);
    }
    return dedupeTaskInstances(raw, (item) => ({
      taskId: item.id,
      instanceDate: item.scheduledDate,
    }));
  }, [query.data]);
  const pages = query.data?.pages;
  const lastPage = pages && pages.length > 0 ? pages[pages.length - 1] : undefined;
  return {
    tasks,
    total: lastPage?.total ?? tasks.length,
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    fetchNextPage: query.fetchNextPage,
  };
}

export function MobileAgendaView({
  projectId = null,
  activePane = "timeline",
  onRequestTimeline,
  createSheetVisible = false,
  onCloseCreateSheet,
  onOpenTaskDetail,
}: MobileAgendaViewProps): React.ReactElement {
  const { theme } = useMobileTheme();
  const adapter = useMobileWorkspaceDataAdapter();
  const isLocalVaultMode = useIsLocalVaultMode();
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const isQueryEnabled = useAppStore(isMobileWorkspaceQueryEnabled);
  const isOnline = useAppStore((s) => s.isOnline);
  const remoteCollabEnabled = !isLocalVaultMode && isConnected;
  const todayIso = useTodayLocalIso();
  const [mode, setMode] = useState<AgendaRangeMode>("day");
  const [focusDate, setFocusDate] = useState<string>(() => todayIso);
  const [createSlot, setCreateSlot] = useState<AgendaCreateSlot | null>(null);
  const nowMinute = useAgendaNowMinute();

  const writeAccess = useMobileWriteAccess({ entityType: "task" });
  const tasksQuery = useAgendaAdapterTasks({
    adapter,
    enabled: isQueryEnabled,
    scopeKey: "timeline",
    projectId,
    includeCompleted: true,
  });
  const unscheduledQuery = useAgendaAdapterTasks({
    adapter,
    enabled: isQueryEnabled && activePane === "unscheduled",
    scopeKey: "unscheduled",
    projectId,
    includeCompleted: false,
    scheduledState: TASK_SCHEDULED_STATES.byKey.Unscheduled,
  });
  const spacesQuery = useWorkspaceAdapterValue(
    adapter,
    isQueryEnabled,
    (activeAdapter) => activeAdapter.spaces.list({ includeArchived: false }),
    EMPTY_SPACES,
    "agenda-spaces",
  );
  const projectsQuery = useWorkspaceAdapterValue(
    adapter,
    isQueryEnabled,
    (activeAdapter) => activeAdapter.projects.list({ includeArchived: false }),
    EMPTY_PROJECTS,
    "agenda-projects",
  );
  const workflowQuery = useInkadeWorkflowStates({}, { enabled: remoteCollabEnabled });
  const range = useMemo(() => resolveAgendaDateRange(focusDate, mode), [focusDate, mode]);
  const deviceTimeZone = useMemo(() => resolveDeviceTimeZone(), []);
  const calendarBounds = useMemo(
    () => localIsoDateRangeToUtcBounds(range.startDate, range.endDate),
    [range.endDate, range.startDate],
  );
  // External ICS events only exist server-side (no offline replica), so skip the fetch
  // while offline or in local_only mode instead of failing a query that can never be satisfied locally.
  const calendarQuery = useInkadeCalendarEvents(
    {
      start: calendarBounds.start,
      end: calendarBounds.end,
      timezone: deviceTimeZone,
    },
    { enabled: remoteCollabEnabled && isOnline },
  );
  const actions = useMobileTaskActions();

  const tasks = useMemo(() => tasksQuery.tasks.map(toAgendaTaskInput), [tasksQuery.tasks]);
  const unscheduledTasks = useMemo(
    () => unscheduledQuery.tasks.map(toAgendaTaskInput),
    [unscheduledQuery.tasks],
  );
  const events = useMemo(
    () => (calendarQuery.data ?? []).map(toAgendaExternalEventInput),
    [calendarQuery.data],
  );
  const taskById = useMemo(() => {
    const map = new Map<string, TaskRecord>(
      tasksQuery.tasks.map((task): [string, TaskRecord] => [task.id, task]),
    );
    for (const task of unscheduledQuery.tasks) {
      map.set(task.id, task);
    }
    return map;
  }, [tasksQuery.tasks, unscheduledQuery.tasks]);
  const activeSpaces = useMemo(
    () => selectActiveSpaces(spacesQuery.data),
    [spacesQuery.data],
  );
  const writableSpaces = useMemo(
    () => activeSpaces.filter((space) => writeAccess.canWriteInSpace(space.id)),
    [activeSpaces, writeAccess],
  );
  const projects = useMemo(
    () => projectsQuery.data.filter((project) => project.archivedAt === null),
    [projectsQuery.data],
  );
  const writableProjects = useMemo(
    () => projects.filter((project) => writeAccess.canWriteInSpace(project.spaceId)),
    [projects, writeAccess],
  );
  const workflowStates = useMemo(
    () => (isLocalVaultMode ? [] : (workflowQuery.data ?? [])),
    [isLocalVaultMode, workflowQuery.data],
  );
  const canCreate = isLocalVaultMode ? writeAccess.canWrite : writableSpaces.length > 0;
  const canWriteTask = useCallback(
    (taskId: string): boolean => {
      const task = taskById.get(taskId);
      return Boolean(task && writeAccess.canWriteInSpace(task.spaceId));
    },
    [taskById, writeAccess],
  );

  const handleToggleDone = useCallback(
    (taskId: string, completed: boolean): void => {
      const task = taskById.get(taskId);
      if (!task || !canWriteTask(taskId)) return;
      void actions.toggleTaskDone(task, completed);
    },
    [actions, canWriteTask, taskById],
  );

  const handleReschedule = useCallback(
    (taskId: string, patch: AgendaSchedulePatch): void => {
      const task = taskById.get(taskId);
      if (!task || !canWriteTask(taskId)) return;
      void actions.rescheduleTask(task, patch);
    },
    [actions, canWriteTask, taskById],
  );

  const handleChangeStatus = useCallback(
    (taskId: string, statusId: WorkflowStateId): void => {
      const task = taskById.get(taskId);
      if (!task || !canWriteTask(taskId)) return;
      void actions.updateTaskStatus(task, statusId);
    },
    [actions, canWriteTask, taskById],
  );

  const handleOpenDetail = useCallback(
    (taskId: string): void => {
      onOpenTaskDetail(asTaskId(taskId));
    },
    [onOpenTaskDetail],
  );

  const handleCreateAt = useCallback(
    (date: string, startMin: number): void => {
      if (!canCreate) return;
      setCreateSlot({ date, startMin });
    },
    [canCreate],
  );

  const handleCreateTask = useCallback(
    (input: MobileTaskCreateInput): Promise<boolean> => actions.createFirstClassTask(input),
    [actions],
  );

  const handleCloseCreateSheet = useCallback((): void => {
    setCreateSlot(null);
    onCloseCreateSheet?.();
  }, [onCloseCreateSheet]);

  const activeCreateSheet = useSerialSheetTransition(
    canCreate && (createSlot !== null || createSheetVisible) ? "create" : null,
  );

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.canvas }]}>
      <MobileAgendaSurface
        tasks={tasks}
        unscheduledTasks={unscheduledTasks}
        unscheduledTotal={unscheduledQuery.total}
        unscheduledHasMore={unscheduledQuery.hasNextPage}
        unscheduledLoadingMore={unscheduledQuery.isFetchingNextPage}
        onLoadMoreUnscheduled={() => {
          void unscheduledQuery.fetchNextPage();
        }}
        events={events}
        todayIso={todayIso}
        nowMinute={nowMinute}
        mode={mode}
        activePane={activePane}
        focusDate={focusDate}
        workflowStates={workflowStates}
        canCreate={canCreate}
        canWriteTask={canWriteTask}
        onChangeMode={setMode}
        onChangeFocusDate={setFocusDate}
        onRequestTimeline={onRequestTimeline}
        onToggleDone={handleToggleDone}
        onChangeStatus={handleChangeStatus}
        onReschedule={handleReschedule}
        onCreateAt={handleCreateAt}
        onOpenTaskDetail={handleOpenDetail}
      />
      <TaskCreateSheet
        visible={activeCreateSheet === "create"}
        spaces={writableSpaces}
        projects={writableProjects}
        defaultSpaceId={writableSpaces[0]?.id ?? null}
        defaultProjectId={projectId}
        defaultScheduledDate={createSlot?.date ?? focusDate}
        defaultScheduledStartMin={createSlot?.startMin ?? null}
        defaultDurationMin={AGENDA_DEFAULT_DURATION_MIN}
        isSubmitting={actions.isMutating}
        onClose={handleCloseCreateSheet}
        onCreate={handleCreateTask}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
});
