/**
 * Connected native Agenda screen: real `useInkadeCalendarEvents`, the first-class task
 * cache, and the existing `useMobileTaskActions` mutations, wired into the presentational
 * `MobileAgendaSurface`. `apps/mobile/app/tasks.tsx` only owns the List/Agenda switch.
 */
import {
  asTaskId,
  type ProjectId,
  type TaskId,
  type TaskRecord,
  type WorkflowStateId,
  TASK_SCHEDULED_STATES,
} from "@inkade/core";
import {
  useInkadeCalendarEvents,
  useInkadeProjects,
  useInkadeSpaces,
  useInkadeWorkflowStates,
} from "@inkade/client-runtime";
import React, { useCallback, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSerialSheetTransition } from "../../../components/native/index.ts";
import { useMobileWriteAccess } from "../../../lib/useMobileWriteAccess.ts";
import { selectActiveSpaces } from "../../../lib/view-models.ts";
import { useAppStore } from "../../../store/app-store.ts";
import { useMobileTheme } from "../../../theme/ThemeProvider.tsx";
import { TaskCreateSheet } from "../TaskCreateSheet.tsx";
import {
  localIsoDateRangeToUtcBounds,
  resolveDeviceTimeZone,
} from "../task-helpers.ts";
import type { MobileTaskCreateInput } from "../task-quick-syntax.ts";
import { useInfiniteMobileTasks } from "../useInfiniteMobileTasks.ts";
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

export function MobileAgendaView({
  projectId = null,
  activePane = "timeline",
  onRequestTimeline,
  createSheetVisible = false,
  onCloseCreateSheet,
  onOpenTaskDetail,
}: MobileAgendaViewProps): React.ReactElement {
  const { theme } = useMobileTheme();
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const isOnline = useAppStore((s) => s.isOnline);
  const todayIso = useTodayLocalIso();
  const [mode, setMode] = useState<AgendaRangeMode>("day");
  const [focusDate, setFocusDate] = useState<string>(() => todayIso);
  const [createSlot, setCreateSlot] = useState<AgendaCreateSlot | null>(null);
  const nowMinute = useAgendaNowMinute();

  const writeAccess = useMobileWriteAccess({ entityType: "task" });
  const tasksQuery = useInfiniteMobileTasks(
    { includeCompleted: true, ...(projectId ? { projectId } : {}) },
    { enabled: isConnected },
  );
  const unscheduledQuery = useInfiniteMobileTasks(
    {
      scheduledState: TASK_SCHEDULED_STATES.byKey.Unscheduled,
      includeCompleted: false,
      ...(projectId ? { projectId } : {}),
    },
    { enabled: isConnected && activePane === "unscheduled" },
  );
  const spacesQuery = useInkadeSpaces({ enabled: isConnected });
  const projectsQuery = useInkadeProjects({ includeArchived: false }, { enabled: isConnected });
  const workflowQuery = useInkadeWorkflowStates({}, { enabled: isConnected });
  const range = useMemo(() => resolveAgendaDateRange(focusDate, mode), [focusDate, mode]);
  const deviceTimeZone = useMemo(() => resolveDeviceTimeZone(), []);
  const calendarBounds = useMemo(
    () => localIsoDateRangeToUtcBounds(range.startDate, range.endDate),
    [range.endDate, range.startDate],
  );
  // External ICS events only exist server-side (no offline replica), so skip the fetch
  // while offline instead of failing a query that can never be satisfied locally.
  const calendarQuery = useInkadeCalendarEvents(
    {
      start: calendarBounds.start,
      end: calendarBounds.end,
      timezone: deviceTimeZone,
    },
    { enabled: isConnected && isOnline },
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
    () => selectActiveSpaces(spacesQuery.data ?? []),
    [spacesQuery.data],
  );
  const writableSpaces = useMemo(
    () => activeSpaces.filter((space) => writeAccess.canWriteInSpace(space.id)),
    [activeSpaces, writeAccess],
  );
  const projects = useMemo(
    () => (projectsQuery.data ?? []).filter((project) => project.archivedAt === null),
    [projectsQuery.data],
  );
  const writableProjects = useMemo(
    () => projects.filter((project) => writeAccess.canWriteInSpace(project.spaceId)),
    [projects, writeAccess],
  );
  const workflowStates = useMemo(() => workflowQuery.data ?? [], [workflowQuery.data]);
  const canCreate = writableSpaces.length > 0;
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
