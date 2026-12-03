import {
  asOutlineNodeId,
  classifyTaskBucket,
  parseQuickTaskSyntax,
  TASK_PRIORITIES,
  type AdeThreadBinding,
  type OutlineNodeId,
  type Space,
  type SpaceId,
  type TaskPriority,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  Input,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import { bindPragmaticDraggable, bindPragmaticDropTarget } from "../kanban/pragmatic-dnd.ts";
import { getTaskPriorityLabelKey, TASK_PRIORITY_STYLES } from "../kanban/task-styles.ts";
import { AddIcon } from "@solar-icons/react/linear/add";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  resolveItemScheduledDate,
  TaskItemCard,
} from "./TaskItemCard.tsx";
import type { TaskSchedulePatch } from "./TaskSchedulePopover.tsx";
import { shiftDailyDate } from "../shell/dates.ts";

export type TasksBoardGroupMode = "schedule" | "priority";

interface BoardColumnDef {
  readonly id: string;
  readonly title: string;
  readonly accentClass: string;
  readonly items: readonly WorkspaceTaskItem[];
  readonly droppable: boolean;
  readonly targetScheduledDate?: string | null | undefined;
  readonly targetPriority?: TaskPriority | undefined;
}

export interface TasksBoardViewProps {
  readonly tasks: readonly WorkspaceTaskItem[];
  readonly todayDate: string;
  readonly spacesById: ReadonlyMap<SpaceId, Space>;
  readonly readonly?: boolean | undefined;
  readonly groupBy?: TasksBoardGroupMode | undefined;
  readonly hideGroupControls?: boolean | undefined;
  readonly onGroupByChange?: ((next: TasksBoardGroupMode) => void) | undefined;
  readonly activeTagFilter?: string | undefined;
  readonly schedulePendingNodeId?: OutlineNodeId | null | undefined;
  readonly onToggleComplete: (item: WorkspaceTaskItem, nextChecked: boolean) => void;
  readonly onToggleSubtask?: ((subtaskId: OutlineNodeId, nextChecked: boolean) => void) | undefined;
  readonly onUpdateSchedule: (
    item: WorkspaceTaskItem,
    patch: TaskSchedulePatch,
  ) => void | Promise<void>;
  readonly onQuickAddToColumn?:
    | ((options: {
        readonly rawText: string;
        readonly scheduledDate?: string | null | undefined;
        readonly priority?: TaskPriority | undefined;
      }) => void)
    | undefined;
  readonly onDispatchAde?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onJumpToContext?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onOpenDetail?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onClickTag?: ((tag: string) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onMarkBindingRead?: ((binding: AdeThreadBinding) => void) | undefined;
}

function BoardTaskCardWrapper({
  item,
  todayDate,
  space,
  readonly,
  activeTagFilter,
  schedulePending,
  onToggleComplete,
  onToggleSubtask,
  onUpdateSchedule,
  onDispatchAde,
  onJumpToContext,
  onOpenDetail,
  onClickTag,
  onOpenBinding,
  onMarkBindingRead,
}: {
  readonly item: WorkspaceTaskItem;
  readonly todayDate: string;
  readonly space?: Space | undefined;
  readonly readonly: boolean;
  readonly activeTagFilter?: string | undefined;
  readonly schedulePending: boolean;
  readonly onToggleComplete: (item: WorkspaceTaskItem, nextChecked: boolean) => void;
  readonly onToggleSubtask?: ((subtaskId: OutlineNodeId, nextChecked: boolean) => void) | undefined;
  readonly onUpdateSchedule: (
    item: WorkspaceTaskItem,
    patch: TaskSchedulePatch,
  ) => void | Promise<void>;
  readonly onDispatchAde?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onJumpToContext?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onOpenDetail?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onClickTag?: ((tag: string) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onMarkBindingRead?: ((binding: AdeThreadBinding) => void) | undefined;
}): React.ReactElement {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const el = cardRef.current;
    if (!el || readonly) return;
    return bindPragmaticDraggable({
      element: el,
      getInitialData: () => ({
        type: "inkade-tasks-board-card",
        nodeId: item.node.id,
      }),
      onDragStart: () => setDragging(true),
      onDrop: () => setDragging(false),
    });
  }, [item.node.id, readonly]);

  return (
    <TaskItemCard
      activeTagFilter={activeTagFilter}
      cardRef={(el) => {
        cardRef.current = el;
      }}
      compact
      draggable={!readonly}
      isDragging={dragging}
      item={item}
      onClickTag={onClickTag}
      onDispatchAde={onDispatchAde}
      onJumpToContext={onJumpToContext}
      onMarkBindingRead={onMarkBindingRead}
      onOpenBinding={onOpenBinding}
      onOpenDetail={onOpenDetail}
      onToggleComplete={onToggleComplete}
      onToggleSubtask={onToggleSubtask}
      onUpdateSchedule={onUpdateSchedule}
      readonly={readonly}
      schedulePending={schedulePending}
      space={space}
      todayDate={todayDate}
    />
  );
}

function BoardColumn({
  column,
  todayDate,
  spacesById,
  readonly,
  activeTagFilter,
  schedulePendingNodeId,
  onDropTask,
  onToggleComplete,
  onToggleSubtask,
  onUpdateSchedule,
  onQuickAdd,
  onDispatchAde,
  onJumpToContext,
  onOpenDetail,
  onClickTag,
  onOpenBinding,
  onMarkBindingRead,
}: {
  readonly column: BoardColumnDef;
  readonly todayDate: string;
  readonly spacesById: ReadonlyMap<SpaceId, Space>;
  readonly readonly: boolean;
  readonly activeTagFilter?: string | undefined;
  readonly schedulePendingNodeId?: OutlineNodeId | null | undefined;
  readonly onDropTask: (nodeId: OutlineNodeId, column: BoardColumnDef) => void;
  readonly onToggleComplete: (item: WorkspaceTaskItem, nextChecked: boolean) => void;
  readonly onToggleSubtask?: ((subtaskId: OutlineNodeId, nextChecked: boolean) => void) | undefined;
  readonly onUpdateSchedule: (
    item: WorkspaceTaskItem,
    patch: TaskSchedulePatch,
  ) => void | Promise<void>;
  readonly onQuickAdd?: ((column: BoardColumnDef, text: string) => void) | undefined;
  readonly onDispatchAde?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onJumpToContext?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onOpenDetail?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onClickTag?: ((tag: string) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onMarkBindingRead?: ((binding: AdeThreadBinding) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const colRef = useRef<HTMLDivElement>(null);
  const [isOver, setIsOver] = useState(false);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");

  useEffect(() => {
    const el = colRef.current;
    if (!el || readonly || !column.droppable) return;
    return bindPragmaticDropTarget({
      element: el,
      canDrop: ({ sourceData }) =>
        sourceData["type"] === "inkade-tasks-board-card",
      onDragEnter: () => setIsOver(true),
      onDragLeave: () => setIsOver(false),
      onDrop: ({ sourceData }) => {
        setIsOver(false);
        const nodeId = sourceData["nodeId"];
        if (typeof nodeId === "string" && nodeId.trim().length > 0) {
          onDropTask(asOutlineNodeId(nodeId), column);
        }
      },
    });
  }, [column, onDropTask, readonly]);

  const handleSubmit = (e: React.FormEvent): void => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || !onQuickAdd) return;
    onQuickAdd(column, trimmed);
    setDraft("");
  };

  return (
    <section
      className={cn(
        "flex h-full min-h-0 w-[82vw] max-w-[340px] min-w-[238px] flex-none snap-center flex-col overflow-hidden rounded-xl border border-border/75 bg-muted/25 transition-colors duration-[var(--duration-micro)] sm:w-auto sm:max-w-none sm:flex-1 sm:snap-align-none",
        isOver && "border-primary/50 bg-primary/8 ring-1 ring-inset ring-primary/45",
      )}
      data-board-column={column.id}
      ref={colRef}
    >
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border/50 px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className={cn("size-2 shrink-0 rounded-full", column.accentClass)} />
          <h3 className="truncate text-xs font-semibold tracking-tight text-foreground">
            {column.title}
          </h3>
        </div>
        <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
          {column.items.length}
        </span>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto p-2">
        {column.items.length === 0 ? (
          <div className="flex flex-1 items-center justify-center rounded-md px-3 py-8 text-center text-xs text-muted-foreground/60">
            {t("tasks.boardEmptyColumn")}
          </div>
        ) : (
          column.items.map((item) => (
            <BoardTaskCardWrapper
              activeTagFilter={activeTagFilter}
              item={item}
              key={item.node.id}
              onClickTag={onClickTag}
              onDispatchAde={onDispatchAde}
              onJumpToContext={onJumpToContext}
              onMarkBindingRead={onMarkBindingRead}
              onOpenBinding={onOpenBinding}
              onOpenDetail={onOpenDetail}
              onToggleComplete={onToggleComplete}
              onToggleSubtask={onToggleSubtask}
              onUpdateSchedule={onUpdateSchedule}
              readonly={readonly}
              schedulePending={schedulePendingNodeId === item.node.id}
              space={spacesById.get(item.document.spaceId)}
              todayDate={todayDate}
            />
          ))
        )}
      </div>

      {!readonly && onQuickAdd && column.droppable && (
        <div className="shrink-0 border-t border-border/40 p-2">
          {adding ? (
            <form
              className="flex flex-col gap-1.5"
              onBlur={(e) => {
                if (
                  !draft.trim() &&
                  e.relatedTarget instanceof Node &&
                  !e.currentTarget.contains(e.relatedTarget)
                ) {
                  setAdding(false);
                }
              }}
              onSubmit={handleSubmit}
            >
              <Input
                autoFocus
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setDraft("");
                    setAdding(false);
                  }
                }}
                placeholder={t("tasks.boardQuickAddPlaceholder")}
                size="sm"
                value={draft}
              />
              <div className="flex items-center justify-end gap-1.5">
                <Button
                  onClick={() => {
                    setDraft("");
                    setAdding(false);
                  }}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  {t("common.cancel")}
                </Button>
                <Button disabled={!draft.trim()} size="xs" type="submit">
                  {t("tasks.boardAddButton")}
                </Button>
              </div>
            </form>
          ) : (
            <button
              className="flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
              onClick={() => setAdding(true)}
              type="button"
            >
              <AddIcon className="size-3.5 shrink-0" />
              <span>{t("tasks.boardAddTrigger")}</span>
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export function TasksBoardView({
  tasks,
  todayDate,
  spacesById,
  readonly = false,
  groupBy: groupByProp,
  hideGroupControls = false,
  onGroupByChange,
  activeTagFilter,
  schedulePendingNodeId,
  onToggleComplete,
  onToggleSubtask,
  onUpdateSchedule,
  onQuickAddToColumn,
  onDispatchAde,
  onJumpToContext,
  onOpenDetail,
  onClickTag,
  onOpenBinding,
  onMarkBindingRead,
}: TasksBoardViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [uncontrolledGroupBy, setUncontrolledGroupBy] = useState<TasksBoardGroupMode>("schedule");
  const groupBy = groupByProp ?? uncontrolledGroupBy;
  const setGroupBy = (next: TasksBoardGroupMode): void => {
    if (groupByProp === undefined) {
      setUncontrolledGroupBy(next);
    }
    onGroupByChange?.(next);
  };

  const columns = useMemo<readonly BoardColumnDef[]>(() => {
    if (groupBy === "priority") {
      const buckets: Record<TaskPriority, WorkspaceTaskItem[]> = {
        p1: [],
        p2: [],
        p3: [],
        p4: [],
        none: [],
      };
      for (const item of tasks) {
        const p: TaskPriority = item.node.priority ?? "none";
        buckets[p].push(item);
      }
      return TASK_PRIORITIES.map((priority) => ({
        id: `priority:${priority}`,
        title: t(getTaskPriorityLabelKey(priority, false)),
        accentClass: TASK_PRIORITY_STYLES[priority].dotClass,
        items: buckets[priority],
        droppable: true,
        targetPriority: priority,
      }));
    }

    const overdue: WorkspaceTaskItem[] = [];
    const anytime: WorkspaceTaskItem[] = [];
    const today: WorkspaceTaskItem[] = [];
    const tomorrow: WorkspaceTaskItem[] = [];
    const week: WorkspaceTaskItem[] = [];
    const upcoming: WorkspaceTaskItem[] = [];

    for (const item of tasks) {
      const bucket = classifyTaskBucket(
        {
          checked: item.node.checked,
          scheduledDate: resolveItemScheduledDate(item),
        },
        todayDate,
      );
      if (bucket === "overdue") overdue.push(item);
      else if (bucket === "anytime") anytime.push(item);
      else if (bucket === "today") today.push(item);
      else if (bucket === "tomorrow") tomorrow.push(item);
      else if (bucket === "week") week.push(item);
      else if (bucket === "upcoming") upcoming.push(item);
    }

    const tomorrowDate = shiftDailyDate(todayDate, 1);

    const scheduleCols: BoardColumnDef[] = [];
    if (overdue.length > 0) {
      scheduleCols.push({
        id: "schedule:overdue",
        title: t("tasks.bucketOverdue"),
        accentClass: "bg-red-500",
        items: overdue,
        droppable: false,
      });
    }
    scheduleCols.push(
      {
        id: "schedule:today",
        title: t("tasks.bucketToday"),
        accentClass: "bg-amber-500",
        items: today,
        droppable: true,
        targetScheduledDate: todayDate,
      },
      {
        id: "schedule:upcoming",
        title: t("tasks.bucketUpcoming"),
        accentClass: "bg-sky-500",
        items: [...tomorrow, ...week, ...upcoming],
        droppable: true,
        targetScheduledDate: tomorrowDate,
      },
      {
        id: "schedule:anytime",
        title: t("tasks.bucketAnytime"),
        accentClass: "bg-muted-foreground/60",
        items: anytime,
        droppable: true,
        targetScheduledDate: null,
      },
    );
    return scheduleCols;
  }, [groupBy, t, tasks, todayDate]);

  const handleDropTask = (nodeId: OutlineNodeId, column: BoardColumnDef): void => {
    if (readonly || !column.droppable) return;
    const item = tasks.find((entry) => entry.node.id === nodeId);
    if (!item) return;

    if (groupBy === "priority" && column.targetPriority) {
      const currentPriority = item.node.priority ?? "none";
      if (currentPriority === column.targetPriority) return;
      void onUpdateSchedule(item, { priority: column.targetPriority });
      return;
    }

    if (groupBy === "schedule" && column.targetScheduledDate !== undefined) {
      const currentBucket = classifyTaskBucket(
        {
          checked: item.node.checked,
          scheduledDate: resolveItemScheduledDate(item),
        },
        todayDate,
      );
      const targetColumnBucket = column.id.replace("schedule:", "");
      if (currentBucket === targetColumnBucket) return;

      if (column.targetScheduledDate === null) {
        void onUpdateSchedule(item, { scheduledDate: null, scheduledSlot: null });
      } else {
        void onUpdateSchedule(item, { scheduledDate: column.targetScheduledDate });
      }
    }
  };

  const handleQuickAdd = (column: BoardColumnDef, text: string): void => {
    if (!onQuickAddToColumn || readonly) return;
    const parsed = parseQuickTaskSyntax(text);
    onQuickAddToColumn({
      rawText: text,
      ...(parsed.scheduledDate === undefined && column.targetScheduledDate !== undefined
        ? { scheduledDate: column.targetScheduledDate }
        : {}),
      ...(parsed.priority === undefined && column.targetPriority !== undefined
        ? { priority: column.targetPriority }
        : {}),
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden pb-3" data-testid="tasks-board-view">
      {!hideGroupControls && (
        <div className="flex shrink-0 flex-wrap items-center justify-start gap-2">
          <span className="text-[11px] font-medium text-muted-foreground">
            {t("tasks.boardGroupLabel")}
          </span>
          <SegmentedControl size="sm">
            <SegmentedControlItem
              data-checked={groupBy === "schedule" ? "" : undefined}
              onClick={() => setGroupBy("schedule")}
            >
              {t("tasks.boardGroupSchedule")}
            </SegmentedControlItem>
            <SegmentedControlItem
              data-checked={groupBy === "priority" ? "" : undefined}
              onClick={() => setGroupBy("priority")}
            >
              {t("tasks.boardGroupPriority")}
            </SegmentedControlItem>
          </SegmentedControl>
        </div>
      )}

      <div className="flex min-h-0 flex-1 snap-x snap-mandatory items-stretch gap-3 overflow-x-auto pb-1 sm:snap-none">
        {columns.map((column) => (
          <BoardColumn
            activeTagFilter={activeTagFilter}
            column={column}
            key={column.id}
            onClickTag={onClickTag}
            onDispatchAde={onDispatchAde}
            onDropTask={handleDropTask}
            onJumpToContext={onJumpToContext}
            onMarkBindingRead={onMarkBindingRead}
            onOpenBinding={onOpenBinding}
            onOpenDetail={onOpenDetail}
            onQuickAdd={onQuickAddToColumn ? handleQuickAdd : undefined}
            onToggleComplete={onToggleComplete}
            onToggleSubtask={onToggleSubtask}
            onUpdateSchedule={onUpdateSchedule}
            readonly={readonly}
            schedulePendingNodeId={schedulePendingNodeId}
            spacesById={spacesById}
            todayDate={todayDate}
          />
        ))}
      </div>
    </div>
  );
}
