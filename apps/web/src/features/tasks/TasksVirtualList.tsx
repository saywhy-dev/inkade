import type { OutlineNodeId, TaskBucket, WorkspaceTaskItem } from "@inkade/core";
import { Button, cn, Input } from "@inkade/ui";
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
import { isImeReactKeyEvent } from "../../lib/shortcuts.ts";
import { shiftDailyDate } from "../shell/dates.ts";
import { dispatchOrOpenThreadDialog, openBindingInHostOrTab } from "../shell/embed-host-bridge.ts";
import { useAncestorScrollMetrics, useListVirtualizer } from "../shell/use-list-virtualizer.ts";
import { TaskItemCard } from "./TaskItemCard.tsx";
import { resolveScopedQuickAddOptions } from "./tasks-board-helpers.ts";
import { buildTasksVirtualRows } from "./tasks-list-rows.ts";
import type { TaskSectionIconKey, TasksFlatVirtualRow } from "./types.ts";
import type { TasksWorkspaceState } from "./useTasksWorkspace.ts";

const SECTION_ICONS: Readonly<Record<TaskSectionIconKey, React.ReactElement>> = {
  alert: <AlertTriangleIcon className="size-3.5 text-amber-500" />,
  sun: <SunIcon className="size-3.5 text-amber-500" />,
  moon: <MoonIcon className="size-3.5 text-indigo-500" />,
  clock: <CalendarMarkIcon className="size-3.5 text-indigo-500" />,
  calendar: <CalendarIcon className="size-3.5 text-sky-500" />,
  inbox: <CircleDashedIcon className="size-3.5 text-muted-foreground" />,
};

export interface TasksVirtualListProps {
  readonly state: TasksWorkspaceState;
  readonly scrollToNodeIdRef: React.MutableRefObject<((nodeId: OutlineNodeId) => void) | null>;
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
  const [draft, setDraft] = useState("");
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

  const handleSubmit = (e: React.FormEvent): void => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || state.quickAddMutation.isPending) return;
    const defaultScheduledDate = resolveGroupDefaultScheduleDate(
      row.bucket,
      state.todayStr,
      state.tomorrowStr,
    );
    const opts = resolveScopedQuickAddOptions({
      rawText: trimmed,
      todayDate: state.todayStr,
      defaultScheduledDate,
      defaultScheduledSlot: row.scheduledSlot,
    });
    state.quickAddMutation.mutate(opts);
    setDraft("");
  };

  return (
    <form
      className="flex items-center gap-1.5 rounded-md border border-border/75 bg-card/80 px-2 py-1"
      data-testid={`tasks-group-add-form-${row.bucket}`}
      onBlur={(e) => {
        if (
          !draft.trim() &&
          e.relatedTarget instanceof Node &&
          !e.currentTarget.contains(e.relatedTarget)
        ) {
          onClose();
        }
      }}
      onSubmit={handleSubmit}
    >
      <Input
        autoFocus
        className="min-w-0 flex-1"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && isImeReactKeyEvent(e)) {
            e.preventDefault();
            return;
          }
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            setDraft("");
            onClose();
          }
        }}
        placeholder={state.t("tasks.boardQuickAddPlaceholder")}
        size="xs"
        value={draft}
      />
      <Button
        onClick={() => {
          setDraft("");
          onClose();
        }}
        size="xs"
        type="button"
        variant="ghost"
      >
        {state.t("common.cancel")}
      </Button>
      <Button disabled={!draft.trim() || state.quickAddMutation.isPending} size="xs" type="submit">
        {state.t("tasks.quickAddSubmit")}
      </Button>
    </form>
  );
}

function TasksVirtualTaskCard({
  item,
  state,
}: {
  readonly item: WorkspaceTaskItem;
  readonly state: TasksWorkspaceState;
}): React.ReactElement {
  return (
    <TaskItemCard
      activeTagFilter={state.tagFilter || undefined}
      cardRef={(el) => {
        if (el) state.rowRefs.current.set(item.node.id, el);
        else state.rowRefs.current.delete(item.node.id);
      }}
      checkedForBatch={state.selectedBatchIds.has(item.node.id)}
      item={item}
      onClickTag={(tag) => state.setTagFilter((prev) => (prev === tag ? "" : tag))}
      onDispatchAde={(targetItem) =>
        dispatchOrOpenThreadDialog(
          {
            documentId: targetItem.document.id,
            documentTitle: targetItem.document.title,
            nodeId: targetItem.node.id,
            excerpt: targetItem.node.contentText || targetItem.node.contentMarkdown,
          },
          state.setDispatchTarget,
        )
      }
      onConvertToDoc={(targetItem) => state.handleConvertTaskToDoc(targetItem)}
      onDeleteTask={(targetItem) => state.handleDeleteTask(targetItem)}
      onJumpToContext={state.handleJumpToContext}
      onMarkBindingRead={(b) => state.markBindingReadMutation.mutate(b.id)}
      onOpenBinding={(b) => openBindingInHostOrTab(b)}
      onOpenDetail={(targetItem) => state.setDetailNodeId(targetItem.node.id)}
      onPriorityPickerOpenChange={(open) => {
        if (open) {
          state.setSelectedNodeId(item.node.id);
          state.setPriorityPickerNodeId(item.node.id);
        } else if (state.priorityPickerNodeId === item.node.id) {
          state.setPriorityPickerNodeId(null);
        }
      }}
      onRestoreCardFocus={() => state.rowRefs.current.get(item.node.id)?.focus({ preventScroll: true })}
      onSchedulePopoverOpenChange={(open) => {
        if (open) {
          state.setSelectedNodeId(item.node.id);
          state.setWhenOpenNodeId(item.node.id);
        } else if (state.whenOpenNodeId === item.node.id) {
          state.setWhenOpenNodeId(null);
        }
      }}
      onSelectCard={(e) => {
        e.currentTarget.focus({ preventScroll: true });
        state.setSelectedNodeId(item.node.id);
        if (
          !e.defaultPrevented &&
          !(
            e.target instanceof Element &&
            e.target.closest("button, a, input, [role='checkbox'], [role='button'], [aria-haspopup]")
          )
        ) {
          state.setDetailNodeId(item.node.id);
        }
      }}
      onToggleBatchSelect={state.handleToggleBatchSelect}
      onToggleComplete={(targetItem, nextChecked) =>
        state.toggleTodoMutation.mutate({ node: targetItem.node, item: targetItem, nextChecked })
      }
      onToggleSubtask={(subtaskId, nextChecked) =>
        state.toggleSubtaskMutation.mutate({ subtaskId, nextChecked, documentId: item.document.id })
      }
      onUpdateSchedule={(targetItem, patch) =>
        state.updateScheduleMutation.mutate({ item: targetItem, patch })
      }
      priorityPickerOpen={state.priorityPickerNodeId === item.node.id}
      readonly={state.isReadOnly}
      recentlyCompleted={state.recentlyCompletedIds.has(item.node.id)}
      schedulePending={
        state.updateScheduleMutation.isPending &&
        state.updateScheduleMutation.variables?.item.node.id === item.node.id
      }
      schedulePopoverOpen={state.whenOpenNodeId === item.node.id}
      selected={state.selectedNodeId === item.node.id}
      selectionActive={state.selectedBatchIds.size > 0}
      showDetails={state.showCardDetails}
      space={state.spaceById.get(item.document.spaceId)}
      todayDate={state.todayStr}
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
        <h2 className={cn("inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground", row.toneClass)}>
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
  return <TasksVirtualTaskCard item={row.item} state={state} />;
}

export function TasksVirtualList({
  state,
  scrollToNodeIdRef,
}: TasksVirtualListProps): React.ReactElement {
  const { t, groupFilter, statusFilter, showCompletedInAll, filteredTasks, bucketedGroups, rowRefs } = state;
  const [activeGroupAddKey, setActiveGroupAddKey] = useState<string | null>(null);

  const virtualRows = useMemo<readonly TasksFlatVirtualRow[]>(
    () => buildTasksVirtualRows({ filteredTasks, bucketedGroups, groupFilter, statusFilter, showCompletedInAll, t }),
    [bucketedGroups, filteredTasks, groupFilter, showCompletedInAll, statusFilter, t],
  );

  const rowIndexByNodeId = useMemo(() => {
    const map = new Map<OutlineNodeId, number>();
    virtualRows.forEach((row, index) => {
      if (row.kind === "task") map.set(row.item.node.id, index);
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
    estimateSize: (index) =>
      virtualRows[index]?.kind === "task" ? (state.showCardDetails ? 96 : 44) : 34,
    scrollMargin,
    overscan: 8,
    gap: state.showCardDetails ? 8 : 2,
    getItemKey: (index) => virtualRows[index]?.key ?? index,
  });

  useEffect(() => {
    scrollToNodeIdRef.current = (nodeId: OutlineNodeId) => {
      const idx = rowIndexByNodeId.get(nodeId);
      if (idx !== undefined) virtualizer.scrollToIndex(idx, { align: "auto" });
      else rowRefs.current.get(nodeId)?.scrollIntoView({ block: "nearest" });
    };
    return () => {
      scrollToNodeIdRef.current = null;
    };
  }, [rowIndexByNodeId, rowRefs, scrollToNodeIdRef, virtualizer]);

  return (
    <div className="w-full pb-6 md:pb-4" data-testid="tasks-virtual-list" ref={wrapperRef}>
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
