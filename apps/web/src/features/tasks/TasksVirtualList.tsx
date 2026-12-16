import {
  asProjectId,
  asSpaceId,
  type ProjectId,
  type SpaceId,
  type TaskBucket,
  type TaskId,
  type TaskRecord,
} from "@inkade/core";
import { Card, Checkbox, cn, OptionalSelect, Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "@inkade/ui";
import {
  AlertTriangleIcon,
  CalendarIcon,
  CalendarMarkIcon,
  ChevronDownIcon,
  CircleDashedIcon,
  MoonIcon,
  PlusIcon,
  SunIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { shiftDailyDate } from "../shell/dates.ts";
import { openBindingInHostOrTab } from "../shell/embed-host-bridge.ts";
import { useAncestorScrollMetrics, useListVirtualizer } from "../shell/use-list-virtualizer.ts";
import { TASK_COMPOSER_SELECT_SIZE } from "./composer/useTaskComposerState.ts";
import { TaskComposer } from "./composer/TaskComposer.tsx";
import { TaskItemCard } from "./TaskItemCard.tsx";
import { filterProjectsForSpace, resolveProjectSelectionAfterSpaceChange, resolveSpaceAfterProjectSelection } from "./tasks-quick-add-scope.ts";
import { buildTasksVirtualRows } from "./tasks-list-rows.ts";
import type { TaskSectionIconKey, TasksFlatVirtualRow } from "./types.ts";
import type { TasksWorkspaceState } from "./useTasksWorkspace.ts";

const SECTION_ICONS: Readonly<Record<TaskSectionIconKey, React.ReactElement>> = {
  alert: <AlertTriangleIcon className="size-3.5 text-warning-text" />,
  sun: <SunIcon className="size-3.5 text-amber-500" />,
  moon: <MoonIcon className="size-3.5 text-indigo-500" />,
  clock: <CalendarMarkIcon className="size-3.5 text-indigo-500" />,
  calendar: <CalendarIcon className="size-3.5 text-sky-500" />,
  inbox: <CircleDashedIcon className="size-3.5 text-muted-foreground" />,
};

export interface TasksVirtualListProps {
  readonly state: TasksWorkspaceState;
  readonly scrollToTaskIdRef: React.MutableRefObject<((taskId: TaskId) => void) | null>;
}

function resolveGroupDefaultScheduleDate(
  bucket: TaskBucket,
  todayStr: string,
  tomorrowStr: string,
): string | null {
  if (bucket === "tomorrow") return tomorrowStr;
  if (bucket === "week") return shiftDailyDate(todayStr, 2);
  if (bucket === "upcoming") return shiftDailyDate(todayStr, 8);
  if (bucket === "anytime") return null;
  return todayStr;
}

function GroupQuickAddRow({
  row,
  isOpen,
  state,
  onOpen,
  onClose,
}: {
  readonly row: Extract<TasksFlatVirtualRow, { readonly kind: "group-add" }>;
  readonly isOpen: boolean;
  readonly state: TasksWorkspaceState;
  readonly onOpen: (key: string) => void;
  readonly onClose: () => void;
}): React.ReactElement | null {
  const [spaceId, setSpaceId] = useState<SpaceId | null>(state.spaceFilter);
  const [projectId, setProjectId] = useState<ProjectId | null>(state.projectFilter);

  if (state.isReadOnly) return null;

  if (!isOpen) {
    return (
      <button
        className="inline-flex w-fit cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        data-testid={`tasks-group-add-${row.bucket}`}
        onClick={() => onOpen(row.key)}
        type="button"
      >
        <PlusIcon className="size-3.5" />
        <span>{state.t("tasks.groupAddTask")}</span>
      </button>
    );
  }

  const activeSpaces = state.spaces.filter((space) => space.archivedAt === null);
  const activeProjects = state.projects.filter((project) => project.archivedAt === null);
  const resolvedSpaceId = spaceId ?? state.spaceFilter ?? activeSpaces[0]?.id ?? null;
  const spaceProjects = filterProjectsForSpace(activeProjects, resolvedSpaceId ?? "");
  const defaultScheduledDate = resolveGroupDefaultScheduleDate(
    row.bucket,
    state.todayStr,
    state.tomorrowStr,
  );
  const contextDefaults = {
    scheduledDate: defaultScheduledDate,
    scheduledSlot: row.scheduledSlot ?? null,
  };

  const handleSpaceChange = (nextSpaceId: SpaceId): void => {
    const nextProjectId = resolveProjectSelectionAfterSpaceChange(
      activeProjects,
      projectId,
      nextSpaceId,
    );
    if (nextProjectId !== projectId) setProjectId(nextProjectId);
    setSpaceId(nextSpaceId);
  };

  const handleProjectChange = (nextProjectId: ProjectId | null): void => {
    setProjectId(nextProjectId);
    const nextSpaceId = resolveSpaceAfterProjectSelection(activeProjects, nextProjectId);
    if (nextSpaceId) setSpaceId(nextSpaceId);
  };

  const scopeChips = (
    <div className="contents" data-testid="tasks-group-add-scope">
      {resolvedSpaceId ? (
        <Select onValueChange={(value) => value && handleSpaceChange(asSpaceId(value))} value={resolvedSpaceId}>
          <SelectTrigger
            aria-label={state.t("projects.spaceLabel")}
            className="w-28 text-xs"
            size={TASK_COMPOSER_SELECT_SIZE}
          >
            <SelectValue>{activeSpaces.find((space) => space.id === resolvedSpaceId)?.name ?? ""}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {activeSpaces.map((space) => (
              <SelectItem key={space.id} value={space.id}>{space.name}</SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}
      {activeProjects.length > 0 ? (
        <OptionalSelect
          ariaLabel={state.t("tasks.projectLabel")}
          className="w-28 text-xs"
          emptyLabel={state.t("tasks.noProjectOption")}
          onValueChange={(next) => handleProjectChange(next ? asProjectId(next) : null)}
          options={spaceProjects.map((project) => ({ value: project.id, label: `${project.keyPrefix} · ${project.name}` }))}
          placeholder={state.t("tasks.projectLabel")}
          size={TASK_COMPOSER_SELECT_SIZE}
          value={projectId}
        />
      ) : null}
    </div>
  );

  return (
    <Card className="gap-0 px-3 py-2">
      <TaskComposer
        autoFocus
        contextChips={scopeChips}
        contextDefaults={contextDefaults}
        formTestId={`tasks-group-add-form-${row.bucket}`}
        isPending={state.quickAddMutation.isPending}
        onCancel={onClose}
        onEmptyOutsideBlur={onClose}
        onSubmit={(payload) =>
          state.quickAddMutation
            .mutateAsync({
              rawText: payload.rawText,
              dismissedTokenIds: payload.dismissedTokenIds,
              descriptionMarkdown: payload.descriptionMarkdown,
              contextDefaults,
              spaceId: resolvedSpaceId ?? undefined,
              projectId: projectId ?? null,
            })
            .then(() => undefined)
        }
        placeholder={state.t("tasks.boardQuickAddPlaceholder")}
        referenceDate={state.todayStr}
        variant="inline"
      />
    </Card>
  );
}

function TasksVirtualTaskCard({
  task,
  state,
  hideRepeatedDate,
  hideRepeatedStatus,
}: {
  readonly task: TaskRecord;
  readonly state: TasksWorkspaceState;
  readonly hideRepeatedDate?: boolean | undefined;
  readonly hideRepeatedStatus?: boolean | undefined;
}): React.ReactElement {
  return (
    <TaskItemCard
      activeTagFilter={state.tagFilter || undefined}
      hideRepeatedDate={hideRepeatedDate}
      hideRepeatedStatus={hideRepeatedStatus}
      assignee={task.assigneeId ? state.memberById.get(task.assigneeId) : undefined}
      bindings={state.bindingsByTaskId.get(task.id)}
      cardRef={(el) => {
        if (el) state.rowRefs.current.set(task.id, el);
        else state.rowRefs.current.delete(task.id);
      }}
      checkedForBatch={state.selectedBatchIds.has(task.id)}
      onClickTag={(tag) => state.setTagFilter((prev) => (prev === tag ? "" : tag))}
      onConvertToDoc={(targetTask) => state.handleConvertTaskToDoc(targetTask)}
      onDeleteTask={(targetTask) => state.handleDeleteTask(targetTask)}
      onDispatchAde={(targetTask) =>
        state.setDispatchTarget({
          target: { entityType: "task", entityId: targetTask.id },
          spaceId: targetTask.spaceId,
          title: targetTask.title,
          excerpt: targetTask.descriptionText || targetTask.descriptionMarkdown || targetTask.title,
        })
      }
      onJumpToContext={state.handleJumpToContext}
      onMarkBindingRead={(b) => state.markBindingReadMutation.mutate(b.id)}
      onOpenBinding={(b) => openBindingInHostOrTab(b)}
      onOpenDetail={(targetTask) => state.setDetailTaskId(targetTask.id)}
      onPriorityPickerOpenChange={(open) => {
        if (open) {
          state.setSelectedTaskId(task.id);
          state.setPriorityPickerTaskId(task.id);
        } else if (state.priorityPickerTaskId === task.id) {
          state.setPriorityPickerTaskId(null);
        }
      }}
      onRestoreCardFocus={() => state.rowRefs.current.get(task.id)?.focus({ preventScroll: true })}
      onSchedulePopoverOpenChange={(open) => {
        if (open) {
          state.setSelectedTaskId(task.id);
          state.setWhenOpenTaskId(task.id);
        } else if (state.whenOpenTaskId === task.id) {
          state.setWhenOpenTaskId(null);
        }
      }}
      onSelectCard={(e) => {
        e.currentTarget.focus({ preventScroll: true });
        state.setSelectedTaskId(task.id);
        if (
          !e.defaultPrevented &&
          !(
            e.target instanceof Element &&
            e.target.closest("button, a, input, [role='checkbox'], [role='button'], [aria-haspopup]")
          )
        ) {
          state.setDetailTaskId(task.id);
        }
      }}
      onToggleBatchSelect={state.handleToggleBatchSelect}
      onToggleComplete={(targetTask, nextCompleted) =>
        state.toggleTodoMutation.mutate({ task: targetTask, nextCompleted })
      }
      onToggleSubtask={(subtaskId, nextCompleted) => {
        const sub = state.allTasks.find((t) => t.id === subtaskId);
        if (sub) state.toggleTodoMutation.mutate({ task: sub, nextCompleted });
      }}
      onUpdateSchedule={(targetTask, patch) =>
        state.updateScheduleMutation.mutate({ task: targetTask, patch })
      }
      priorityPickerOpen={state.priorityPickerTaskId === task.id}
      project={task.projectId ? state.projectById.get(task.projectId) : undefined}
      readonly={state.isReadOnly}
      recentlyCompleted={state.recentlyCompletedIds.has(task.id)}
      schedulePending={
        state.updateScheduleMutation.isPending &&
        state.updateScheduleMutation.variables?.taskId === task.id
      }
      schedulePopoverOpen={state.whenOpenTaskId === task.id}
      selected={state.selectedTaskId === task.id}
      selectionActive={state.selectedBatchIds.size > 0}
      showDetails={state.showCardDetails}
      space={state.spaceById.get(task.spaceId)}
      subtasks={state.subtasksByTaskId.get(task.id)}
      task={task}
      todayDate={state.todayStr}
      workflowState={state.workflowStateById.get(task.statusId)}
    />
  );
}

function TasksVirtualRowContent({
  row,
  index,
  state,
  activeGroupAddKey,
  onOpenGroupAdd,
  onCloseGroupAdd,
}: {
  readonly row: TasksFlatVirtualRow;
  readonly index: number;
  readonly state: TasksWorkspaceState;
  readonly activeGroupAddKey: string | null;
  readonly onOpenGroupAdd: (key: string) => void;
  readonly onCloseGroupAdd: () => void;
}): React.ReactElement | null {
  if (row.kind === "header") {
    return (
      <div className={cn(index > 0 && "pt-2")} data-task-bucket={row.bucket}>
        <h2
          className={cn("inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring", row.toneClass)}
          data-task-group-header={row.bucket}
          tabIndex={-1}
        >
          {SECTION_ICONS[row.icon]}
          <span>{row.heading}</span>
          <span className="font-mono font-normal tabular-nums">{row.count}</span>
        </h2>
      </div>
    );
  }
  if (row.kind === "group-add") {
    return (
      <GroupQuickAddRow
        isOpen={activeGroupAddKey === row.key}
        onClose={onCloseGroupAdd}
        onOpen={onOpenGroupAdd}
        row={row}
        state={state}
      />
    );
  }
  if (row.kind === "completed-toggle") {
    return (
      <div className="border-t border-border/60 pt-3">
        <button
          aria-expanded={row.expanded}
          className="inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          onClick={() => state.setShowCompletedInAll((prev) => !prev)}
          type="button"
        >
          <ChevronDownIcon className={cn("size-3.5 transition-transform duration-[var(--duration-micro)]", row.expanded && "rotate-180")} />
          <span>{row.expanded ? state.t("tasks.hideCompleted", { count: row.count }) : state.t("tasks.showCompletedCount", { count: row.count })}</span>
        </button>
      </div>
    );
  }
  return (
    <TasksVirtualTaskCard
      hideRepeatedDate={row.hideRepeatedDate}
      hideRepeatedStatus={row.hideRepeatedStatus}
      state={state}
      task={row.task}
    />
  );
}

export function TasksVirtualList({
  state,
  scrollToTaskIdRef,
}: TasksVirtualListProps): React.ReactElement {
  const { t, groupFilter, statusFilter, showCompletedInAll, filteredTasks, bucketedGroups, rowRefs } = state;
  const [activeGroupAddKey, setActiveGroupAddKey] = useState<string | null>(null);
  const suppressDateDedupe =
    state.searchQuery.trim().length > 0 ||
    state.extraRuleCount > 0 ||
    state.statusIdFilter !== null ||
    state.priorityFilter !== null ||
    state.projectFilter !== null ||
    state.spaceFilter !== null ||
    state.tagFilter.length > 0;

  const visibleTaskIds = useMemo(
    () => state.visibleOrderedTasks.map((task) => task.id),
    [state.visibleOrderedTasks],
  );
  const allVisibleSelected =
    visibleTaskIds.length > 0 && visibleTaskIds.every((id) => state.selectedBatchIds.has(id));
  const toggleSelectAllVisible = (): void => {
    state.setSelectedBatchIds(allVisibleSelected ? new Set() : new Set(visibleTaskIds));
  };

  const virtualRows = useMemo<readonly TasksFlatVirtualRow[]>(
    () => buildTasksVirtualRows({ filteredTasks, bucketedGroups, groupFilter, statusFilter, showCompletedInAll, suppressDateDedupe, t }),
    [bucketedGroups, filteredTasks, groupFilter, showCompletedInAll, statusFilter, suppressDateDedupe, t],
  );

  const rowIndexByTaskId = useMemo(() => {
    const map = new Map<TaskId, number>();
    virtualRows.forEach((row, index) => {
      if (row.kind === "task") map.set(row.task.id, index);
    });
    return map;
  }, [virtualRows]);

  const wrapperRef = useRef<HTMLDivElement>(null);
  const { scrollElement, scrollMargin } = useAncestorScrollMetrics(
    wrapperRef,
    `${groupFilter}:${statusFilter}:${filteredTasks.length}:${showCompletedInAll}:${state.showCardDetails}`,
  );

  const virtualizer = useListVirtualizer<HTMLElement, HTMLDivElement>({
    count: virtualRows.length,
    getScrollElement: () => scrollElement,
    // Two-line schedule titles: reserve enough height for the unmeasured first paint,
    // then let measureElement refine each row from its real box so rows never overlap.
    estimateSize: (index) =>
      virtualRows[index]?.kind === "task" ? (state.showCardDetails ? 112 : 60) : 34,
    scrollMargin,
    overscan: 8,
    gap: state.showCardDetails ? 8 : 2,
    getItemKey: (index) => virtualRows[index]?.key ?? index,
  });

  useEffect(() => {
    scrollToTaskIdRef.current = (taskId: TaskId) => {
      const idx = rowIndexByTaskId.get(taskId);
      if (idx !== undefined) virtualizer.scrollToIndex(idx, { align: "auto" });
      else rowRefs.current.get(taskId)?.scrollIntoView({ block: "nearest" });
    };
    return () => {
      scrollToTaskIdRef.current = null;
    };
  }, [rowIndexByTaskId, rowRefs, scrollToTaskIdRef, virtualizer]);

  return (
    <div className="w-full pb-6 md:pb-4" data-testid="tasks-virtual-list" ref={wrapperRef}>
      {!state.isReadOnly ? (
        <div className="flex items-center justify-between gap-2 border-b border-border/60 px-1 py-1.5 text-[11px] text-muted-foreground" data-testid="tasks-list-select-all-header">
          <label className="inline-flex cursor-pointer items-center gap-1.5">
            <Checkbox
              aria-label={t("tasks.selectAllVisible")}
              checked={allVisibleSelected}
              onCheckedChange={toggleSelectAllVisible}
            />
            <span>{t("tasks.selectAllVisible")}</span>
          </label>
          {state.selectedBatchIds.size > 0 ? (
            <span className="font-mono tabular-nums">
              {t("tasks.selectedCount", { count: state.selectedBatchIds.size })}
            </span>
          ) : null}
        </div>
      ) : null}
      <div className="relative w-full" style={{ height: `${virtualizer.getTotalSize()}px` }}>
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const row = virtualRows[virtualRow.index];
          if (!row) return null;
          return (
            <div
              className="absolute top-0 left-0 w-full"
              data-index={virtualRow.index}
              key={row.key}
              ref={virtualizer.measureElement}
              style={{ transform: `translateY(${virtualRow.start - virtualizer.options.scrollMargin}px)` }}
            >
              <TasksVirtualRowContent
                activeGroupAddKey={activeGroupAddKey}
                index={virtualRow.index}
                onCloseGroupAdd={() => setActiveGroupAddKey(null)}
                onOpenGroupAdd={(key) => setActiveGroupAddKey(key)}
                row={row}
                state={state}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
