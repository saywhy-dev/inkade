import type {
  AdeThreadBinding,
  TaskEmbedDisplayMode,
  TaskPriority,
  ThreadBindingId,
  WorkflowStateCategory,
} from "@inkade/core";

/**
 * Lightweight task view summary consumed by `InkadeTaskBlock` and `EditorSurfaceContext`.
 * Every `TaskRecord` from `@inkade/core` is directly assignable to `TaskEmbedSummary`.
 */
export interface TaskEmbedSummary {
  readonly id: string;
  readonly taskKey?: string | null | undefined;
  readonly title: string;
  readonly completed?: boolean | undefined;
  readonly completedAt?: string | null | undefined;
  readonly canceledAt?: string | null | undefined;
  readonly trashedAt?: string | null | undefined;
  readonly priority?: TaskPriority | undefined;
  readonly statusId?: string | undefined;
  readonly statusName?: string | undefined;
  readonly statusCategory?: WorkflowStateCategory | undefined;
  readonly statusColor?: string | undefined;
  readonly dueDate?: string | null | undefined;
  readonly scheduledDate?: string | null | undefined;
  readonly delegatedBindingId?: ThreadBindingId | null | undefined;
  readonly delegatedBinding?: AdeThreadBinding | null | undefined;
}

export interface PromotedTaskEmbedResult {
  readonly id: string;
  readonly title?: string | undefined;
  readonly display?: TaskEmbedDisplayMode | undefined;
}

export type PromoteChecklistToTaskHandler = (
  title: string,
  context?: { readonly checked: boolean },
) =>
  | PromotedTaskEmbedResult
  | null
  | undefined
  | Promise<PromotedTaskEmbedResult | null | undefined>;

export type QuickCreateTaskEmbedHandler = (input?: {
  readonly title?: string | undefined;
}) =>
  | PromotedTaskEmbedResult
  | null
  | undefined
  | Promise<PromotedTaskEmbedResult | null | undefined>;
