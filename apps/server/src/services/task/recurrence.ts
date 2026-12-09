import {
  computeNextRecurrenceDate,
  extractMarkdownTasks,
  todayLocalDateString,
  type ExtractedMarkdownTask,
  type TaskRecurrenceRule,
} from "@inkade/core";

export type RecurrenceTransition = "none" | "spawn_next" | "undo_spawned";

/**
 * Resolve recurrence transition direction when a task flips completion state.
 * Shared across outline nodes and markdown tasks to avoid divergent state checks.
 */
export function resolveRecurrenceTransition(params: {
  readonly wasCompleted: boolean;
  readonly isNowCompleted: boolean | undefined;
  readonly recurrenceRule: TaskRecurrenceRule | null | undefined;
  readonly hasTrackedSpawnedId?: boolean | undefined;
}): RecurrenceTransition {
  const { wasCompleted, isNowCompleted, recurrenceRule, hasTrackedSpawnedId } = params;
  if (!wasCompleted && isNowCompleted === true && recurrenceRule) {
    return "spawn_next";
  }
  if (wasCompleted && isNowCompleted === false && (recurrenceRule || hasTrackedSpawnedId)) {
    return "undo_spawned";
  }
  return "none";
}

export function resolveRecurrenceNextDate(
  scheduledDate: string | null | undefined,
  fallbackDate: string | null | undefined,
  recurrenceRule: TaskRecurrenceRule,
): string {
  const baseDate = scheduledDate ?? fallbackDate ?? todayLocalDateString();
  return computeNextRecurrenceDate(baseDate, recurrenceRule);
}

export function findExistingSpawnedMarkdownOccurrence(
  markdown: string,
  sourceTask: ExtractedMarkdownTask,
  nextDate: string,
): ExtractedMarkdownTask | null {
  const normalizedTitle = sourceTask.title.trim().toLowerCase();
  const normalizedBody = sourceTask.bodyMarkdown.trim().toLowerCase();
  const tasks = extractMarkdownTasks(markdown);
  for (let i = tasks.length - 1; i >= 0; i--) {
    const candidate = tasks[i];
    if (!candidate || candidate.lineIndex === sourceTask.lineIndex) continue;
    if (candidate.scheduledDate !== nextDate) continue;
    if (candidate.recurrenceRule !== sourceTask.recurrenceRule) continue;
    const candidateTitle = candidate.title.trim().toLowerCase();
    const candidateBody = candidate.bodyMarkdown.trim().toLowerCase();
    if (
      (normalizedTitle.length > 0 && candidateTitle === normalizedTitle) ||
      (normalizedBody.length > 0 && candidateBody === normalizedBody)
    ) {
      return candidate;
    }
  }
  return null;
}

export function findUneditedSpawnedMarkdownOccurrence(
  markdown: string,
  sourceTask: ExtractedMarkdownTask,
  nextDate: string,
): ExtractedMarkdownTask | null {
  const tasks = extractMarkdownTasks(markdown);
  for (let i = tasks.length - 1; i >= 0; i--) {
    const candidate = tasks[i];
    if (!candidate || candidate.lineIndex === sourceTask.lineIndex) continue;
    if (candidate.completed !== false) continue;
    if (candidate.bodyMarkdown !== sourceTask.bodyMarkdown) continue;
    if (candidate.scheduledDate !== nextDate) continue;
    if (candidate.priority !== sourceTask.priority) continue;
    if (candidate.scheduledStartMin !== sourceTask.scheduledStartMin) continue;
    if (candidate.durationMin !== sourceTask.durationMin) continue;
    if (candidate.dueDate !== null) continue;
    if (candidate.recurrenceRule !== sourceTask.recurrenceRule) continue;
    return candidate;
  }
  return null;
}
