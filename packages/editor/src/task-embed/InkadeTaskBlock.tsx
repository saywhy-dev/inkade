"use client";

import type {
  AdeThreadBinding,
  TaskEmbedDisplayMode,
  TaskPriority,
  WorkflowStateCategory,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { ChevronRightIcon, ClockIcon, FlagIcon } from "@inkade/ui/icons";
import { Badge, cn, TaskCheckbox, type BadgeVariant } from "@inkade/ui/primitives";
import type React from "react";
import {
  TASK_BLOCK_CARD_MIN_HEIGHT_CLASS,
  TASK_BLOCK_COMPACT_MIN_HEIGHT_CLASS,
  TASK_BLOCK_OUTER_MARGIN_CLASS,
} from "../core/block-geometry.ts";
import type { TaskEmbedSummary } from "../core/task-embed-types.ts";
import {
  TaskDelegateCapsule,
  TaskInvalidIdNotice,
  TaskMissingFallbackCard,
} from "./TaskBlockParts.tsx";
import { ID_PREFIXES, isPrefixedId, TASK_PRIORITIES, WORKFLOW_STATE_CATEGORIES } from "@inkade/core/pure";
import { TASK_EMBED_DISPLAY_MODES } from "@inkade/core/editor-lite";

export type { TaskEmbedSummary };

export interface InkadeTaskBlockProps {
  readonly taskId: string;
  readonly fallbackTitle?: string | undefined;
  readonly display?: TaskEmbedDisplayMode | undefined;
  readonly task?: TaskEmbedSummary | null | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly readOnly?: boolean | undefined;
  readonly headerExtra?: React.ReactNode;
  readonly className?: string | undefined;
  readonly onToggleComplete?: ((taskId: string, nextCompleted: boolean) => void | Promise<unknown>) | undefined;
  readonly onOpenTask?: ((taskId: string) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
}

const STATUS_CATEGORY_VARIANT: Readonly<Record<WorkflowStateCategory, BadgeVariant>> = {
  triage: "warning",
  backlog: "secondary",
  unstarted: "secondary",
  started: "info",
  completed: "success",
  canceled: "outline",
};

const PRIORITY_META: Readonly<
  Record<
    Exclude<TaskPriority, "none">,
    {
      readonly variant: BadgeVariant;
      readonly labelKey:
        | "editor.inkadeTaskPriorityP1"
        | "editor.inkadeTaskPriorityP2"
        | "editor.inkadeTaskPriorityP3"
        | "editor.inkadeTaskPriorityP4";
    }
  >
> = {
  p1: { variant: "error", labelKey: "editor.inkadeTaskPriorityP1" },
  p2: { variant: "warning", labelKey: "editor.inkadeTaskPriorityP2" },
  p3: { variant: "info", labelKey: "editor.inkadeTaskPriorityP3" },
  p4: { variant: "secondary", labelKey: "editor.inkadeTaskPriorityP4" },
};

function resolveTaskCompleted(task: TaskEmbedSummary): boolean {
  if (typeof task.completed === "boolean") return task.completed;
  if (task.statusCategory === WORKFLOW_STATE_CATEGORIES.byKey.Completed) return true;
  return task.completedAt != null;
}

function resolveDelegatedBinding(
  task: TaskEmbedSummary,
  bindings?: readonly AdeThreadBinding[],
): AdeThreadBinding | null {
  if (task.delegatedBinding) return task.delegatedBinding;
  if (!task.delegatedBindingId || !bindings) return null;
  return bindings.find((b) => b.id === task.delegatedBindingId) ?? null;
}

function invokeSafeToggle(
  onToggleComplete: ((taskId: string, nextCompleted: boolean) => void | Promise<unknown>) | undefined,
  taskId: string,
  nextCompleted: boolean,
): void {
  if (!onToggleComplete) return;
  try {
    const result = onToggleComplete(taskId, nextCompleted);
    if (result && typeof result === "object" && "catch" in result && typeof result.catch === "function") {
      void result.catch(() => {
        /* intentional-fallback: host mutation callback surfaces toast errors */
      });
    }
  } catch {
    /* intentional-fallback: caller handles synchronous toggle failure */
  }
}

export function InkadeTaskBlock({
  taskId,
  fallbackTitle,
  display = "card",
  task,
  bindings,
  readOnly = false,
  headerExtra,
  className,
  onToggleComplete,
  onOpenTask,
  onOpenBinding,
}: InkadeTaskBlockProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const normalizedId = taskId.trim();
  const normalizedFallback = fallbackTitle?.trim() || "";
  const isCompact = display === TASK_EMBED_DISPLAY_MODES.byKey.Compact || display === TASK_EMBED_DISPLAY_MODES.byKey.Inline;

  if (!normalizedId || !isPrefixedId(ID_PREFIXES.task, normalizedId)) {
    return (
      <TaskInvalidIdNotice
        className={className}
        fallbackTitle={normalizedFallback}
        headerExtra={headerExtra}
      />
    );
  }

  const activeTask =
    task && task.trashedAt == null && task.id === normalizedId ? task : null;
  if (!activeTask) {
    return (
      <TaskMissingFallbackCard
        className={className}
        display={display}
        fallbackTitle={normalizedFallback}
        headerExtra={headerExtra}
        taskId={normalizedId}
      />
    );
  }

  const isCompleted = resolveTaskCompleted(activeTask);
  const isCanceled = activeTask.statusCategory === WORKFLOW_STATE_CATEGORIES.byKey.Canceled || activeTask.canceledAt != null;
  const resolvedTitle = activeTask.title.trim() || normalizedFallback || activeTask.id;
  const statusVariant = activeTask.statusCategory
    ? STATUS_CATEGORY_VARIANT[activeTask.statusCategory]
    : "secondary";
  const prioritySpec =
    activeTask.priority && activeTask.priority !== TASK_PRIORITIES.byKey.None
      ? PRIORITY_META[activeTask.priority]
      : null;
  const delegatedBinding = resolveDelegatedBinding(activeTask, bindings);
  const dateHint = activeTask.dueDate ?? activeTask.scheduledDate ?? null;
  const canToggle = !readOnly && Boolean(onToggleComplete);

  return (
    <div
      className={cn(
        "not-typeset group/taskembed flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-card)] border border-border bg-card text-card-foreground shadow-xs transition-[border-color,background-color] duration-[var(--duration-quick)] hover:border-primary/40",
        TASK_BLOCK_OUTER_MARGIN_CLASS,
        isCompact
          ? cn(TASK_BLOCK_COMPACT_MIN_HEIGHT_CLASS, "px-2.5 py-1.5 text-xs")
          : cn(TASK_BLOCK_CARD_MIN_HEIGHT_CLASS, "px-3.5 py-2.5 text-sm"),
        className,
      )}
      data-task-completed={String(isCompleted)}
      data-task-display={display}
      data-task-id={activeTask.id}
      data-testid="inkade-task-block"
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <TaskCheckbox
          ariaLabel={t("editor.inkadeTaskToggleAria", { title: resolvedTitle })}
          checked={isCompleted}
          data-testid={`inkade-task-checkbox-${activeTask.id}`}
          disabled={!canToggle}
          onCheckedChange={(checked) =>
            invokeSafeToggle(onToggleComplete, activeTask.id, Boolean(checked))
          }
          variant="complete"
        />

        {activeTask.taskKey && (
          <Badge className="shrink-0 font-mono text-[10.5px]" size="sm" variant="outline">
            {activeTask.taskKey}
          </Badge>
        )}

        {onOpenTask ? (
          <button
            aria-label={t("editor.inkadeTaskOpenAria", { title: resolvedTitle })}
            className={cn(
              "inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 text-left font-medium text-foreground transition-colors hover:text-primary",
              (isCompleted || isCanceled) && "line-through text-muted-foreground",
            )}
            data-testid={`inkade-task-open-${activeTask.id}`}
            onClick={() => onOpenTask(activeTask.id)}
            type="button"
          >
            <span className="truncate">{resolvedTitle}</span>
            <ChevronRightIcon className="size-3.5 shrink-0 opacity-0 transition-opacity group-hover/taskembed:opacity-70 group-focus-visible/taskembed:opacity-70 pointer-coarse:opacity-70 [@media(hover:none)]:opacity-70" />
          </button>
        ) : (
          <span
            className={cn(
              "min-w-0 truncate font-medium text-foreground",
              (isCompleted || isCanceled) && "line-through text-muted-foreground",
            )}
          >
            {resolvedTitle}
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {activeTask.statusName && (
          <Badge size="sm" variant={statusVariant}>
            {activeTask.statusName}
          </Badge>
        )}

        {prioritySpec && (
          <Badge size="sm" variant={prioritySpec.variant}>
            <FlagIcon className="size-3 shrink-0" />
            <span>{t(prioritySpec.labelKey)}</span>
          </Badge>
        )}

        {!isCompact && dateHint && (
          <Badge className="font-mono text-[10.5px]" size="sm" variant="outline">
            <ClockIcon className="size-3 shrink-0" />
            <span>{dateHint}</span>
          </Badge>
        )}

        <TaskDelegateCapsule
          delegatedBinding={delegatedBinding}
          onOpenBinding={onOpenBinding}
          task={activeTask}
        />

        {headerExtra}
      </div>
    </div>
  );
}
