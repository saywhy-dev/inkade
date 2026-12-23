import { invalidateQueryKey } from "../../lib/query-invalidation.ts";
import { asDocumentId, asTaskId, DOCUMENT_KINDS, WORKFLOW_STATE_CATEGORIES, type DocumentId, type DocumentRecord, type TaskId, type TaskRecord, ENTITY_LINK_RELATION_KINDS } from "@inkade/core";
import type { TaskEmbedSummary } from "@inkade/editor/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  isOfflineOrNetworkFailure,
  useInkadeTasks,
  useInkadeWorkflowStates,
  useLocalFirstTaskMutations,
  useOptionalSyncEngine,
} from "@inkade/client-runtime";
import { useInkadeClient } from "@inkade/sdk/react";
import { useQueries, type QueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  notifyAttachmentMetaReady,
  stageOfflineImageAttachment,
} from "../../lib/attachment-resolver.ts";
import { readTaskReplicaFirst } from "../../lib/replica-read-helpers.ts";
import { isSyncOfflineNow } from "../shared/mutation-helpers.ts";
import type { useWebSyncActions } from "../sync/index.ts";
import type { DocumentDetailState } from "./useDocumentDetailState.ts";

export async function uploadDocumentAttachmentWithOfflineFallback(options: {
  readonly file: File;
  readonly targetDocId: string | null;
  readonly client: DocumentDetailState["client"];
  readonly offlineEngine: NonNullable<ReturnType<typeof useWebSyncActions>>["runtime"]["engine"] | null;
  readonly queryClient?: QueryClient | undefined;
}): Promise<{ url: string; filename: string } | null> {
  const { file, targetDocId, client, offlineEngine, queryClient } = options;
  if (!targetDocId) return null;
  const documentId = asDocumentId(targetDocId);
  const stageOffline = async (): Promise<{ url: string; filename: string } | null> => {
    if (!offlineEngine) return null;
    const staged = await stageOfflineImageAttachment(offlineEngine, { documentId, file });
    notifyAttachmentMetaReady(staged.attachmentId);
    if (queryClient) void invalidateQueryKey(queryClient, inkadeQueryKeys.attachmentsPrefix());
    return { url: staged.url, filename: staged.filename };
  };
  const isOffline = isSyncOfflineNow(offlineEngine);
  if (isOffline && offlineEngine) return stageOffline();
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const uploaded = await client.attachments.upload({
      documentId,
      filename: file.name,
      mimeType: file.type || "application/octet-stream",
      data: bytes,
    });
    notifyAttachmentMetaReady(uploaded.attachment.id);
    if (queryClient) void invalidateQueryKey(queryClient, inkadeQueryKeys.attachmentsPrefix());
    return { url: uploaded.downloadUrl, filename: uploaded.attachment.filename };
  } catch (err) {
    if (offlineEngine && isOfflineOrNetworkFailure(err, offlineEngine)) return stageOffline();
    throw err;
  }
}

export function resolveWikilinkTargetId(state: DocumentDetailState, targetSlugOrTitle: string): DocumentId | null {
  const cleanTitle = (targetSlugOrTitle.split("#")[0] ?? targetSlugOrTitle).trim().toLowerCase();
  if (!cleanTitle) return null;
  const match = state.workspaceDocs.find(
    (item) =>
      item.slug.toLowerCase() === cleanTitle ||
      item.title.trim().toLowerCase() === cleanTitle ||
      item.id.toLowerCase() === cleanTitle,
  );
  return match?.id ?? null;
}

export function useDocumentTaskEmbedHandlers(state: DocumentDetailState, doc: DocumentRecord) {
  const { t, navigation } = state;
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const tasksQuery = useInkadeTasks({ spaceId: doc.spaceId, includeCompleted: true, limit: 200 });
  const statesQuery = useInkadeWorkflowStates();
  const localTasks = useLocalFirstTaskMutations();
  const [requestedTaskIds, setRequestedTaskIds] = useState<readonly TaskId[]>([]);
  const requestedSetRef = useRef(new Set<TaskId>());

  const extraTaskQueries = useQueries({
    queries: requestedTaskIds.map((taskId) => ({
      queryKey: inkadeQueryKeys.task(taskId),
      queryFn: async (): Promise<TaskRecord | null> => {
        try {
          return await readTaskReplicaFirst({ client, taskId, syncCtx });
        } catch {
          return null;
        }
      },
      staleTime: 30_000,
    })),
  });

  const stateById = useMemo(
    () => new Map((statesQuery.data ?? []).map((s) => [s.id, s])),
    [statesQuery.data],
  );
  const taskById = useMemo(() => {
    const map = new Map((tasksQuery.data ?? []).map((task) => [task.id, task]));
    for (const q of extraTaskQueries) {
      if (q.data) map.set(q.data.id, q.data);
    }
    return map;
  }, [extraTaskQueries, tasksQuery.data]);

  const resolveTask = useCallback(
    (taskId: string): TaskEmbedSummary | null => {
      const typedId = asTaskId(taskId);
      const task = taskById.get(typedId);
      if (!task) {
        if (!requestedSetRef.current.has(typedId)) {
          requestedSetRef.current.add(typedId);
          queueMicrotask(() => {
            setRequestedTaskIds((prev) => (prev.includes(typedId) ? prev : [...prev, typedId]));
          });
        }
        return null;
      }
      const wfState = stateById.get(task.statusId);
      return {
        ...task,
        completed: task.completedAt !== null || wfState?.category === WORKFLOW_STATE_CATEGORIES.byKey.Completed,
        statusName: wfState?.name,
        statusCategory: wfState?.category,
        statusColor: wfState?.color,
      };
    },
    [stateById, taskById],
  );

  const onToggleTaskComplete = useCallback(
    async (taskId: string, nextCompleted: boolean) => {
      const existing = taskById.get(asTaskId(taskId));
      await localTasks.complete.mutateAsync({
        taskId: asTaskId(taskId),
        completed: nextCompleted,
        ...(existing ? { baseVersion: existing.version } : {}),
      });
    },
    [localTasks.complete, taskById],
  );

  const onOpenTask = useCallback(
    (taskId: string) => {
      navigation.openTasks({ taskId: asTaskId(taskId) });
    },
    [navigation],
  );

  const onPromoteChecklistToTask = useCallback(
    async (title: string, context?: { readonly checked: boolean }) => {
      const targetDoc = state.documentId
        ? doc
        : await state.draft.ensureMaterializedDoc({ kind: doc.kind === DOCUMENT_KINDS.byKey.Outline ? "outline" : "article" });
      if (!targetDoc) throw new Error(t("document.createDocFailed"));
      const doneStateId = context?.checked
        ? (statesQuery.data ?? []).find((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Completed)?.id
        : undefined;
      const promoted = await localTasks.promoteChecklistWithLink.mutateAsync({
        sourceDocumentId: targetDoc.id,
        sourceSpaceId: targetDoc.spaceId,
        relationKind: ENTITY_LINK_RELATION_KINDS.byKey.DerivedFrom,
        fallbackTitle: t("common.untitled"),
        input: {
          spaceId: targetDoc.spaceId,
          title,
          ...(doneStateId ? { statusId: doneStateId } : {}),
        },
      });
      return {
        id: promoted.task.id,
        title: promoted.task.title,
        display: "card" as const,
      };
    },
    [doc, localTasks.promoteChecklistWithLink, state.documentId, state.draft, statesQuery.data, t],
  );

  const onQuickCreateTask = useCallback(
    async (input?: { readonly title?: string | undefined }) => {
      const targetDoc = state.documentId
        ? doc
        : await state.draft.ensureMaterializedDoc({ kind: doc.kind === DOCUMENT_KINDS.byKey.Outline ? "outline" : "article" });
      if (!targetDoc) throw new Error(t("document.createDocFailed"));
      const title = input?.title?.trim() || t("common.untitled");
      const promoted = await localTasks.promoteChecklistWithLink.mutateAsync({
        sourceDocumentId: targetDoc.id,
        sourceSpaceId: targetDoc.spaceId,
        relationKind: ENTITY_LINK_RELATION_KINDS.byKey.Embeds,
        fallbackTitle: t("common.untitled"),
        input: {
          spaceId: targetDoc.spaceId,
          title,
        },
      });
      return {
        id: promoted.task.id,
        title: promoted.task.title,
        display: "card" as const,
      };
    },
    [doc, localTasks.promoteChecklistWithLink, state.documentId, state.draft, t],
  );

  return {
    resolveTask,
    onToggleTaskComplete,
    onOpenTask,
    onPromoteChecklistToTask,
    onQuickCreateTask,
  };
}
