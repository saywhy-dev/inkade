import {
  isPlainRecord,
  type DocumentId,
  type OutlineNode,
  type OutlineNodeId,
  type PaginatedTaskListResponse,
  type SyncOutlineBatchOperation,
  type TaskTargetId,
  type UpdateTaskInput,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { inkadeInvalidations, inkadeQueryKeys } from "@inkade/sdk";
import {
  isOfflineOrNetworkFailure,
  type LocalFirstMarkdownTaskPatchInput,
} from "@inkade/sdk/react";
import type { SyncEngine } from "@inkade/sync-engine";
import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { isMarkdownTaskItem } from "../shared/task-presenters.ts";

export function isTasksSyncOfflineNow(engine: SyncEngine | null | undefined): boolean {
  return (
    Boolean(engine && engine.getState().online === false) ||
    (typeof navigator !== "undefined" && navigator.onLine === false)
  );
}

export async function runTaskMutationOnlineWithLocalFirstFallback<T>(options: {
  readonly engine: SyncEngine | null | undefined;
  readonly runOnline: () => Promise<T>;
  readonly runLocalFirst: () => Promise<T>;
}): Promise<T> {
  const { engine, runOnline, runLocalFirst } = options;
  if (engine && isTasksSyncOfflineNow(engine)) {
    return runLocalFirst();
  }
  try {
    return await runOnline();
  } catch (err) {
    if (engine && isOfflineOrNetworkFailure(err, engine)) {
      return runLocalFirst();
    }
    throw err;
  }
}

export function isMarkdownTaskNodeOrItem(
  node: Pick<OutlineNode, "id">,
  item?: WorkspaceTaskItem | null,
): boolean {
  if (item) return isMarkdownTaskItem(item);
  return !node.id.startsWith("nod_");
}

export function buildMarkdownTaskSelector(
  node: Pick<OutlineNode, "id" | "documentId" | "contentMarkdown" | "contentText">,
  item?: WorkspaceTaskItem | null,
): LocalFirstMarkdownTaskPatchInput["selector"] {
  const title = (node.contentMarkdown || node.contentText).trim();
  const rawId = item?.taskId ?? node.id;
  const syntheticPrefix = `tsk_${node.documentId}_`;
  const inferredBlockKey = rawId.startsWith(syntheticPrefix)
    ? rawId.slice(syntheticPrefix.length)
    : rawId;
  const blockKey = item?.blockKey ?? inferredBlockKey;
  return {
    blockKey,
    title,
    ...(typeof item?.lineIndex === "number" ? { lineIndex: item.lineIndex } : {}),
  };
}

export function resolveTaskTargetId(
  node: Pick<OutlineNode, "id">,
  item?: WorkspaceTaskItem | null,
): TaskTargetId {
  return item?.taskId ?? node.id;
}

export function buildOutlineNodeUpdateOp(
  nodeId: OutlineNodeId,
  patch: UpdateTaskInput,
): Extract<SyncOutlineBatchOperation, { readonly op: "update" }> {
  const checkedVal = patch.checked ?? patch.completed;
  const contentMarkdown = patch.contentMarkdown ?? patch.title;
  return {
    op: "update",
    nodeId,
    ...(contentMarkdown !== undefined ? { contentMarkdown } : {}),
    ...(patch.noteMarkdown !== undefined ? { noteMarkdown: patch.noteMarkdown } : {}),
    ...(checkedVal !== undefined ? { checked: checkedVal } : {}),
    ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
    ...(patch.scheduledDate !== undefined ? { scheduledDate: patch.scheduledDate } : {}),
    ...(patch.scheduledSlot !== undefined ? { scheduledSlot: patch.scheduledSlot } : {}),
    ...(patch.scheduledStartMin !== undefined ? { scheduledStartMin: patch.scheduledStartMin } : {}),
    ...(patch.dueDate !== undefined ? { dueDate: patch.dueDate } : {}),
    ...(patch.durationMin !== undefined ? { durationMin: patch.durationMin } : {}),
    ...(patch.recurrenceRule !== undefined ? { recurrenceRule: patch.recurrenceRule } : {}),
  };
}

export function applyTaskPatchToNode(node: OutlineNode, patch: UpdateTaskInput): OutlineNode {
  const nextChecked = patch.checked ?? patch.completed;
  const nextContent = patch.contentMarkdown ?? patch.title;
  const nowIso = new Date().toISOString();
  return {
    ...node,
    ...(nextContent !== undefined ? { contentMarkdown: nextContent, contentText: nextContent } : {}),
    ...(patch.noteMarkdown !== undefined ? { noteMarkdown: patch.noteMarkdown } : {}),
    ...(nextChecked !== undefined
      ? { checked: nextChecked, completedAt: nextChecked ? nowIso : null }
      : {}),
    ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
    ...(patch.scheduledDate !== undefined ? { scheduledDate: patch.scheduledDate } : {}),
    ...(patch.scheduledSlot !== undefined ? { scheduledSlot: patch.scheduledSlot } : {}),
    ...(patch.scheduledStartMin !== undefined ? { scheduledStartMin: patch.scheduledStartMin } : {}),
    ...(patch.dueDate !== undefined ? { dueDate: patch.dueDate } : {}),
    ...(patch.durationMin !== undefined ? { durationMin: patch.durationMin } : {}),
    ...(patch.recurrenceRule !== undefined ? { recurrenceRule: patch.recurrenceRule } : {}),
    updatedAt: nowIso,
  };
}

function isInfiniteTaskPagesData(
  value: unknown,
): value is InfiniteData<PaginatedTaskListResponse, number> {
  return (
    isPlainRecord(value) &&
    Array.isArray(value.pages) &&
    value.pages.every((p) => isPlainRecord(p) && Array.isArray(p.tasks))
  );
}

export function findTaskItemInQueryCache(
  queryClient: QueryClient,
  targetId: TaskTargetId,
): WorkspaceTaskItem | null {
  const entries = queryClient.getQueriesData<unknown>({
    queryKey: inkadeQueryKeys.tasksPrefix(),
  });
  for (const [, data] of entries) {
    const list: readonly WorkspaceTaskItem[] = Array.isArray(data)
      ? (data as readonly WorkspaceTaskItem[])
      : isInfiniteTaskPagesData(data)
        ? data.pages.flatMap((page) => page.tasks)
        : [];
    const match = list.find((item) => item.node.id === targetId || item.taskId === targetId);
    if (match) return match;
  }
  return null;
}

export function findSubtaskOwnerInQueryCache(
  queryClient: QueryClient,
  subtaskId: OutlineNodeId,
): WorkspaceTaskItem | null {
  const entries = queryClient.getQueriesData<unknown>({
    queryKey: inkadeQueryKeys.tasksPrefix(),
  });
  for (const [, data] of entries) {
    const list: readonly WorkspaceTaskItem[] = Array.isArray(data)
      ? (data as readonly WorkspaceTaskItem[])
      : isInfiniteTaskPagesData(data)
        ? data.pages.flatMap((page) => page.tasks)
        : [];
    const match = list.find((item) => item.subtasks?.some((sub) => sub.id === subtaskId));
    if (match) return match;
  }
  return null;
}

function isWorkspaceTaskList(value: unknown): value is readonly WorkspaceTaskItem[] {
  return Array.isArray(value);
}

export function patchTasksQueryCaches(
  queryClient: QueryClient,
  updater: (item: WorkspaceTaskItem) => WorkspaceTaskItem | null,
): void {
  const transformList = (items: readonly WorkspaceTaskItem[]): WorkspaceTaskItem[] => {
    const next: WorkspaceTaskItem[] = [];
    for (const item of items) {
      const updated = updater(item);
      if (updated !== null) next.push(updated);
    }
    return next;
  };

  queryClient.setQueriesData<unknown>(
    { queryKey: inkadeQueryKeys.tasksPrefix() },
    (prev: unknown): unknown => {
      if (isWorkspaceTaskList(prev)) {
        return transformList(prev);
      }
      if (isInfiniteTaskPagesData(prev)) {
        return {
          ...prev,
          pages: prev.pages.map((page) => ({
            ...page,
            tasks: transformList(page.tasks),
          })),
        };
      }
      return prev;
    },
  );
}

export function invalidateAllTaskDomainCaches(
  queryClient: QueryClient,
  extraDocumentId?: DocumentId,
): readonly unknown[] {
  return [
    ...inkadeInvalidations.taskChanged(queryClient),
    ...inkadeInvalidations.outlineChanged(queryClient, extraDocumentId),
    queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() }),
  ];
}
