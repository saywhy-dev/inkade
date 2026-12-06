import type { OutlineNode, OutlineNodeId, TaskPriority } from "@inkade/core";

export {
  getTaskPriorityLabelKey,
  getTaskRecurrenceLabelKey,
  getTaskSlotLabelKey,
  getTaskSourceEngineBadgeKey,
  TASK_PRIORITY_STYLES,
} from "../shared/task-presenters.ts";
export { formatTaskDurationLabel } from "../shared/formatters.ts";

export type KanbanGroupMode = "status" | "priority" | "branch";

export interface KanbanColumnModel {
  readonly id: string;
  readonly title: string;
  readonly count: number;
  readonly accentClass: string;
  readonly cards: readonly OutlineNode[];
  readonly targetParentId: OutlineNodeId | null;
  readonly targetChecked?: boolean | null | undefined;
  readonly targetPriority?: TaskPriority | undefined;
}
