import type { AuditBatchId, DocumentId, DocumentRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeMutation } from "@inkade/client-runtime";
import { inkadeNotifier } from "../../shell/notifier.ts";
import { DOCUMENT_KINDS } from "@inkade/core";

export interface HistoryWritebackOptions {
  readonly documentId: DocumentId | null;
  readonly doc: DocumentRecord | null;
  /** Return to the updated document once a write-back has been committed. */
  readonly onWritebackSuccess?: (() => void) | undefined;
}

/**
 * Dual-engine write-back. Article/Clip write reconstructed Markdown through the normal update
 * mutation guarded by `expectedVersion`. Outline NEVER writes Markdown back — it can only restore
 * a whole node snapshot via the server's revision-restore endpoint.
 */
export function useHistoryReviewMutations({ documentId, doc, onWritebackSuccess }: HistoryWritebackOptions) {
  const { t } = useInkadeTranslation();

  const applyMarkdownMutation = useInkadeMutation<
    DocumentRecord,
    { readonly markdown: string; readonly expectedVersion: number; readonly changeSummary?: string | undefined }
  >(
    {
      mutationFn: (sdk, vars) => {
        if (!documentId) return Promise.reject(new Error("Missing documentId"));
        return sdk.documents.update(documentId, {
          contentMarkdown: vars.markdown,
          expectedVersion: vars.expectedVersion,
          changeSummary: vars.changeSummary ?? null,
        });
      },
      onSuccessInvalidate: ({ data, queryClient }) => [
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.document(data.id) }),
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.revisions(data.id) }),
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() }),
      ],
    },
    {
      onSuccess: () => {
        inkadeNotifier.success(t("document.reviewApplySuccess"));
        onWritebackSuccess?.();
      },
      onError: (err) => inkadeNotifier.error(t("document.actionFailed"), err),
    },
  );

  const restoreRevisionMutation = useInkadeMutation<DocumentRecord, number>(
    {
      mutationFn: (sdk, version) => {
        if (!documentId) return Promise.reject(new Error("Missing documentId"));
        return sdk.documents.restoreRevision(documentId, version);
      },
      onSuccessInvalidate: ({ data, queryClient }) => [
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.document(data.id) }),
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.revisions(data.id) }),
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.outlineNodes(data.id) }),
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() }),
      ],
    },
    {
      onSuccess: (restored) => {
        inkadeNotifier.success(
          t("inspector.restoredToVersion", { version: restored.version }),
          t("inspector.restoredSnapshotDesc"),
        );
        onWritebackSuccess?.();
      },
      onError: (err) => inkadeNotifier.error(t("inspector.restoreRevisionFailed"), err),
    },
  );

  const rollbackBatchMutation = useInkadeMutation<unknown, AuditBatchId>(
    {
      mutationFn: (sdk, batchId) => sdk.auditLogs.rollbackBatch(batchId),
      onSuccessInvalidate: ({ queryClient }) => [
        ...(documentId
          ? [
              queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.document(documentId) }),
              queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.revisions(documentId) }),
            ]
          : []),
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.auditBatchesPrefix() }),
      ],
    },
    { onError: (err) => inkadeNotifier.error(t("inbox.undoBatchFailed"), err) },
  );

  return {
    doc,
    canWriteMarkdown: doc ? doc.kind !== DOCUMENT_KINDS.byKey.Outline : false,
    applyMarkdownMutation,
    restoreRevisionMutation,
    rollbackBatchMutation,
  };
}
