import {
  appendMarkdownTaskLineSafe,
  asOutlineNodeId,
  defaultStartMinForSlot,
  extractMarkdownTasks,
  InkadeError,
  removeMarkdownTaskLine,
  slotForScheduledStartMin,
  updateMarkdownTaskLine,
  type DocumentRecord,
  type DocumentTaskRecord,
  type ExtractedMarkdownTask,
  type OutlineNode,
  type UpdateTaskInput,
} from "@inkade/core";
import type { OutlineRepo } from "@inkade/db";
import {
  findExistingSpawnedMarkdownOccurrence,
  findUneditedSpawnedMarkdownOccurrence,
  resolveRecurrenceNextDate,
  resolveRecurrenceTransition,
} from "./recurrence.ts";

export function toMarkdownOutlineNode(
  task: DocumentTaskRecord,
  bodyMarkdown?: string | null,
): OutlineNode {
  const canonicalMarkdown =
    bodyMarkdown && bodyMarkdown.trim().length > 0 ? bodyMarkdown : task.title;
  return {
    id: asOutlineNodeId(task.id),
    documentId: task.docId,
    parentNodeId: null,
    orderKey: String(task.lineIndex ?? 0).padStart(6, "0"),
    contentMarkdown: canonicalMarkdown,
    contentText: task.title,
    noteMarkdown: "",
    noteText: "",
    checked: task.completed,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    ...(task.priority ? { priority: task.priority } : {}),
    ...(task.scheduledDate ? { scheduledDate: task.scheduledDate } : {}),
    ...(task.scheduledStartMin !== null
      ? {
          scheduledStartMin: task.scheduledStartMin,
          scheduledSlot: slotForScheduledStartMin(task.scheduledStartMin),
        }
      : {}),
    ...(task.durationMin !== null ? { durationMin: task.durationMin } : {}),
    ...(task.dueDate ? { dueDate: task.dueDate } : {}),
    ...(task.recurrenceRule ? { recurrenceRule: task.recurrenceRule } : {}),
    createdAt: task.updatedAt,
    updatedAt: task.updatedAt,
    deletedAt: null,
  };
}

export function buildMarkdownTaskPatch(input: UpdateTaskInput) {
  const nextCompleted = input.checked ?? input.completed;
  let nextScheduledStartMin = input.scheduledStartMin;
  if (nextScheduledStartMin === undefined) {
    if (input.scheduledDate === null) {
      nextScheduledStartMin = null;
    } else if (input.scheduledSlot !== undefined) {
      nextScheduledStartMin = input.scheduledSlot ? defaultStartMinForSlot(input.scheduledSlot) : null;
    }
  }
  return {
    nextCompleted,
    patch: {
      ...(input.contentMarkdown !== undefined ? { contentMarkdown: input.contentMarkdown } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(nextCompleted !== undefined ? { completed: nextCompleted } : {}),
      ...(input.priority !== undefined ? { priority: input.priority } : {}),
      ...(input.scheduledDate !== undefined ? { scheduledDate: input.scheduledDate } : {}),
      ...(nextScheduledStartMin !== undefined ? { scheduledStartMin: nextScheduledStartMin } : {}),
      ...(input.durationMin !== undefined ? { durationMin: input.durationMin } : {}),
      ...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
      ...(input.recurrenceRule !== undefined ? { recurrenceRule: input.recurrenceRule } : {}),
    },
  };
}

export function resolveMarkdownTaskNode(
  refreshedRows: Awaited<ReturnType<OutlineRepo["listDocumentTasks"]>>,
  updatedDoc: DocumentRecord,
  extracted: ExtractedMarkdownTask,
): { readonly node: OutlineNode; readonly task?: DocumentTaskRecord | undefined } {
  const indexed = refreshedRows.find(
    (row) => row.task.docId === updatedDoc.id && row.task.blockKey === extracted.blockKey,
  );
  if (indexed) {
    return {
      node: toMarkdownOutlineNode(indexed.task, extracted.bodyMarkdown),
      task: indexed.task,
    };
  }
  return {
    node: toMarkdownOutlineNode(
      {
        id: `tsk_${extracted.blockKey}` as DocumentTaskRecord["id"],
        workspaceId: updatedDoc.workspaceId,
        sourceEngine: "markdown",
        docId: updatedDoc.id,
        blockKey: extracted.blockKey,
        lineIndex: extracted.lineIndex,
        title: extracted.title,
        completed: extracted.completed,
        priority: extracted.priority,
        scheduledDate: extracted.scheduledDate,
        scheduledStartMin: extracted.scheduledStartMin,
        durationMin: extracted.durationMin,
        dueDate: extracted.dueDate,
        recurrenceRule: extracted.recurrenceRule,
        spaceId: updatedDoc.spaceId,
        tags: updatedDoc.tags,
        updatedAt: updatedDoc.updatedAt,
      },
      extracted.bodyMarkdown,
    ),
  };
}

export function applyMarkdownTaskLinePatch(
  markdown: string,
  task: DocumentTaskRecord,
  patch: ReturnType<typeof buildMarkdownTaskPatch>["patch"],
  nextCompleted: boolean | undefined,
): {
  readonly markdown: string;
  readonly updatedTask: ExtractedMarkdownTask;
  readonly spawnedTask: ExtractedMarkdownTask | null;
  readonly deletedSpawnedTask: ExtractedMarkdownTask | null;
} {
  const patched = updateMarkdownTaskLine(
    markdown,
    { blockKey: task.blockKey, lineIndex: task.lineIndex, title: task.title },
    patch,
  );
  if (!patched) {
    throw new InkadeError(
      "CONFLICT",
      `Markdown task line "${task.title}" was modified or removed in source document`,
    );
  }

  let nextMarkdown = patched.markdown;
  let updatedTask = patched.updatedTask;
  let spawnedTask: ExtractedMarkdownTask | null = null;
  let deletedSpawnedTask: ExtractedMarkdownTask | null = null;

  const transition = resolveRecurrenceTransition({
    wasCompleted: task.completed,
    isNowCompleted: nextCompleted,
    recurrenceRule: updatedTask.recurrenceRule,
  });

  if (transition === "spawn_next" && updatedTask.recurrenceRule) {
    const nextDate = resolveRecurrenceNextDate(
      updatedTask.scheduledDate,
      undefined,
      updatedTask.recurrenceRule,
    );
    const existing = findExistingSpawnedMarkdownOccurrence(nextMarkdown, updatedTask, nextDate);
    if (!existing) {
      const appended = appendMarkdownTaskLineSafe(nextMarkdown, {
        title: updatedTask.bodyMarkdown,
        completed: false,
        priority: updatedTask.priority,
        scheduledDate: nextDate,
        scheduledStartMin: updatedTask.scheduledStartMin,
        durationMin: updatedTask.durationMin,
        dueDate: null,
        recurrenceRule: updatedTask.recurrenceRule,
      });
      if (!appended.createdTask) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          `Unable to extract spawned recurring Markdown task "${updatedTask.title}"`,
        );
      }
      nextMarkdown = appended.markdown;
      spawnedTask = appended.createdTask;
    }
  } else if (transition === "undo_spawned" && updatedTask.recurrenceRule) {
    const nextDate = resolveRecurrenceNextDate(
      updatedTask.scheduledDate,
      undefined,
      updatedTask.recurrenceRule,
    );
    const uneditedSpawned = findUneditedSpawnedMarkdownOccurrence(
      nextMarkdown,
      updatedTask,
      nextDate,
    );
    if (uneditedSpawned) {
      const removed = removeMarkdownTaskLine(nextMarkdown, {
        blockKey: uneditedSpawned.blockKey,
        lineIndex: uneditedSpawned.lineIndex,
      });
      if (removed) {
        nextMarkdown = removed.markdown;
        deletedSpawnedTask = removed.removedTask;
        if (uneditedSpawned.lineIndex < updatedTask.lineIndex) {
          const shiftedLineIndex = updatedTask.lineIndex - 1;
          updatedTask =
            extractMarkdownTasks(nextMarkdown).find((t) => t.lineIndex === shiftedLineIndex) ??
            updatedTask;
        }
      }
    }
  }

  return { markdown: nextMarkdown, updatedTask, spawnedTask, deletedSpawnedTask };
}

export function resolveRefreshedMarkdownTask(
  refreshedRows: Awaited<ReturnType<OutlineRepo["listDocumentTasks"]>>,
  prevTask: DocumentTaskRecord,
  patchedTask: NonNullable<ReturnType<typeof updateMarkdownTaskLine>>["updatedTask"],
  updatedAt: string,
): DocumentTaskRecord {
  const refreshed =
    refreshedRows.find(
      (r) =>
        r.task.docId === prevTask.docId &&
        (r.task.id === prevTask.id || r.task.blockKey === patchedTask.blockKey),
    ) ?? null;
  return (
    refreshed?.task ?? {
      ...prevTask,
      title: patchedTask.title,
      completed: patchedTask.completed,
      priority: patchedTask.priority,
      scheduledDate: patchedTask.scheduledDate,
      scheduledStartMin: patchedTask.scheduledStartMin,
      durationMin: patchedTask.durationMin,
      dueDate: patchedTask.dueDate,
      recurrenceRule: patchedTask.recurrenceRule,
      lineIndex: patchedTask.lineIndex,
      blockKey: patchedTask.blockKey,
      updatedAt,
    }
  );
}
