import type { CreateTaskInput, SpaceId } from "@inkade/core";
import { resolveUserTimeZone } from "../../features/tasks/agenda/agenda-timezone.ts";
import { resolveTaskComposerIntent } from "../../features/tasks/composer/task-composer-intent.ts";

export interface ResolveCommandTodoIntentInput {
  readonly rawText: string;
  readonly todayDate: string;
  readonly spaceId?: SpaceId | undefined;
  readonly tags?: readonly string[] | undefined;
}

/**
 * Single intent for the Command Palette `/todo` command. The action row preview and the actual
 * mutation both call this resolver, so the dates/times/priority/duration/tags the user sees are
 * exactly the fields that get persisted.
 */
export function resolveCommandTodoIntent(input: ResolveCommandTodoIntentInput) {
  return resolveTaskComposerIntent({
    rawText: input.rawText,
    referenceDate: input.todayDate,
    contextDefaults: {
      // `/todo` keeps the Tasks quick-add default: a task created with no date lands on today.
      scheduledDate: input.todayDate,
      ...(input.spaceId ? { spaceId: input.spaceId } : {}),
      ...(input.tags && input.tags.length > 0 ? { tags: input.tags } : {}),
    },
  });
}

export function buildCommandTodoCreateInput(input: ResolveCommandTodoIntentInput & {
  readonly spaceId: SpaceId;
}): CreateTaskInput {
  const intent = resolveCommandTodoIntent(input);
  const fields = intent.fields;
  return {
    spaceId: input.spaceId,
    title: intent.title.trim() || input.rawText.trim(),
    scheduledDate: fields.scheduledDate,
    scheduledSlot: fields.scheduledSlot,
    scheduledStartMin: fields.scheduledStartMin,
    durationMin: fields.durationMin,
    dueDate: fields.dueDate,
    dueTimeMin: fields.dueTimeMin,
    priority: fields.priority,
    recurrenceRule: fields.recurrenceRule,
    ...(fields.tags.length > 0 ? { tags: [...fields.tags] } : {}),
    parseQuickSyntax: false,
    referenceDate: input.todayDate,
    timezone: resolveUserTimeZone(),
  };
}
