import type { AdeThreadBinding, OutlineNodeId, TaskRecord } from "@inkade/core";
import type { KanbanGroupMode } from "../shared/task-presenters.ts";

export type DailyViewMode = "outline" | "kanban" | "tasks";

export interface DailyViewUrlState {
  readonly view?: DailyViewMode | undefined;
  readonly kanbanGroup?: KanbanGroupMode | undefined;
}

export interface DailyOutlineViewProps {
  readonly date?: string | undefined;
  readonly focusNodeId?: OutlineNodeId | undefined;
  readonly compact?: boolean | undefined;
  readonly readonly?: boolean | undefined;
  readonly embedded?: boolean | undefined;
  readonly hideHeader?: boolean | undefined;
  readonly urlState?: DailyViewUrlState | undefined;
  readonly onUrlStateChange?: ((patch: Partial<DailyViewUrlState>) => void) | undefined;
}

export interface DailyFocusRailTaskEntry {
  readonly task: TaskRecord;
  readonly bindings: readonly AdeThreadBinding[];
}
