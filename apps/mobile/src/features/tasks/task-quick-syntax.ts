import {
  TASK_SCHEDULE_SLOTS,
  type CreateTaskInput,
  type ProjectId,
  type ProjectMilestoneId,
  type QuickTaskSyntaxToken,
  type QuickTaskSyntaxTokenKind,
  type SpaceId,
  type TaskCreateContextDefaults,
  type TaskCreateIntentFields,
  type TaskPriority,
  type TaskRecurrenceRule,
  type TaskScheduleSlot,
} from "@inkade/core";
import { resolveTaskCreateIntent } from "@inkade/core/schedule-runtime";

/** Reference plus surface context the Mobile composer feeds into the shared core intent resolver. */
export interface TaskQuickSyntaxPreviewInput {
  readonly rawTitle: string;
  /** Caller-local today (`YYYY-MM-DD`) used to resolve `明天` / `tomorrow` phrases. */
  readonly referenceDate: string;
  readonly contextDefaults?: Partial<TaskCreateContextDefaults>;
  readonly explicitOverrides?: Partial<TaskCreateContextDefaults>;
  readonly dismissedTokenIds?: readonly string[];
}

export interface TaskQuickSyntaxChip {
  readonly id: string;
  readonly kind: QuickTaskSyntaxTokenKind;
  readonly raw: string;
  readonly value: string | number | null;
}

export interface TaskQuickSyntaxPreview {
  /** Clean title with every active token phrase stripped; dismissed phrases stay verbatim. */
  readonly title: string;
  readonly fields: TaskCreateIntentFields;
  readonly chips: readonly TaskQuickSyntaxChip[];
}

export interface MobileTaskCreateInput {
  readonly title: string;
  readonly descriptionMarkdown: string;
  readonly spaceId: SpaceId;
  readonly projectId: ProjectId | null;
  readonly milestoneId?: ProjectMilestoneId | null | undefined;
  readonly priority: TaskPriority;
  readonly scheduledDate: string | null;
  readonly scheduledSlot: TaskScheduleSlot | null;
  readonly scheduledStartMin: number | null;
  readonly durationMin: number | null;
  readonly dueDate: string | null;
  readonly dueTimeMin: number | null;
  readonly timezone?: string | undefined;
  readonly recurrenceRule: TaskRecurrenceRule | null;
  readonly tags: readonly string[];
}

function toQuickSyntaxChip(token: QuickTaskSyntaxToken): TaskQuickSyntaxChip {
  return { id: token.id, kind: token.kind, raw: token.raw, value: token.value };
}

/**
 * Runs the single-source `resolveTaskCreateIntent` pipeline for the Mobile composer.
 * Precedence matches Web/Server: explicit chips > live syntax tokens > inherited context.
 */
export function buildTaskQuickSyntaxPreview(
  input: TaskQuickSyntaxPreviewInput,
): TaskQuickSyntaxPreview {
  const intent = resolveTaskCreateIntent({
    rawText: input.rawTitle,
    referenceDate: input.referenceDate,
    ...(input.contextDefaults !== undefined ? { contextDefaults: input.contextDefaults } : {}),
    ...(input.explicitOverrides !== undefined ? { explicitOverrides: input.explicitOverrides } : {}),
    ...(input.dismissedTokenIds !== undefined
      ? { dismissedTokenIds: input.dismissedTokenIds }
      : {}),
  });
  return {
    title: intent.title,
    fields: intent.fields,
    chips: intent.activeTokens.map(toQuickSyntaxChip),
  };
}

/** Appends a dismissed token id once; dismissing the same chip twice stays a no-op. */
export function appendDismissedTokenId(
  dismissedTokenIds: readonly string[],
  tokenId: string,
): readonly string[] {
  return dismissedTokenIds.includes(tokenId)
    ? dismissedTokenIds
    : [...dismissedTokenIds, tokenId];
}

/**
 * Builds the local-first create payload from already-resolved structured fields.
 * `parseQuickSyntax` is always `false`: the composer consumed the syntax client-side and
 * sends structured fields, so no second server-side pass may reinterpret the clean title.
 */
export function buildMobileTaskCreateInput(input: MobileTaskCreateInput): CreateTaskInput {
  return {
    spaceId: input.spaceId,
    projectId: input.projectId,
    ...(input.milestoneId !== undefined ? { milestoneId: input.milestoneId } : {}),
    title: input.title,
    descriptionMarkdown: input.descriptionMarkdown,
    priority: input.priority,
    scheduledDate: input.scheduledDate,
    scheduledSlot: input.scheduledSlot,
    scheduledStartMin: input.scheduledStartMin,
    durationMin: input.durationMin,
    dueDate: input.dueDate,
    dueTimeMin: input.dueTimeMin,
    ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
    recurrenceRule: input.recurrenceRule,
    tags: [...input.tags],
    parseQuickSyntax: false,
  };
}

export function isQuickSyntaxScheduleSlot(value: unknown): value is TaskScheduleSlot {
  return typeof value === "string" && (TASK_SCHEDULE_SLOTS.values as readonly string[]).includes(value);
}
