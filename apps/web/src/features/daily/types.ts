import type {
  AdeThreadBinding,
  DailyViewMode,
  EntityCommentId,
  OutlineNodeId,
  TaskRecord,
} from "@inkade/core";

export type { DailyViewMode };

export interface DailyViewUrlState {
  readonly view?: DailyViewMode | undefined;
}

export interface DailyOutlineViewProps {
  readonly date?: string | undefined;
  readonly focusNodeId?: OutlineNodeId | undefined;
  readonly focusCommentId?: EntityCommentId | undefined;
  readonly focusHeading?: string | undefined;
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
