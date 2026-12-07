import type { OutlineNodeId, WorkspaceTaskItem } from "@inkade/core";
import { cn, INKADE_MEDIA_QUERIES } from "@inkade/ui";
import {
  AlertTriangleIcon,
  CalendarIcon,
  CalendarMarkIcon,
  ChevronDownIcon,
  CircleDashedIcon,
  MoonIcon,
  SunIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useRef } from "react";
import { useMediaQuery } from "usehooks-ts";
import { dispatchOrOpenThreadDialog, openBindingInHostOrTab } from "../shell/embed-host-bridge.ts";
import { useAncestorScrollMetrics, useListVirtualizer } from "../shell/use-list-virtualizer.ts";
import { TaskItemCard } from "./TaskItemCard.tsx";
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

export function TasksVirtualList({
  state,
  scrollToNodeIdRef,
}: TasksVirtualListProps): React.ReactElement {
  const {
    t,
    isReadOnly,
    todayStr,
    groupFilter,
    statusFilter,
    showCompletedInAll,
    setShowCompletedInAll,
    showCardDetails,
    tagFilter,
    setTagFilter,
    selectedNodeId,
    setSelectedNodeId,
    setDetailNodeId,
    selectedBatchIds,
    whenOpenNodeId,
    setWhenOpenNodeId,
    recentlyCompletedIds,
    spaceById,
    filteredTasks,
    bucketedGroups,
    rowRefs,
    handleJumpToContext,
    handleToggleBatchSelect,
    toggleTodoMutation,
    toggleSubtaskMutation,
    updateScheduleMutation,
    markBindingReadMutation,
    setDispatchTarget,
  } = state;

  const isMdUp = useMediaQuery(INKADE_MEDIA_QUERIES.md);

  const virtualRows = useMemo<readonly TasksFlatVirtualRow[]>(
    () =>
      buildTasksVirtualRows({
        filteredTasks,
        bucketedGroups,
        groupFilter,
        statusFilter,
        showCompletedInAll,
        t,
      }),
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
    `${groupFilter}:${statusFilter}:${filteredTasks.length}:${showCompletedInAll}`,
  );

  const virtualizer = useListVirtualizer<HTMLElement, HTMLDivElement>({
    count: virtualRows.length,
    getScrollElement: () => scrollElement,
    estimateSize: (index) => (virtualRows[index]?.kind === "task" ? 96 : 36),
    scrollMargin,
    overscan: 8,
    gap: 8,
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

  const virtualItems = virtualizer.getVirtualItems();

  const renderTaskCard = (item: WorkspaceTaskItem): React.ReactElement => (
    <TaskItemCard
      activeTagFilter={tagFilter || undefined}
      cardRef={(el) => {
        if (el) rowRefs.current.set(item.node.id, el);
        else rowRefs.current.delete(item.node.id);
      }}
      checkedForBatch={selectedBatchIds.has(item.node.id)}
      item={item}
      onClickTag={(tag) => setTagFilter((prev) => (prev === tag ? "" : tag))}
      onDispatchAde={(targetItem) =>
        dispatchOrOpenThreadDialog(
          {
            documentId: targetItem.document.id,
            documentTitle: targetItem.document.title,
            nodeId: targetItem.node.id,
            excerpt: targetItem.node.contentText || targetItem.node.contentMarkdown,
          },
          setDispatchTarget,
        )
      }
      onJumpToContext={handleJumpToContext}
      onMarkBindingRead={(b) => markBindingReadMutation.mutate(b.id)}
      onOpenBinding={(b) => openBindingInHostOrTab(b)}
      onOpenDetail={(targetItem) => setDetailNodeId(targetItem.node.id)}
      onSchedulePopoverOpenChange={(open) => {
        if (open) {
          setSelectedNodeId(item.node.id);
          setWhenOpenNodeId(item.node.id);
        } else if (whenOpenNodeId === item.node.id) {
          setWhenOpenNodeId(null);
        }
      }}
      onSelectCard={(e) => {
        e.currentTarget.focus({ preventScroll: true });
        setSelectedNodeId(item.node.id);
        if (
          !isMdUp &&
          !e.defaultPrevented &&
          !(e.target instanceof Element && e.target.closest("button, a, input, [role='checkbox']"))
        ) {
          setDetailNodeId(item.node.id);
        }
      }}
      onToggleBatchSelect={handleToggleBatchSelect}
      onToggleComplete={(targetItem, nextChecked) =>
        toggleTodoMutation.mutate({ node: targetItem.node, nextChecked })
      }
      onToggleSubtask={(subtaskId, nextChecked) =>
        toggleSubtaskMutation.mutate({ subtaskId, nextChecked })
      }
      onUpdateSchedule={(targetItem, patch) => updateScheduleMutation.mutate({ item: targetItem, patch })}
      readonly={isReadOnly}
      recentlyCompleted={recentlyCompletedIds.has(item.node.id)}
      schedulePending={
        updateScheduleMutation.isPending &&
        updateScheduleMutation.variables?.item.node.id === item.node.id
      }
      schedulePopoverOpen={whenOpenNodeId === item.node.id}
      selected={selectedNodeId === item.node.id}
      selectionActive={selectedBatchIds.size > 0}
      showDetails={showCardDetails}
      space={spaceById.get(item.document.spaceId)}
      todayDate={todayStr}
    />
  );

  return (
    <div className="w-full pb-6 md:pb-4" data-testid="tasks-virtual-list" ref={wrapperRef}>
      <div className="relative w-full" style={{ height: `${virtualizer.getTotalSize()}px` }}>
        {virtualItems.map((virtualRow) => {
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
              {row.kind === "header" ? (
                <div className={cn(virtualRow.index > 0 && "pt-2")} data-task-bucket={row.bucket}>
                  <h2 className={cn("inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground", row.toneClass)}>
                    {SECTION_ICONS[row.icon]}
                    <span>{row.heading}</span>
                    <span className="font-mono font-normal tabular-nums">{row.count}</span>
                  </h2>
                </div>
              ) : row.kind === "completed-toggle" ? (
                <div className="border-t border-border/60 pt-3">
                  <button
                    aria-expanded={row.expanded}
                    className="inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    onClick={() => setShowCompletedInAll((prev) => !prev)}
                    type="button"
                  >
                    <ChevronDownIcon className={cn("size-3.5 transition-transform duration-[var(--duration-micro)]", row.expanded && "rotate-180")} />
                    <span>{row.expanded ? t("tasks.hideCompleted", { count: row.count }) : t("tasks.showCompletedCount", { count: row.count })}</span>
                  </button>
                </div>
              ) : (
                renderTaskCard(row.item)
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
