import type {
  EntityCommentId,
  ProjectId,
  SavedViewId,
  SpaceId,
  TaskBucket,
  TaskId,
  TaskPriority,
  TaskRecord,
  TasksBoardGroupBy,
  TasksGroupFilter,
  TasksQuickAddPreset,
  TasksStatusFilter,
  TasksViewMode,
  WorkflowStateId,
} from "@inkade/core";

export type TasksBoardGroupMode = TasksBoardGroupBy;
export type ExtendedTasksBoardGroupMode = TasksBoardGroupMode | "status" | "project";
export type TasksWorkspaceMode = TasksViewMode;
export type TaskStatusFilter = "all" | "open" | "completed";
export type TaskGroupFilter = TasksGroupFilter;
export type QuickAddPreset = TasksQuickAddPreset;

export interface TasksViewUrlState {
  readonly view?: TasksWorkspaceMode | undefined;
  readonly boardGroup?: TasksBoardGroupMode | undefined;
  readonly group?: TaskGroupFilter | undefined;
  readonly status?: TasksStatusFilter | undefined;
  readonly statusId?: WorkflowStateId | undefined;
  readonly priority?: TaskPriority | undefined;
  readonly project?: ProjectId | undefined;
  readonly space?: SpaceId | undefined;
  readonly tag?: string | undefined;
  readonly q?: string | undefined;
  readonly filter?: string | undefined;
  readonly viewId?: SavedViewId | undefined;
  readonly agendaDate?: string | undefined;
  readonly taskId?: TaskId | undefined;
  readonly commentId?: EntityCommentId | undefined;
}

export interface TasksViewProps {
  readonly readonly?: boolean | undefined;
  readonly embeddedInSpaceHub?: boolean | undefined;
  /** Headless embedding: never writes global Tasks preferences and never wraps in WorkspaceLayout. */
  readonly embedded?: boolean | undefined;
  /** Hard-locks the Tasks workspace to one project (used by the Project campaign home). */
  readonly lockedProjectId?: ProjectId | undefined;
  /** Hard-locks the Tasks workspace to one space (used by the Project campaign home). */
  readonly lockedSpaceId?: SpaceId | undefined;
  readonly initialViewMode?: TasksWorkspaceMode | undefined;
  readonly urlState?: TasksViewUrlState | undefined;
  readonly onUrlStateChange?: ((patch: Partial<TasksViewUrlState>) => void) | undefined;
}

export interface TasksStats {
  readonly open: number;
  readonly completed: number;
  readonly total: number;
  readonly completionPercent: number;
  readonly today: number;
  readonly overdue: number;
  readonly anytime: number;
  readonly ade: number;
}

export interface TaskKpiGroup {
  readonly key: TaskGroupFilter;
  readonly label: string;
  readonly count: number;
  readonly tone?: "warning" | "primary" | undefined;
}

export type TasksBucketedGroups = Record<TaskBucket, TaskRecord[]>;

export type TaskSectionIconKey =
  | "alert"
  | "sun"
  | "moon"
  | "calendar"
  | "clock"
  | "inbox";

export type TasksFlatVirtualRow =
  | {
      readonly kind: "header";
      readonly key: string;
      readonly bucket?: TaskBucket | undefined;
      readonly icon: TaskSectionIconKey;
      readonly heading: string;
      readonly count: number;
      readonly toneClass?: string | undefined;
    }
  | {
      readonly kind: "completed-toggle";
      readonly key: string;
      readonly count: number;
      readonly expanded: boolean;
    }
  | {
      /** Linear-style group footer `+ Add task`, one per bucket. */
      readonly kind: "group-add";
      readonly key: string;
      readonly bucket: TaskBucket;
      readonly scheduledSlot?: "evening" | undefined;
    }
  | {
      readonly kind: "task";
      readonly key: string;
      readonly task: TaskRecord;
      readonly hideRepeatedDate?: boolean | undefined;
      readonly hideRepeatedStatus?: boolean | undefined;
    };
