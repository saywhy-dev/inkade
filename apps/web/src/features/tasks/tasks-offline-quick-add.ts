import {
  parseIsoToLocalCalendarDate,
  parseQuickTaskSyntax,
  type CreateTaskInput,
  type DocumentId,
  type OutlineBatchOperation,
  type OutlineNode,
  type OutlineNodeId,
} from "@inkade/core";
import { inkadeQueryKeys, type DailyOutlineResponse } from "@inkade/sdk";
import type { QueryClient } from "@tanstack/react-query";
import type { QuickAddTaskVariables } from "./hooks/useTaskLifecycleMutations.ts";

export interface OfflineQuickAddTarget {
  readonly documentId: DocumentId;
  readonly dailyDate?: string | undefined;
}

export interface OfflineQuickAddBatchResult {
  readonly nodes: readonly OutlineNode[];
  readonly tempIdMap: Readonly<Record<string, OutlineNodeId>>;
}

/**
 * Resolves the document a quick-added task should be created in while offline.
 *
 * Without a known document there is no safe local-first target (the server normally routes the task
 * to the day's daily outline or the space's task document), so the caller must surface the offline
 * limitation instead of inventing a destination.
 */
function resolveOfflineQuickAddTarget(params: {
  readonly queryClient: QueryClient;
  readonly documentId: DocumentId | undefined;
  readonly scheduledDate: string | null;
}): OfflineQuickAddTarget | null {
  const { queryClient, documentId, scheduledDate } = params;
  if (documentId) return { documentId };
  if (!scheduledDate) return null;
  const cachedDaily = queryClient.getQueryData<DailyOutlineResponse>(
    inkadeQueryKeys.dailyOutline(scheduledDate),
  );
  const dailyDocumentId = cachedDaily?.document.id;
  if (!dailyDocumentId) return null;
  return { documentId: dailyDocumentId, dailyDate: scheduledDate };
}

/**
 * Local-first counterpart of `tasks.create` for quick add: builds the same outline node the server
 * would create (quick syntax stripped, resolved schedule/priority) and enqueues it through the
 * offline outline batch so the task survives with no network.
 */
export async function createQuickAddTaskOffline(params: {
  readonly queryClient: QueryClient;
  readonly vars: QuickAddTaskVariables;
  readonly input: CreateTaskInput;
  readonly todayStr: string;
  readonly unavailableMessage: string;
  readonly createBatch: (batch: {
    readonly documentId: DocumentId;
    readonly dailyDate?: string | undefined;
    readonly operations: readonly OutlineBatchOperation[];
  }) => Promise<OfflineQuickAddBatchResult>;
}): Promise<{ readonly node: OutlineNode }> {
  const { queryClient, vars, input, todayStr, unavailableMessage, createBatch } = params;
  const scheduledDate = input.scheduledDate ?? null;
  const target = resolveOfflineQuickAddTarget({
    queryClient,
    documentId: vars.documentId,
    scheduledDate,
  });
  if (!target) throw new Error(unavailableMessage);

  const parsed = parseQuickTaskSyntax(vars.rawText, parseIsoToLocalCalendarDate(todayStr));
  const contentMarkdown = parsed.title.trim() || vars.rawText.trim();
  const scheduledSlot = input.scheduledSlot ?? parsed.scheduledSlot;
  const scheduledStartMin = input.scheduledStartMin ?? parsed.scheduledStartMin;
  const priority = input.priority ?? parsed.priority;
  const dueDate = input.dueDate ?? parsed.dueDate;
  const noteMarkdown = input.noteMarkdown?.trim();
  const tempId = `tmp_quick_add_${Date.now().toString(36)}`;
  const operation: OutlineBatchOperation = {
    op: "create",
    tempId,
    contentMarkdown,
    scheduledDate,
    ...(noteMarkdown ? { noteMarkdown } : {}),
    ...(scheduledSlot ? { scheduledSlot } : {}),
    ...(scheduledStartMin !== undefined ? { scheduledStartMin } : {}),
    ...(priority ? { priority } : {}),
    ...(dueDate !== undefined ? { dueDate } : {}),
  };

  const result = await createBatch({
    documentId: target.documentId,
    ...(target.dailyDate ? { dailyDate: target.dailyDate } : {}),
    operations: [operation],
  });
  const createdId = result.tempIdMap[tempId];
  const node =
    (createdId ? result.nodes.find((candidate) => candidate.id === createdId) : undefined) ??
    result.nodes.find((candidate) => candidate.contentMarkdown === contentMarkdown);
  if (!node) throw new Error(unavailableMessage);
  return { node };
}
