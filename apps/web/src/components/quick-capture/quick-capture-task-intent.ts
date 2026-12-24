import type {
  CreateTaskInput,
  ProjectId,
  SpaceId,
  TaskCreateIntentFields,
} from "@inkade/core";
import { resolveUserTimeZone } from "../../features/tasks/agenda/agenda-timezone.ts";
import { resolveTaskComposerIntent } from "../../features/tasks/composer/task-composer-intent.ts";
import { parseCaptureTags } from "../../features/capture/quick-capture-core.ts";
import type { QuickCaptureFormValues } from "./quick-capture-types.ts";
import { TASK_PRIORITIES } from "@inkade/core";

export type QuickCaptureTaskValues = Pick<
  QuickCaptureFormValues,
  "title" | "priority" | "scheduledDate" | "scheduledSlot" | "tagsText"
>;

export interface QuickCaptureTaskIntentInput {
  readonly values: QuickCaptureTaskValues;
  readonly referenceDate: string;
  readonly spaceId?: SpaceId | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly dismissedTokenIds?: readonly string[] | undefined;
}

/**
 * Resolves the task-mode Quick Capture intent with the shared task composer pipeline.
 *
 * Explicitly picked chips (`priority` / `scheduledDate` / `scheduledSlot`) are passed as
 * `explicitOverrides`, so they always beat text syntax — exactly what the user last touched wins.
 */
export function resolveQuickCaptureTaskIntent(input: QuickCaptureTaskIntentInput) {
  const { values, referenceDate, spaceId, projectId, dismissedTokenIds } = input;
  const scheduledDate = values.scheduledDate.trim() || undefined;
  return resolveTaskComposerIntent({
    rawText: values.title,
    referenceDate: scheduledDate ?? referenceDate,
    contextDefaults: {
      ...(spaceId ? { spaceId } : {}),
      ...(projectId ? { projectId } : {}),
    },
    explicitOverrides: {
      ...(values.priority !== TASK_PRIORITIES.byKey.None ? { priority: values.priority } : {}),
      ...(scheduledDate ? { scheduledDate } : {}),
      ...(values.scheduledSlot ? { scheduledSlot: values.scheduledSlot } : {}),
    },
    ...(dismissedTokenIds?.length ? { dismissedTokenIds } : {}),
  });
}

export interface BuildQuickCaptureTaskInputOptions extends QuickCaptureTaskIntentInput {
  readonly descriptionMarkdown: string;
  readonly bodyMarkdown: string;
  readonly tagsText: string;
}

export interface QuickCaptureTaskCreatePayload {
  readonly title: string;
  readonly input: Omit<CreateTaskInput, "spaceId">;
}

function unionTags(first: readonly string[], second: readonly string[]): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const tag of [...first, ...second]) {
    const normalized = tag.trim().toLowerCase();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    merged.push(normalized);
  }
  return merged;
}

function taskFieldsToInput(fields: TaskCreateIntentFields): Omit<CreateTaskInput, "spaceId"> {
  return {
    title: "",
    scheduledDate: fields.scheduledDate,
    scheduledSlot: fields.scheduledSlot,
    scheduledStartMin: fields.scheduledStartMin,
    durationMin: fields.durationMin,
    dueDate: fields.dueDate,
    dueTimeMin: fields.dueTimeMin,
    priority: fields.priority,
    recurrenceRule: fields.recurrenceRule,
  };
}

/** Clean title + full structured task payload for Quick Capture task mode (`parseQuickSyntax: false`). */
export function buildQuickCaptureTaskPayload(
  options: BuildQuickCaptureTaskInputOptions,
): QuickCaptureTaskCreatePayload {
  const intent = resolveQuickCaptureTaskIntent(options);
  const title = intent.title.trim() || options.values.title.trim();
  const tags = unionTags(intent.fields.tags, parseCaptureTags(options.tagsText, options.bodyMarkdown));
  return {
    title,
    input: {
      ...taskFieldsToInput(intent.fields),
      title,
      descriptionMarkdown: options.descriptionMarkdown.slice(0, 200_000),
      ...(options.projectId ? { projectId: options.projectId } : {}),
      ...(tags.length > 0 ? { tags } : {}),
      parseQuickSyntax: false,
      referenceDate: options.values.scheduledDate.trim() || options.referenceDate,
      timezone: resolveUserTimeZone(),
    },
  };
}
