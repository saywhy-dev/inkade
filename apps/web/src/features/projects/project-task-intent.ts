import type { CreateTaskInput, ProjectId, SpaceId } from "@inkade/core";
import { resolveUserTimeZone } from "../tasks/agenda/agenda-timezone.ts";
import { resolveTaskComposerIntent } from "../tasks/composer/task-composer-intent.ts";

export interface ResolveProjectQuickTaskInput {
  readonly rawText: string;
  readonly referenceDate: string;
  readonly spaceId: SpaceId;
  readonly projectId: ProjectId;
  readonly dismissedTokenIds?: readonly string[] | undefined;
  readonly descriptionMarkdown?: string | undefined;
}

/**
 * Canonical Project tasks creation payload. Project + Space are inherited context (the task keeps
 * landing in the project), while quick-syntax phrases resolve into structured fields.
 */
export function resolveProjectQuickTaskInput(input: ResolveProjectQuickTaskInput): CreateTaskInput {
  const intent = resolveTaskComposerIntent({
    rawText: input.rawText,
    referenceDate: input.referenceDate,
    contextDefaults: { spaceId: input.spaceId, projectId: input.projectId },
    ...(input.dismissedTokenIds?.length ? { dismissedTokenIds: input.dismissedTokenIds } : {}),
  });
  const fields = intent.fields;
  return {
    spaceId: input.spaceId,
    projectId: input.projectId,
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
    referenceDate: input.referenceDate,
  };
}
