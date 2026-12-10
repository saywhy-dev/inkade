import { type OutlineNodeId, type WorkspaceTaskItem } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Checkbox } from "@inkade/ui";
import type React from "react";
import type { TaskCardDerivations } from "../task-card-derivations.ts";
import type { TaskSchedulePatch } from "../schedule-presets.ts";
import { TaskCardTitle } from "./TaskCardTitle.tsx";
import { TaskItemRowActions } from "./TaskItemRowActions.tsx";
import { TaskLeadingBatchToggle } from "./TaskLeadingBatchToggle.tsx";

export interface TaskCardBodyProps {
  readonly item: WorkspaceTaskItem;
  readonly model: TaskCardDerivations;
  readonly details: React.ReactNode;
  readonly todayDate: string;
  readonly readonly: boolean;
  readonly compact: boolean;
  readonly checkedForBatch: boolean;
  readonly selectionActive: boolean;
  readonly schedulePopoverOpen: boolean | undefined;
  readonly schedulePending: boolean;
  readonly onSchedulePopoverOpenChange: ((open: boolean) => void) | undefined;
  readonly onToggleBatchSelect: ((nodeId: OutlineNodeId, shiftKey: boolean) => void) | undefined;
  readonly onToggleComplete: (item: WorkspaceTaskItem, nextChecked: boolean) => void;
  readonly onUpdateSchedule: (item: WorkspaceTaskItem, patch: TaskSchedulePatch) => void | Promise<void>;
  readonly onOpenDetail: ((item: WorkspaceTaskItem) => void) | undefined;
}

/** Read-only cards dim the checkbox instead of hiding it, so completion stays visually legible. */
function resolveCheckboxProps(readonly: boolean): { readonly className?: string } {
  return readonly ? { className: "cursor-not-allowed opacity-45" } : {};
}

/**
 * One row of a task card: optional batch toggle, completion checkbox, title block (with the detail
 * slots in list mode), and the hover action cluster.
 */
export function TaskCardBody(props: TaskCardBodyProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { checkedForBatch, compact, details, item, model } = props;

  return (
    <div className="relative flex items-start gap-2">
      {model.showLeadingBatch && props.onToggleBatchSelect ? (
        <TaskLeadingBatchToggle
          checkedForBatch={checkedForBatch}
          cleanTitle={model.cleanTitle}
          nodeId={item.node.id}
          onToggleBatchSelect={props.onToggleBatchSelect}
        />
      ) : null}
      <div className="mt-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
        <Checkbox
          aria-label={t("tasks.toggleTaskAria", { title: model.cleanTitle })}
          checked={model.isCompleted}
          {...resolveCheckboxProps(props.readonly)}
          disabled={props.readonly}
          onCheckedChange={(checked) => props.onToggleComplete(item, Boolean(checked))}
        />
      </div>
      <div
        className={
          compact
            ? "flex min-w-0 flex-1 items-start justify-between gap-1.5"
            : "flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-start sm:justify-between"
        }
      >
        <div className="min-w-0 flex-1">
          <TaskCardTitle
            cleanMarkdownTitle={model.cleanMarkdownTitle}
            cleanTitle={model.cleanTitle}
            isCompleted={model.isCompleted}
            noteMarkdown={item.node.noteMarkdown}
          />
          {compact ? null : details}
        </div>
        <TaskItemRowActions
          checkedForBatch={checkedForBatch}
          cleanTitle={model.cleanTitle}
          compact={compact}
          isCompleted={model.isCompleted}
          item={item}
          onOpenDetail={props.onOpenDetail}
          onSchedulePopoverOpenChange={props.onSchedulePopoverOpenChange}
          onToggleBatchSelect={props.onToggleBatchSelect}
          onUpdateSchedule={props.onUpdateSchedule}
          readonly={props.readonly}
          schedulePending={props.schedulePending}
          schedulePopoverOpen={props.schedulePopoverOpen}
          selectionActive={props.selectionActive}
          showHoverActions={model.showHoverActions}
          todayDate={props.todayDate}
        />
      </div>
    </div>
  );
}
