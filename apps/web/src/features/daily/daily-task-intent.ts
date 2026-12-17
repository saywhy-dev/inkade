import type { CreateTaskInput, SpaceId } from "@inkade/core";
import { resolveUserTimeZone } from "../tasks/agenda/agenda-timezone.ts";
import { resolveTaskComposerIntent } from "../tasks/composer/task-composer-intent.ts";

export interface ResolveDailyQuickTaskInput {
  readonly rawText: string;
  readonly activeDate: string;
  readonly spaceId: SpaceId;
  readonly dismissedTokenIds?: readonly string[] | undefined;
  readonly descriptionMarkdown?: string | undefined;
}

/**
 * Canonical `/daily` task creation payload. The Daily date is context, not text: it locks
 * `scheduledDate`, while `!p1` / `45m` / `#tag` / `明天` are resolved by the shared composer
 * pipeline into structured fields and removed from the saved title.
 */
export function resolveDailyQuickTaskInput(input: ResolveDailyQuickTaskInput): CreateTaskInput {
  const intent = resolveTaskComposerIntent({
    rawText: input.rawText,
    referenceDate: input.activeDate,
    contextDefaults: { scheduledDate: input.activeDate },
    ...(input.dismissedTokenIds?.length ? { dismissedTokenIds: input.dismissedTokenIds } : {}),
  });
  const fields = intent.fields;
  return {
    spaceId: input.spaceId,
    title: intent.title.trim() || input.rawText.trim(),
    ...(input.descriptionMarkdown?.trim()
      ? { descriptionMarkdown: input.descriptionMarkdown.trim() }
      : {}),
    scheduledDate: fields.scheduledDate,
    scheduledSlot: fields.scheduledSlot,
    scheduledStartMin: fields.scheduledStartMin,
    durationMin: fields.durationMin,
    dueDate: fields.dueDate,
    dueTimeMin: fields.dueTimeMin,
    priority: fields.priority,
    recurrenceRule: fields.recurrenceRule,
    ...(fields.tags.length > 0 ? { tags: [...fields.tags] } : {}),
    timezone: resolveUserTimeZone(),
    parseQuickSyntax: false,
    referenceDate: input.activeDate,
  };
}
