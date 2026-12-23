import {
  isTaskCompleted,
  type ProjectRecord,
  type Space,
  type TaskId,
  type TaskRecord,
  type WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Checkbox,
  cn,
  DrawerHeader,
  DrawerTitle,
  SpaceIcon,
  StatusDot,
} from "@inkade/ui";
import {
  ArrowRightIcon,
  BotIcon,
  ChevronLeftIcon,
  FileTextIcon,
  FolderKanbanIcon,
  SendIcon,
  TrashIcon,
} from "@inkade/ui/icons";
import type React from "react";
import type { EntityActionSpec } from "../../shell/entity-actions.ts";
import { EntityMoreActionsMenu } from "../../shell/EntityContextMenu.tsx";
import { getWorkflowStateCategoryStyle } from "../../shared/task-presenters.ts";

export interface TaskDetailHeaderProps {
  readonly task: TaskRecord;
  readonly parentTask?: TaskRecord | undefined;
  readonly space?: Space | undefined;
  readonly project?: ProjectRecord | undefined;
  readonly workflowState?: WorkflowStateRecord | undefined;
  readonly readonly: boolean;
  readonly pending: boolean;
  readonly saveIndicator: "idle" | "saving" | "saved" | "error";
  readonly onRetrySave?: (() => void) | undefined;
  readonly canConvertNote: boolean;
  readonly convertingNoteToDoc: boolean;
  readonly onToggleComplete?: ((task: TaskRecord, nextCompleted: boolean) => void) | undefined;
  readonly onBack?: (() => void) | undefined;
  readonly onOpenSpace?: ((spaceId: Space["id"]) => void) | undefined;
  readonly onOpenParentTask?: ((parentTaskId: TaskId) => void) | undefined;
  readonly onJumpToContext?: ((task: TaskRecord) => void) | undefined;
  readonly onBeforeNavigate: () => void;
  readonly onConvertNoteToDoc?: (() => void) | undefined;
  readonly onDispatchAde?: ((task: TaskRecord) => void) | undefined;
  readonly onRequestDelegate?: ((task: TaskRecord) => void) | undefined;
  readonly onRequestDelete?: (() => void) | undefined;
}

function TaskDetailSaveStatus({
  pending,
  saveIndicator,
  onRetrySave,
}: {
  readonly pending: boolean;
  readonly saveIndicator: "idle" | "saving" | "saved" | "error";
  readonly onRetrySave?: (() => void) | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (pending || saveIndicator === "saving") {
    return (
      <span className="text-[11px] text-muted-foreground" data-testid="task-detail-save-indicator">
        {t("tasks.detailAutoSaving")}
      </span>
    );
  }
  if (saveIndicator === "saved") {
    return (
      <span className="text-[11px] text-success-text" data-testid="task-detail-save-indicator">
        {t("tasks.detailAutoSaved")}
      </span>
    );
  }
  if (saveIndicator === "error") {
    return (
      <button
        className="cursor-pointer rounded px-1 py-0.5 text-[11px] font-medium text-destructive-text underline-offset-2 hover:underline"
        data-testid="task-detail-save-indicator"
        onClick={onRetrySave}
        type="button"
      >
        {t("tasks.detailAutoSaveFailed")}
      </button>
    );
  }
  return null;
}

function TaskDetailMoreActionsMenu({
  task,
  canConvertNote,
  convertingNoteToDoc,
  onConvertNoteToDoc,
  onDispatchAde,
  onRequestDelegate,
  onRequestDelete,
}: Pick<
  TaskDetailHeaderProps,
  | "task"
  | "canConvertNote"
  | "convertingNoteToDoc"
  | "onConvertNoteToDoc"
  | "onDispatchAde"
  | "onRequestDelegate"
  | "onRequestDelete"
>): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const items: EntityActionSpec[] = [];
  if (canConvertNote && onConvertNoteToDoc) {
    items.push({
      kind: "item",
      id: "convert-note-to-doc",
      testId: "task-convert-note-to-doc-btn",
      label: t("tasks.convertNoteToDoc"),
      icon: <FileTextIcon className="size-3.5" />,
      disabled: convertingNoteToDoc,
      onSelect: onConvertNoteToDoc,
    });
  }
  if (onRequestDelegate && !task.delegatedBindingId) {
    items.push({
      kind: "item",
      id: "delegate-to-agent",
      testId: "task-delegate-start-btn",
      label: t("tasks.delegateToAgentBtn"),
      icon: <BotIcon className="size-3.5" />,
      onSelect: () => onRequestDelegate(task),
    });
  }
  if (onDispatchAde) {
    items.push({
      kind: "item",
      id: "dispatch-ade",
      label: t("document.dispatchAde"),
      icon: <SendIcon className="size-3.5" />,
      shortcutId: "tasks-dispatch",
      onSelect: () => onDispatchAde(task),
    });
  }
  if (onRequestDelete) {
    if (items.length > 0) {
      items.push({ kind: "separator", id: "sep-danger" });
    }
    items.push({
      kind: "item",
      id: "delete-task",
      testId: "task-detail-delete-btn",
      label: t("tasks.deleteTask"),
      icon: <TrashIcon className="size-3.5" />,
      variant: "destructive",
      onSelect: onRequestDelete,
    });
  }
  return (
    <EntityMoreActionsMenu
      items={items}
      label={t("tasks.detailMoreActionsAria")}
      size="icon-xs"
    />
  );
}

export function TaskDetailHeader({
  task,
  parentTask,
  space,
  project,
  workflowState,
  readonly,
  pending,
  saveIndicator,
  onRetrySave,
  canConvertNote,
  convertingNoteToDoc,
  onToggleComplete,
  onBack,
  onOpenSpace,
  onOpenParentTask,
  onJumpToContext,
  onBeforeNavigate,
  onConvertNoteToDoc,
  onDispatchAde,
  onRequestDelegate,
  onRequestDelete,
}: TaskDetailHeaderProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const completed = isTaskCompleted(task);
  const showMoreMenu = !readonly && (canConvertNote || onDispatchAde || (onRequestDelegate && !task.delegatedBindingId) || onRequestDelete);
  const wfStyle = getWorkflowStateCategoryStyle(workflowState?.category);

  return (
    <DrawerHeader bordered>
      {task.parentTaskId ? (
        <div className="mb-1.5 flex min-w-0 items-center">
          <button
            aria-label={t("tasks.parentTaskBreadcrumbAria")}
            className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-default disabled:hover:bg-transparent"
            data-testid="task-detail-parent-breadcrumb"
            disabled={!onOpenParentTask}
            onClick={() => {
              if (!task.parentTaskId || !onOpenParentTask) return;
              onBeforeNavigate();
              onOpenParentTask(task.parentTaskId);
            }}
            type="button"
          >
            <ChevronLeftIcon className="size-3 shrink-0" />
            <span className="truncate">{parentTask?.title || t("tasks.parentTaskFallback")}</span>
          </button>
        </div>
      ) : null}
      <div className="flex min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {onBack ? (
            <Button
              aria-label={t("tasks.detailBackToSource")}
              className="shrink-0 text-muted-foreground hover:text-foreground"
              data-testid="task-detail-header-back-btn"
              onClick={() => {
                onBeforeNavigate();
                onBack();
              }}
              size="icon-xs"
              title={t("tasks.detailBackToSource")}
              type="button"
              variant="ghost"
            >
              <ChevronLeftIcon className="size-4" />
            </Button>
          ) : null}
          {onToggleComplete ? (
            <Checkbox
              aria-label={t("tasks.detailTitle")}
              checked={completed}
              disabled={readonly}
              onCheckedChange={(checked) => onToggleComplete(task, Boolean(checked))}
            />
          ) : null}
          <DrawerTitle className="sr-only">{t("tasks.detailTitle")}</DrawerTitle>
          {task.taskKey ? (
            <Badge className="font-mono" size="sm" variant="secondary">
              {task.taskKey}
            </Badge>
          ) : null}
          {workflowState ? (
            <Badge className={cn("gap-1 font-medium", wfStyle.pillClass)} size="sm" variant="outline">
              <StatusDot className={wfStyle.dotClass} size="xs" />
              <span>{workflowState.name}</span>
            </Badge>
          ) : null}
          {space ? (
            onOpenSpace ? (
              <button
                className="hidden min-w-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground sm:inline-flex"
                data-testid="task-detail-space-link"
                onClick={() => {
                  onBeforeNavigate();
                  onOpenSpace(space.id);
                }}
                title={space.name}
                type="button"
              >
                <SpaceIcon color={space.color} icon={space.icon} size="xs" />
                <span className="max-w-20 truncate">{space.name}</span>
              </button>
            ) : (
              <span className="hidden min-w-0 items-center gap-1 text-xs text-muted-foreground sm:inline-flex">
                <SpaceIcon color={space.color} icon={space.icon} size="xs" />
                <span className="max-w-20 truncate">{space.name}</span>
              </span>
            )
          ) : null}
          {project && onJumpToContext ? (
            <button
              className="inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              onClick={() => {
                onBeforeNavigate();
                onJumpToContext(task);
              }}
              title={project.name}
              type="button"
            >
              <FolderKanbanIcon className="size-3 shrink-0" />
              <span className="max-w-28 truncate">{project.name}</span>
              <ArrowRightIcon className="size-3 shrink-0 opacity-70" />
            </button>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <TaskDetailSaveStatus onRetrySave={onRetrySave} pending={pending} saveIndicator={saveIndicator} />
          {showMoreMenu ? (
            <TaskDetailMoreActionsMenu
              canConvertNote={canConvertNote}
              convertingNoteToDoc={convertingNoteToDoc}
              onConvertNoteToDoc={onConvertNoteToDoc}
              onDispatchAde={onDispatchAde}
              onRequestDelegate={onRequestDelegate}
              onRequestDelete={onRequestDelete}
              task={task}
            />
          ) : null}
        </div>
      </div>
    </DrawerHeader>
  );
}
