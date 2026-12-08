import React from "react";
import {
  formatDocumentWikilinkTarget,
  parseIsoToLocalCalendarDate,
  parseQuickTaskSyntax,
  resolveDocumentDisplayTitle,
  slotForScheduledStartMin,
  type CreateTaskInput,
  type DocumentId,
  type DocumentRecord,
  type Space,
  type SpaceId,
  type TaskPriority,
  type UpdateTaskInput,
  type WorkspaceTaskItem,
} from "@inkade/core";
import type { InkadeClient } from "@inkade/sdk";
import type { SharedI18nTranslateFn } from "../shared/formatters.ts";
import type { AppNavigationAdapter } from "../shell/navigation.ts";
import { resolveDefaultWritableSpaceId } from "../shell/new-doc-draft.ts";
import type { TaskSchedulePatch } from "./schedule-presets.ts";
import type { QuickAddPreset } from "./types.ts";

export interface NoteConversionResult {
  readonly article: DocumentRecord;
  readonly nextNote: string;
  readonly beforeNote: string;
  readonly wikilinkSnippet: string;
  readonly item: WorkspaceTaskItem;
}

export function buildQuickAddCreateInput(options: {
  readonly rawText: string;
  readonly noteMarkdown?: string | undefined;
  readonly documentId?: DocumentId | undefined;
  readonly scheduledDate?: string | null | undefined;
  readonly scheduledSlot?: "today" | "morning" | "afternoon" | "evening" | null | undefined;
  readonly priority?: TaskPriority | undefined;
  readonly todayStr: string;
  readonly tomorrowStr: string;
  readonly quickAddPreset: QuickAddPreset;
  readonly spaceFilter: SpaceId | null;
}): CreateTaskInput {
  const {
    rawText,
    noteMarkdown,
    documentId,
    scheduledDate,
    scheduledSlot,
    priority,
    todayStr,
    tomorrowStr,
    quickAddPreset,
    spaceFilter,
  } = options;

  const refDate = parseIsoToLocalCalendarDate(todayStr);
  const parsed = parseQuickTaskSyntax(rawText, refDate);
  let effectiveScheduledDate: string | null = todayStr;
  if (scheduledDate !== undefined) effectiveScheduledDate = scheduledDate;
  else if (parsed.scheduledDate !== undefined) effectiveScheduledDate = parsed.scheduledDate;
  else if (quickAddPreset === "tomorrow") effectiveScheduledDate = tomorrowStr;
  else if (quickAddPreset === "anytime") effectiveScheduledDate = null;

  let effectiveSlot = parsed.scheduledSlot ?? scheduledSlot;
  if (effectiveSlot === undefined && quickAddPreset === "tonight" && effectiveScheduledDate === todayStr) {
    effectiveSlot = "evening";
  }

  return {
    title: rawText,
    parseQuickSyntax: true,
    referenceDate: todayStr,
    ...(noteMarkdown?.trim() ? { noteMarkdown: noteMarkdown.trim() } : {}),
    ...(documentId ? { documentId } : {}),
    ...(spaceFilter !== null && !documentId ? { spaceId: spaceFilter } : {}),
    ...(scheduledDate !== undefined
      ? { scheduledDate }
      : parsed.scheduledDate === undefined
        ? { scheduledDate: effectiveScheduledDate }
        : {}),
    ...(scheduledSlot !== undefined
      ? { scheduledSlot }
      : parsed.scheduledSlot === undefined && effectiveSlot !== undefined
        ? { scheduledSlot: effectiveSlot }
        : {}),
    ...(parsed.scheduledStartMin !== undefined
      ? { scheduledStartMin: parsed.scheduledStartMin }
      : {}),
    ...(parsed.dueDate !== undefined ? { dueDate: parsed.dueDate } : {}),
    ...(priority !== undefined ? { priority } : {}),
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
    ...(derivedSlot !== undefined ? { scheduledSlot: derivedSlot } : {}),
    ...(patch.scheduledStartMin !== undefined ? { scheduledStartMin: patch.scheduledStartMin } : {}),
    ...(patch.durationMin !== undefined ? { durationMin: patch.durationMin } : {}),
    ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
    ...(patch.recurrenceRule !== undefined ? { recurrenceRule: patch.recurrenceRule } : {}),
    ...(patch.dueDate !== undefined ? { dueDate: patch.dueDate } : {}),
  };
}

export async function convertTaskNoteToDocument(options: {
  readonly client: InkadeClient;
  readonly spaces: readonly Space[];
  readonly item: WorkspaceTaskItem;
  readonly noteMarkdown: string;
  readonly t: SharedI18nTranslateFn;
  readonly createArticle?: (input: {
    readonly spaceId: SpaceId;
    readonly kind: "article";
    readonly title: string;
    readonly contentMarkdown: string;
  }) => Promise<DocumentRecord>;
  readonly updateTaskNote?: (item: WorkspaceTaskItem, noteMarkdown: string) => Promise<void>;
}): Promise<NoteConversionResult> {
  const { client, spaces, item, noteMarkdown, t, createArticle, updateTaskNote } = options;
  const trimmedNote = noteMarkdown.trim();
  if (!trimmedNote) throw new Error(t("validation.required"));

  const targetSpaceId = resolveDefaultWritableSpaceId(
    spaces,
    undefined,
    item.document.dailyDate ? undefined : item.document.spaceId,
  );
  const rawTitle = (
    item.node.contentText ||
    item.node.contentMarkdown ||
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
  const wikilinkSnippet = formatDocumentWikilinkTarget(article, untitled);
  if (updateTaskNote) {
    await updateTaskNote(item, wikilinkSnippet);
  } else {
    await client.tasks.update(item.taskId ?? item.node.id, { noteMarkdown: wikilinkSnippet });
  }
  return { article, nextNote: wikilinkSnippet, beforeNote: noteMarkdown, wikilinkSnippet, item };
}

export async function undoTaskNoteConversion(options: {
  readonly client: InkadeClient;
  readonly result: NoteConversionResult;
  readonly updateTaskNote?: (item: WorkspaceTaskItem, noteMarkdown: string) => Promise<void>;
  readonly trashArticle?: (documentId: DocumentId) => Promise<void>;
}): Promise<void> {
  const { client, result, updateTaskNote, trashArticle } = options;
  const { article, nextNote, beforeNote, wikilinkSnippet, item } = result;
  const targetId = item.taskId ?? item.node.id;
  const liveNodes = await client.outlineNodes.list(item.document.id).catch(() => []);
  const liveNode = liveNodes.find((n) => n.id === item.node.id);
  const currentNote = liveNode?.noteMarkdown ?? nextNote;
  const revertedNote =
    currentNote === nextNote
      ? beforeNote
      : currentNote.replace(wikilinkSnippet, beforeNote).trim();
  if (updateTaskNote) {
    await updateTaskNote(item, revertedNote);
  } else {
    await client.tasks.update(targetId, { noteMarkdown: revertedNote });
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
