import { asDocumentId, asTaskId, type DocumentId, type DocumentRecord } from "@inkade/core";
import type { TaskEmbedSummary } from "@inkade/editor/core";
import {
  isOfflineOrNetworkFailure,
  useInkadeTasks,
  useInkadeWorkflowStates,
  useLocalFirstTaskMutations,
} from "@inkade/sdk/react";
import { useCallback, useMemo } from "react";
import {
  notifyAttachmentMetaReady,
  stageOfflineImageAttachment,
} from "../../lib/attachment-resolver.ts";
import type { useOptionalWebSyncContext } from "../sync/index.ts";
import type { DocumentDetailState } from "./useDocumentDetailState.ts";

export async function uploadDocumentAttachmentWithOfflineFallback(options: {
  readonly file: File;
  readonly targetDocId: string | null;
  readonly client: DocumentDetailState["client"];
  readonly offlineEngine: NonNullable<ReturnType<typeof useOptionalWebSyncContext>>["runtime"]["engine"] | null;
}): Promise<{ url: string; filename: string } | null> {
  const { file, targetDocId, client, offlineEngine } = options;
  if (!targetDocId) return null;
  const documentId = asDocumentId(targetDocId);
  const stageOffline = async (): Promise<{ url: string; filename: string } | null> => {
    if (!offlineEngine) return null;
    const staged = await stageOfflineImageAttachment(offlineEngine, { documentId, file });
    notifyAttachmentMetaReady(staged.attachmentId);
    return { url: staged.url, filename: staged.filename };
  };
  const isOffline =
    (offlineEngine !== null && offlineEngine.getState().online === false) ||
    (typeof navigator !== "undefined" && navigator.onLine === false);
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
  const tasksQuery = useInkadeTasks({ spaceId: doc.spaceId, includeCompleted: true, limit: 200 });
  const statesQuery = useInkadeWorkflowStates();
  const localTasks = useLocalFirstTaskMutations();

  const stateById = useMemo(
    () => new Map((statesQuery.data ?? []).map((s) => [s.id, s])),
    [statesQuery.data],
  );
  const taskById = useMemo(
    () => new Map((tasksQuery.data ?? []).map((task) => [task.id, task])),
    [tasksQuery.data],
  );

  const resolveTask = useCallback(
    (taskId: string): TaskEmbedSummary | null => {
      const task = taskById.get(asTaskId(taskId));
      if (!task) return null;
      const wfState = stateById.get(task.statusId);
      return {
        ...task,
        completed: task.completedAt !== null || wfState?.category === "completed",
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

  const onOpenTask = useCallback(() => {
    navigation.openTasks();
  }, [navigation]);

  const onPromoteChecklistToTask = useCallback(
    async (title: string, context?: { readonly checked: boolean }) => {
      const doneStateId = context?.checked
        ? (statesQuery.data ?? []).find((s) => s.category === "completed")?.id
        : undefined;
      const promoted = await localTasks.promoteChecklistWithLink.mutateAsync({
        sourceDocumentId: doc.id,
        relationKind: "derived_from",
        input: {
          spaceId: doc.spaceId,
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
    [doc.id, doc.spaceId, localTasks.promoteChecklistWithLink, statesQuery.data],
  );

  const onQuickCreateTask = useCallback(
    async (input?: { readonly title?: string | undefined }) => {
      const title = input?.title?.trim() || t("common.untitled");
      const promoted = await localTasks.promoteChecklistWithLink.mutateAsync({
        sourceDocumentId: doc.id,
        relationKind: "embeds",
        input: {
          spaceId: doc.spaceId,
          title,
        },
      });
      return {
        id: promoted.task.id,
        title: promoted.task.title,
        display: "card" as const,
      };
    },
    [doc.id, doc.spaceId, localTasks.promoteChecklistWithLink, t],
  );

  return {
    resolveTask,
    onToggleTaskComplete,
    onOpenTask,
    onPromoteChecklistToTask,
    onQuickCreateTask,
  };
}
