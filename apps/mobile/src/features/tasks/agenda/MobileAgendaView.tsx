/**
 * Connected native Agenda screen: real `useInkadeCalendarEvents`, the first-class task
 * cache, and the existing `useMobileTaskActions` mutations, wired into the presentational
 * `MobileAgendaSurface`. `apps/mobile/app/tasks.tsx` only owns the List/Agenda switch.
 */
import {
  asTaskId,
  todayLocalDateString,
  type ProjectId,
  type TaskId,
  type TaskRecord,
  type WorkflowStateId,
} from "@inkade/core";
import {
  useInkadeCalendarEvents,
  useInkadeProjects,
  useInkadeSpaces,
  useInkadeWorkflowStates,
} from "@inkade/sdk/react";
import React, { useCallback, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { selectActiveSpaces } from "../../../lib/view-models.ts";
import { useAppStore } from "../../../store/app-store.ts";
import { useMobileTheme } from "../../../theme/ThemeProvider.tsx";
import { TaskCreateSheet } from "../TaskCreateSheet.tsx";
import type { MobileTaskCreateInput } from "../task-quick-syntax.ts";
import { useInfiniteMobileTasks } from "../useInfiniteMobileTasks.ts";
import { useMobileTaskActions } from "../useMobileTaskActions.ts";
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
  const [mode, setMode] = useState<AgendaRangeMode>("day");
  const [focusDate, setFocusDate] = useState<string>(() => todayLocalDateString());
  const [createSlot, setCreateSlot] = useState<AgendaCreateSlot | null>(null);
  const nowMinute = useAgendaNowMinute();

  const tasksQuery = useInfiniteMobileTasks(
    { includeCompleted: true, ...(projectId ? { projectId } : {}) },
    { enabled: isConnected },
  );
  const spacesQuery = useInkadeSpaces({ enabled: isConnected });
  const projectsQuery = useInkadeProjects({ includeArchived: false }, { enabled: isConnected });
  const workflowQuery = useInkadeWorkflowStates({}, { enabled: isConnected });
  const range = useMemo(() => resolveAgendaDateRange(focusDate, mode), [focusDate, mode]);
  // External ICS events only exist server-side (no offline replica), so skip the fetch
  // while offline instead of failing a query that can never be satisfied locally.
  const calendarQuery = useInkadeCalendarEvents(
    { start: range.startDate, end: range.endDate },
    { enabled: isConnected && isOnline },
  );
  const actions = useMobileTaskActions();

  const tasks = useMemo(() => tasksQuery.tasks.map(toAgendaTaskInput), [tasksQuery.tasks]);
  const events = useMemo(
    () => (calendarQuery.data ?? []).map(toAgendaExternalEventInput),
    [calendarQuery.data],
  );
  const taskById = useMemo(
    () =>
      new Map<string, TaskRecord>(
        tasksQuery.tasks.map((task): [string, TaskRecord] => [task.id, task]),
      ),
    [tasksQuery.tasks],
  );
  const activeSpaces = useMemo(
    () => selectActiveSpaces(spacesQuery.data ?? []),
    [spacesQuery.data],
  );
  const projects = useMemo(
    () => (projectsQuery.data ?? []).filter((project) => project.archivedAt === null),
    [projectsQuery.data],
  );
  const workflowStates = useMemo(() => workflowQuery.data ?? [], [workflowQuery.data]);

  const handleToggleDone = useCallback(
    (taskId: string, completed: boolean): void => {
      const task = taskById.get(taskId);
      if (!task) return;
      void actions.toggleTaskDone(task, completed);
    },
    [actions, taskById],
  );

  const handleReschedule = useCallback(
    (taskId: string, patch: AgendaSchedulePatch): void => {
      const task = taskById.get(taskId);
      if (!task) return;
      void actions.rescheduleTask(task, patch);
    },
    [actions, taskById],
  );

  const handleChangeStatus = useCallback(
    (taskId: string, statusId: WorkflowStateId): void => {
      const task = taskById.get(taskId);
      if (!task) return;
      void actions.updateTaskStatus(task, statusId);
    },
    [actions, taskById],
  );

  const handleOpenDetail = useCallback(
    (taskId: string): void => {
      onOpenTaskDetail(asTaskId(taskId));
    },
    [onOpenTaskDetail],
  );

  const handleCreateAt = useCallback((date: string, startMin: number): void => {
    setCreateSlot({ date, startMin });
  }, []);

  const handleCreateTask = useCallback(
    (input: MobileTaskCreateInput): Promise<boolean> => actions.createFirstClassTask(input),
    [actions],
  );

  const handleCloseCreateSheet = useCallback((): void => {
    setCreateSlot(null);
    onCloseCreateSheet?.();
  }, [onCloseCreateSheet]);

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.canvas }]}>
      <MobileAgendaSurface
        tasks={tasks}
        events={events}
        todayIso={todayLocalDateString()}
        nowMinute={nowMinute}
        mode={mode}
        activePane={activePane}
        focusDate={focusDate}
        workflowStates={workflowStates}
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
        visible={createSlot !== null || createSheetVisible}
        spaces={activeSpaces}
        projects={projects}
        defaultSpaceId={activeSpaces[0]?.id ?? null}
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
