import type { AuditBatchId, DocumentId, DocumentRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeMutation,
  useLocalFirstPatchDocumentMeta,
  useLocalFirstSaveDocumentContent,
  useLocalFirstTrashRestoreDocument,
  useOptionalSyncEngine,
} from "@inkade/client-runtime";
import { useCallback } from "react";
import { inkadeNotifier, notifyBatchRollbackOutcome } from "../shell/notifier.ts";
import type { UnifiedInboxEntry } from "./inbox-engine.ts";
import { notifyWithUndo, useBoundItemMutation, useDocIdWrapMutation } from "./inbox-mutation-helpers.ts";
import type { InboxTriageMutationsOptions, TriageHelpers } from "./useInboxTriageMutations.ts";
import { SYNC_LIFECYCLE_TRANSITIONS } from "@inkade/core";

type UndoBatchVars = {
  readonly batchId: AuditBatchId;
  readonly force?: boolean | undefined;
  readonly itemId?: string | undefined;
  readonly docId?: DocumentId | undefined;
};

function resolveDigestBatchTarget(
  selectedItem: UnifiedInboxEntry | null,
  lists: readonly (readonly UnifiedInboxEntry[])[],
  v: UndoBatchVars,
): UndoBatchVars {
  if (selectedItem?.kind === "digest" && selectedItem.batchId === v.batchId) {
    return { ...v, itemId: v.itemId ?? selectedItem.id, docId: v.docId ?? selectedItem.doc.id };
  }
  for (const list of lists) {
    const match = list.find((e) => e.kind === "digest" && e.batchId === v.batchId);
    if (match?.kind === "digest") {
      return { ...v, itemId: v.itemId ?? match.id, docId: v.docId ?? match.doc.id };
    }
  }
  return v;
}

function useInboxQuickEditAndNoteMutations(helpers: TriageHelpers) {
  const { t } = useInkadeTranslation();
  const syncCtx = useOptionalSyncEngine();
  const patchDocMeta = useLocalFirstPatchDocumentMeta();
  const saveDocContent = useLocalFirstSaveDocumentContent();

  const saveQuickEditMutation = useInkadeMutation<
    { readonly id: DocumentId },
    { readonly doc: DocumentRecord; readonly title: string; readonly contentMarkdown: string }
  >(
    {
      mutationFn: async (client, v) => {
        if (syncCtx?.engine) {
          if (v.title !== v.doc.title) {
            await patchDocMeta.mutateAsync({
              documentId: v.doc.id,
              title: v.title,
              expectedVersion: v.doc.version,
            });
          }
          await saveDocContent.mutateAsync({
            documentId: v.doc.id,
            contentMarkdown: v.contentMarkdown,
            baseVersion: v.doc.version,
            immediate: true,
          });
          return { id: v.doc.id };
        }
        return client.documents.update(v.doc.id, {
          title: v.title,
          contentMarkdown: v.contentMarkdown,
          expectedVersion: v.doc.version,
        });
      },
    },
    {
      networkMode: "always",
      onSuccess: (updated) => {
        if (!syncCtx?.engine) helpers.invalidateAllTriageQueries(updated.id);
        inkadeNotifier.success(t("inbox.quickEditSavedToast"));
      },
      onError: (err) => inkadeNotifier.error(t("inbox.quickEditFailed"), err),
    },
  );

  const saveTriageNoteMutation = useInkadeMutation<
    { readonly id: DocumentId },
    {
      readonly docId: DocumentId;
      readonly noteMarkdown: string | null;
      readonly expectedVersion?: number | undefined;
    }
  >(
    {
      mutationFn: async (_client, v) => {
        await patchDocMeta.mutateAsync({
          documentId: v.docId,
          triagePatch: { noteMarkdown: v.noteMarkdown },
          ...(v.expectedVersion !== undefined ? { expectedVersion: v.expectedVersion } : {}),
        });
        return { id: v.docId };
      },
    },
    {
      networkMode: "always",
      onSuccess: (updated) => {
        if (!syncCtx?.engine) helpers.invalidateAllTriageQueries(updated.id);
        inkadeNotifier.success(t("inbox.triageNoteSavedToast"));
      },
      onError: (err) => inkadeNotifier.error(t("inbox.triageNoteFailed"), err),
    },
  );

  return { saveQuickEditMutation, saveTriageNoteMutation };
}

export function useInboxReviewAndBatchMutations(
  ctx: InboxTriageMutationsOptions,
  helpers: TriageHelpers,
) {
  const { t } = useInkadeTranslation();
  const syncCtx = useOptionalSyncEngine();
  const trashRestore = useLocalFirstTrashRestoreDocument();
  const { advanceSelectionIfActive, animateTriageExit, invalidateAllTriageQueries, resolveDocItemId, setSelectedItemId } = helpers;

  const trashBase = useInkadeMutation<
    { readonly id: DocumentId; readonly title: string },
    { readonly docId: DocumentId; readonly itemId: string }
  >(
    {
      mutationFn: async (_client, v) => {
        const res = await trashRestore.mutateAsync({ documentId: v.docId, action: SYNC_LIFECYCLE_TRANSITIONS.byKey.Trash });
        return { id: res.document?.id ?? v.docId, title: res.document?.title ?? "" };
      },
    },
    {
      networkMode: "always",
      onSuccess: (trashed, v) => {
        advanceSelectionIfActive(v.itemId);
        animateTriageExit(v.itemId, trashed.id, { skipInvalidate: Boolean(syncCtx?.engine) });
        notifyWithUndo(t("inbox.removedClip", { title: trashed.title }), async () => {
          await trashRestore.mutateAsync({ documentId: trashed.id, action: SYNC_LIFECYCLE_TRANSITIONS.byKey.Restore });
          if (!syncCtx?.engine) invalidateAllTriageQueries(trashed.id);
          setSelectedItemId(v.itemId);
          inkadeNotifier.success(t("inbox.restoredClip"), trashed.title);
        });
      },
      onError: (err) => inkadeNotifier.error(t("inbox.trashFailed"), err),
    },
  );
  const trashMutation = useDocIdWrapMutation(trashBase, "clip", resolveDocItemId);

  const applyReviewBase = useInkadeMutation<
    DocumentRecord,
    { readonly doc: DocumentRecord; readonly resolvedMarkdown: string; readonly itemId: string }
  >(
    {
      mutationFn: (client, v) =>
        v.resolvedMarkdown !== v.doc.contentMarkdown
          ? client.documents.update(v.doc.id, {
              contentMarkdown: v.resolvedMarkdown,
              unreadAgentUpdate: false,
              expectedVersion: v.doc.version,
              changeSummary: t("reviewCenter.reviewAppliedToast"),
            })
          : client.documents.markAgentUpdateRead(v.doc.id),
    },
    {
      onSuccess: (updated, v) => {
        advanceSelectionIfActive(v.itemId);
        invalidateAllTriageQueries(updated.id);
        inkadeNotifier.success(t("reviewCenter.reviewAppliedToast"));
      },
      onError: (err) => inkadeNotifier.error(t("reviewCenter.reviewApplyFailed"), err),
    },
  );
  const resolveApplyReview = useCallback(
    (v: { readonly doc: DocumentRecord; readonly resolvedMarkdown: string; readonly itemId?: string | undefined }) => ({
      ...v,
      itemId: v.itemId ?? resolveDocItemId(v.doc.id, "rev"),
    }),
    [resolveDocItemId],
  );
  const applyReviewMutation = useBoundItemMutation(applyReviewBase, resolveApplyReview);

  const markReadBase = useInkadeMutation<DocumentRecord, { readonly docId: DocumentId; readonly itemId: string }>(
    { mutationFn: (client, v) => client.documents.markAgentUpdateRead(v.docId) },
    {
      onSuccess: (updated, v) => {
        advanceSelectionIfActive(v.itemId);
        invalidateAllTriageQueries(updated.id);
        inkadeNotifier.success(t("reviewCenter.reviewMarkedReadToast"));
      },
      onError: (err) => inkadeNotifier.error(t("reviewCenter.reviewApplyFailed"), err),
    },
  );
  const markReadMutation = useDocIdWrapMutation(markReadBase, "rev", resolveDocItemId);

  const undoBatchBase = useInkadeMutation(
    {
      mutationFn: (client, v: UndoBatchVars) =>
        client.auditLogs.rollbackBatch(v.batchId, v.force ? { force: true } : undefined),
    },
    {
      onSuccess: (result, v) => {
        if (result.conflicts.length > 0 && !v.force) {
          ctx.setRollbackConflictPrompt({ batchId: v.batchId, conflicts: result.conflicts });
          return;
        }
        ctx.setRollbackConflictPrompt(null);
        if (v.itemId && (result.rolledBackCount > 0 || result.conflicts.length === 0)) {
          advanceSelectionIfActive(v.itemId);
        }
        invalidateAllTriageQueries(v.docId);
        notifyBatchRollbackOutcome(result, t, "inbox.undoBatchSuccess");
      },
      onError: (err) => inkadeNotifier.error(t("inbox.undoBatchFailed"), err),
    },
  );
  const { selectedItem, filteredItems, unifiedItems, snoozedItems } = ctx;
  const resolveUndoBatch = useCallback(
    (v: UndoBatchVars) => resolveDigestBatchTarget(selectedItem, [filteredItems, unifiedItems, snoozedItems], v),
    [filteredItems, selectedItem, snoozedItems, unifiedItems],
  );
  const undoBatchMutation = useBoundItemMutation(undoBatchBase, resolveUndoBatch);

  return {
    trashMutation,
    applyReviewMutation,
    markReadMutation,
    undoBatchMutation,
    ...useInboxQuickEditAndNoteMutations(helpers),
  };
}
