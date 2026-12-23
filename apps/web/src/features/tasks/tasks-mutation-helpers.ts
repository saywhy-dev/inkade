import React from "react";
import {
  formatDocumentWikilinkTarget,
  resolveDocumentDisplayTitle,
  slotForScheduledStartMin,
  type CreateTaskInput,
  type DocumentId,
  type DocumentRecord,
  type ProjectId,
  type Space,
  type SpaceId,
  type TaskCreateContextDefaults,
  type TaskRecord,
  type UpdateTaskInput,
  type WorkflowStateId,
  CORE_ENTITY_TYPES,
  ENTITY_LINK_RELATION_KINDS,
  TASK_SCHEDULE_SLOTS,
} from "@inkade/core";
import { buildClearTaskSchedulePatch, TASKS_QUICK_ADD_PRESETS } from "@inkade/core/pure";
import type { InkadeClient } from "@inkade/sdk";
import type { SyncReplicaQueryContext } from "@inkade/client-runtime";
import { readTaskReplicaFirst } from "../../lib/replica-read-helpers.ts";
import type { SharedI18nTranslateFn } from "../shared/formatters.ts";
import type { AppNavigationAdapter } from "../shell/navigation.ts";
import { resolveDefaultWritableSpaceId } from "../shell/new-doc-draft.ts";
import { resolveUserTimeZone } from "./agenda/agenda-timezone.ts";
import { resolveTaskComposerIntent } from "./composer/task-composer-intent.ts";
import type { TaskSchedulePatch } from "./schedule-presets.ts";
import type { QuickAddPreset } from "./types.ts";

export interface NoteConversionResult {
  readonly article: DocumentRecord;
  readonly nextNote: string;
  readonly beforeNote: string;
  readonly wikilinkSnippet: string;
  readonly task: TaskRecord;
}

/** Surface defaults for the Tasks quick-add preset pills (`today / tonight / tomorrow / anytime`). */
function resolveQuickAddPresetDefaults(
  preset: QuickAddPreset,
  todayStr: string,
  tomorrowStr: string,
): Partial<TaskCreateContextDefaults> {
  if (preset === TASKS_QUICK_ADD_PRESETS.byKey.Anytime) return buildClearTaskSchedulePatch();
  if (preset === TASKS_QUICK_ADD_PRESETS.byKey.Tomorrow) return { scheduledDate: tomorrowStr };
  if (preset === TASKS_QUICK_ADD_PRESETS.byKey.Tonight) return { scheduledDate: todayStr, scheduledSlot: TASK_SCHEDULE_SLOTS.byKey.Evening };
  return { scheduledDate: todayStr };
}

/**
 * Builds the canonical `CreateTaskInput` for the Tasks workspace quick add from the single
 * `resolveTaskComposerIntent` pipeline. The submitted title is already clean and every structured
 * field is explicit, so the request sets `parseQuickSyntax: false` and the server never re-parses
 * (and never disagrees with the live preview the user just approved).
 */
export function buildQuickAddCreateInput(options: {
  readonly rawText: string;
  readonly contextDefaults?: Partial<TaskCreateContextDefaults> | undefined;
  readonly scheduledEndDate?: string | null | undefined;
  readonly dismissedTokenIds?: readonly string[] | undefined;
  readonly descriptionMarkdown?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly statusId?: WorkflowStateId | undefined;
  readonly todayStr: string;
  readonly tomorrowStr: string;
  readonly quickAddPreset: QuickAddPreset;
  readonly spaceFilter: SpaceId | null;
  readonly spaces: readonly Space[];
}): CreateTaskInput {
  const {
    rawText,
    contextDefaults,
    scheduledEndDate,
    dismissedTokenIds,
    descriptionMarkdown,
    spaceId,
    projectId,
    statusId,
    todayStr,
    tomorrowStr,
    quickAddPreset,
    spaceFilter,
    spaces,
  } = options;

  const intent = resolveTaskComposerIntent({
    rawText,
    referenceDate: todayStr,
    contextDefaults: {
      ...resolveQuickAddPresetDefaults(quickAddPreset, todayStr, tomorrowStr),
      ...contextDefaults,
    },
    ...(dismissedTokenIds?.length ? { dismissedTokenIds } : {}),
  });
  const fields = intent.fields;
  const resolvedProjectId = projectId !== undefined ? projectId : fields.projectId;
  const resolvedStatusId = statusId ?? fields.workflowStateId ?? undefined;
  const targetSpaceId =
    spaceId ?? fields.spaceId ?? resolveDefaultWritableSpaceId(spaces, undefined, spaceFilter ?? undefined);

  return {
    spaceId: targetSpaceId,
    title: intent.title.trim() || rawText.trim(),
    parseQuickSyntax: false,
    referenceDate: todayStr,
    ...(resolvedProjectId !== undefined ? { projectId: resolvedProjectId } : {}),
    ...(resolvedStatusId !== undefined ? { statusId: resolvedStatusId } : {}),
    ...(descriptionMarkdown?.trim() ? { descriptionMarkdown: descriptionMarkdown.trim() } : {}),
    // The wall clock was authored in the browser's zone; record it so Agenda projection can turn
    // it back into the exact instant instead of assuming UTC and shifting every block.
    timezone: resolveUserTimeZone(),
    scheduledDate: fields.scheduledDate,
    ...(scheduledEndDate ? { scheduledEndDate } : {}),
    scheduledSlot: fields.scheduledSlot,
    scheduledStartMin: fields.scheduledStartMin,
    durationMin: fields.durationMin,
    dueDate: fields.dueDate,
    dueTimeMin: fields.dueTimeMin,
    priority: fields.priority,
    recurrenceRule: fields.recurrenceRule,
    ...(fields.tags.length > 0 ? { tags: [...fields.tags] } : {}),
  };
}

export function buildScheduleUpdateInput(patch: TaskSchedulePatch): UpdateTaskInput {
  const derivedSlot =
    patch.scheduledSlot !== undefined
      ? patch.scheduledSlot
      : patch.scheduledStartMin !== undefined && patch.scheduledStartMin !== null
        ? slotForScheduledStartMin(patch.scheduledStartMin)
        : undefined;
  return {
    ...(patch.scheduledDate !== undefined ? { scheduledDate: patch.scheduledDate } : {}),
    ...(patch.scheduledEndDate !== undefined ? { scheduledEndDate: patch.scheduledEndDate } : {}),
    ...(derivedSlot !== undefined ? { scheduledSlot: derivedSlot } : {}),
    ...(patch.scheduledStartMin !== undefined ? { scheduledStartMin: patch.scheduledStartMin } : {}),
    ...(patch.durationMin !== undefined ? { durationMin: patch.durationMin } : {}),
    ...(patch.priority !== undefined ? { priority: patch.priority ?? "none" } : {}),
    ...(patch.recurrenceRule !== undefined ? { recurrenceRule: patch.recurrenceRule } : {}),
    ...(patch.dueDate !== undefined ? { dueDate: patch.dueDate } : {}),
    ...(patch.statusId !== undefined ? { statusId: patch.statusId } : {}),
    ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
    ...(patch.orderKey !== undefined ? { orderKey: patch.orderKey } : {}),
  };
}

export async function convertTaskNoteToDocument(options: {
  readonly client: InkadeClient;
  readonly spaces: readonly Space[];
  readonly task: TaskRecord;
  readonly noteMarkdown: string;
  readonly t: SharedI18nTranslateFn;
  readonly createArticle?: (input: {
    readonly spaceId: SpaceId;
    readonly kind: "article";
    readonly title: string;
    readonly contentMarkdown: string;
  }) => Promise<DocumentRecord>;
  readonly updateTaskNote?: (task: TaskRecord, descriptionMarkdown: string) => Promise<void>;
}): Promise<NoteConversionResult> {
  const { client, spaces, task, noteMarkdown, t, createArticle, updateTaskNote } = options;
  const trimmedNote = noteMarkdown.trim();
  if (!trimmedNote) throw new Error(t("validation.required"));

  const targetSpaceId = resolveDefaultWritableSpaceId(spaces, undefined, task.spaceId);
  const rawTitle = (
    task.title ||
    trimmedNote.split("\n")[0]?.replace(/^#+\s*/, "") ||
    ""
  )
    .trim()
    .slice(0, 120);

  const untitled = t("common.untitled");
  const articleInput = {
    spaceId: targetSpaceId,
    kind: "article" as const,
    title: rawTitle || untitled,
    contentMarkdown: trimmedNote,
  };
  const article = createArticle
    ? await createArticle(articleInput)
    : await client.documents.create(articleInput);

  await client.links.create({
    srcType: CORE_ENTITY_TYPES.byKey.Task,
    srcId: task.id,
    dstType: CORE_ENTITY_TYPES.byKey.Document,
    dstId: article.id,
    relationKind: ENTITY_LINK_RELATION_KINDS.byKey.RelatesTo,
  }).catch(() => undefined);

  const wikilinkSnippet = formatDocumentWikilinkTarget(article, untitled);
  if (updateTaskNote) {
    await updateTaskNote(task, wikilinkSnippet);
  } else {
    await client.tasks.update(task.id, { descriptionMarkdown: wikilinkSnippet });
  }
  return { article, nextNote: wikilinkSnippet, beforeNote: noteMarkdown, wikilinkSnippet, task };
}

export async function undoTaskNoteConversion(options: {
  readonly client: InkadeClient;
  readonly syncCtx?: SyncReplicaQueryContext | null | undefined;
  readonly result: NoteConversionResult;
  readonly updateTaskNote?: (task: TaskRecord, descriptionMarkdown: string) => Promise<void>;
  readonly trashArticle?: (documentId: DocumentId) => Promise<void>;
}): Promise<void> {
  const { client, syncCtx, result, updateTaskNote, trashArticle } = options;
  const { article, nextNote, beforeNote, wikilinkSnippet, task } = result;
  // Authoritative pre-write read for direct REST RMW; replicaStore may lag until SSE pull.
  const liveTask =
    updateTaskNote && syncCtx?.engine
      ? await readTaskReplicaFirst({ client, taskId: task.id, syncCtx }).catch(() => task)
      : await client.tasks.get(task.id).catch(() => task);
  const currentNote = liveTask.descriptionMarkdown || nextNote;
  const revertedNote =
    currentNote === nextNote
      ? beforeNote
      : currentNote.replace(wikilinkSnippet, beforeNote).trim();
  if (updateTaskNote) {
    await updateTaskNote(task, revertedNote);
  } else {
    await client.tasks.update(task.id, { descriptionMarkdown: revertedNote });
  }
  if (trashArticle) {
    await trashArticle(article.id);
  } else {
    await client.documents.trash(article.id);
  }
}

export function resolveScheduleUpdateToastMessage(
  patch: TaskSchedulePatch,
  todayStr: string,
  t: SharedI18nTranslateFn,
): string {
  if (patch.scheduledDate === null) return t("tasks.whenClearToAnytime");
  if (typeof patch.scheduledDate === "string") {
    return patch.scheduledDate === todayStr
      ? t("tasks.rescheduledToast")
      : t("tasks.whenRescheduledToast", { date: patch.scheduledDate });
  }
  return patch.priority !== undefined
    ? t("tasks.boardPriorityUpdatedToast")
    : t("tasks.boardRescheduledToast");
}

export function resolveSchedulePastDeadlineNotice(
  task: Pick<TaskRecord, "dueDate">,
  patch: TaskSchedulePatch,
  t: SharedI18nTranslateFn,
): { readonly title: string; readonly description: string } | null {
  const scheduledDate = patch.scheduledDate;
  const dueDate = task.dueDate;
  if (typeof scheduledDate !== "string" || !dueDate) return null;
  if (scheduledDate <= dueDate) return null;
  return {
    title: t("tasks.scheduledPastDeadlineTitle"),
    description: t("tasks.scheduledPastDeadlineDescription", { date: scheduledDate, dueDate }),
  };
}

export function resolveTaskArticleDisplayTitle(
  article: DocumentRecord,
  fallback: string,
): string {
  return resolveDocumentDisplayTitle(article, fallback);
}

export function renderConvertNoteToastLink(options: {
  readonly label: string;
  readonly close: () => void;
  readonly navigation: AppNavigationAdapter;
  readonly articleId: DocumentId;
}): React.ReactElement {
  return React.createElement(
    "button",
    {
      className:
        "mt-0.5 cursor-pointer text-xs font-medium text-primary underline-offset-2 hover:underline",
      onClick: () => {
        options.close();
        options.navigation.openDocument(options.articleId);
      },
      type: "button",
    },
    options.label,
  );
}
