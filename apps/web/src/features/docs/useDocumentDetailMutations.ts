import {
  DEFAULT_SPACE_SLUGS,
  asSpaceId,
  type AuditBatchId,
  type BatchRollbackConflict,
  type DocumentId,
  type DocumentRecord,
  type HighlightId,
  type OutlineBatchOperation,
  type ReaderTypographyPrefs,
  type SelectionAnchor,
  type Space,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useAppNavigation } from "../shell/navigation.ts";
import { inkadeNotifier, notifyBatchRollbackOutcome } from "../shell/notifier.ts";
import {
  exportDocumentAsDocx,
  exportDocumentAsHtml,
  exportDocumentAsMarkdown,
  printDocumentAsPdf,
} from "./document-export-actions.ts";
import { useDocumentHighlightMutations } from "./useDocumentHighlightMutations.ts";
import { type DocumentDraftMetaPatch, useDocumentMetaMutations } from "./useDocumentMetaMutations.ts";
import {
  type DocumentConflictState,
  useDocumentSaveAndOutlineMutations,
} from "./useDocumentSaveAndOutlineMutations.ts";

export type { DocumentConflictState };

export interface UseDocumentDetailMutationsOptions {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly documentId?: DocumentId | undefined;
  readonly doc: DocumentRecord | null;
  readonly ensureMaterializedDoc?:
    | ((overrides?: {
        readonly kind?: "article" | "outline" | undefined;
        readonly title?: string | undefined;
        readonly contentMarkdown?: string | undefined;
      }) => Promise<DocumentRecord | null>)
    | undefined;
  readonly onUpdateDraftMeta?:
    | ((patch: DocumentDraftMetaPatch & { readonly title?: string | undefined }) => void)
    | undefined;
  readonly onOutlineDraftSnapshot?:
    | ((operations: readonly OutlineBatchOperation[]) => void)
    | undefined;
  readonly onKeepaliveCreateDraft?: ((title: string) => void) | undefined;
  readonly today: string;
  readonly spaces: readonly Space[];
  readonly splitDocId: DocumentId | null;
  readonly effectiveTheme: "light" | "dark";
  readonly typographyPrefs: ReaderTypographyPrefs;
  readonly latestDraftRef: React.MutableRefObject<string>;
  readonly primaryContentRef: React.RefObject<HTMLDivElement | null>;
  readonly setConflict: React.Dispatch<React.SetStateAction<DocumentConflictState | null>>;
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setAutosaveStatus: React.Dispatch<
    React.SetStateAction<"idle" | "saving" | "saved" | "unsaved">
  >;
  readonly setShowAgentDiff: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setReviewMode?: React.Dispatch<React.SetStateAction<"inline" | "diff">> | undefined;
  readonly onBatchRevisionReady?: ((input: {
    readonly updatedDocument: DocumentRecord;
    readonly matchedHighlightIds: readonly HighlightId[];
  }) => void) | undefined;
  readonly onSaveSuccess?: ((updated: DocumentRecord) => void) | undefined;
  readonly setUndoBatchConflict: React.Dispatch<
    React.SetStateAction<{
      readonly batchId: AuditBatchId;
      readonly conflicts: readonly BatchRollbackConflict[];
    } | null>
  >;
}

export function useDocumentDetailMutations({
  t,
  documentId,
  doc,
  ensureMaterializedDoc,
  onUpdateDraftMeta,
  onOutlineDraftSnapshot,
  onKeepaliveCreateDraft,
  today,
  spaces,
  splitDocId,
  effectiveTheme,
  typographyPrefs,
  latestDraftRef,
  primaryContentRef,
  setConflict,
  setIsDirty,
  setAutosaveStatus,
  setShowAgentDiff,
  setReviewMode,
  onBatchRevisionReady,
  onSaveSuccess,
  setUndoBatchConflict,
}: UseDocumentDetailMutationsOptions) {
  const client = useInkadeClient();
  const navigation = useAppNavigation();
  const queryClient = useQueryClient();

  const metaMutations = useDocumentMetaMutations({ t, documentId, onUpdateDraftMeta });
  const highlightMutations = useDocumentHighlightMutations({
    t, documentId, setShowAgentDiff, setReviewMode, onBatchRevisionReady,
  });
  const saveAndOutline = useDocumentSaveAndOutlineMutations({
    t, documentId, doc, splitDocId, ensureMaterializedDoc, onUpdateDraftMeta,
    onOutlineDraftSnapshot, onKeepaliveCreateDraft, latestDraftRef,
    setConflict, setIsDirty, setAutosaveStatus, onSaveSuccess,
  });

  const pinMutation = useMutation({
    mutationFn: async (pinned: boolean) => {
      const targetDocId = documentId ?? (await ensureMaterializedDoc?.())?.id;
      if (!targetDocId) throw new Error("Draft not created");
      return client.documents.update(targetDocId, { pinned });
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() });
      inkadeNotifier.success(updated.pinned ? t("document.pinnedToast") : t("document.unpinnedToast"));
    },
    onError: (err) => inkadeNotifier.error(t("document.pinFailed"), err),
  });

  const syncAgentReadCache = (updated: DocumentRecord): void => {
    queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
    void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() });
    void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
  };

  const silentMarkReadMutation = useMutation({
    mutationFn: () => {
      if (!documentId) return Promise.reject(new Error("Missing documentId"));
      return client.documents.markAgentUpdateRead(documentId);
    },
    onSuccess: syncAgentReadCache,
  });

  const markAgentReadMutation = useMutation({
    mutationFn: () => {
      if (!documentId) return Promise.reject(new Error("Missing documentId"));
      return client.documents.markAgentUpdateRead(documentId);
    },
    onSuccess: (updated) => {
      syncAgentReadCache(updated);
      setShowAgentDiff(false);
      inkadeNotifier.success(t("document.markedAgentRead"));
    },
    onError: (err) => inkadeNotifier.error(t("document.actionFailed"), err),
  });

  const undoBatchMutation = useMutation({
    mutationFn: (vars: { readonly batchId: AuditBatchId; readonly force?: boolean | undefined }) =>
      client.auditLogs.rollbackBatch(vars.batchId, vars.force ? { force: true } : undefined),
    onSuccess: (result, vars) => {
      if (result.conflicts.length > 0 && !vars.force) {
        setUndoBatchConflict({ batchId: vars.batchId, conflicts: result.conflicts });
        return;
      }
      setUndoBatchConflict(null);
      if (result.rolledBackCount > 0 || result.conflicts.length === 0) setShowAgentDiff(false);
      if (documentId) {
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.document(documentId) });
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.revisions(documentId) });
      }
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.auditBatchesPrefix() });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
      notifyBatchRollbackOutcome(result, t, "inbox.undoBatchSuccess");
    },
    onError: (err) => inkadeNotifier.error(t("inbox.undoBatchFailed"), err),
  });

  const createMissingDocMutation = useMutation({
    mutationFn: (title: string) => {
      const researchSpace = spaces.find((s) => s.slug === DEFAULT_SPACE_SLUGS.research) ?? spaces[0];
      return client.documents.create({
        spaceId: doc?.spaceId ?? researchSpace?.id ?? asSpaceId("spc_research"),
        kind: "article",
        title,
        contentMarkdown: `# ${title}\n\n`,
      });
    },
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
      inkadeNotifier.success(t("document.createdFromWikilink", { title: created.title }));
      navigation.openDocument(created.id);
    },
    onError: (err) => inkadeNotifier.error(t("document.createDocFailed"), err),
  });

  const handleExcerptToDaily = async (_anchor: SelectionAnchor, markdownQuote: string): Promise<void> => {
    try {
      const daily = await client.documents.getDaily(today);
      await client.outlineNodes.create({ documentId: daily.document.id, parentNodeId: null, contentMarkdown: markdownQuote });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(today) });
      inkadeNotifier.success(t("document.excerptedToDaily"), today);
    } catch (err) {
      inkadeNotifier.error(t("document.excerptFailed"), err);
    }
  };

  return {
    ...metaMutations,
    ...highlightMutations,
    ...saveAndOutline,
    pinMutation,
    silentMarkReadMutation,
    markAgentReadMutation,
    undoBatchMutation,
    createMissingDocMutation,
    handleExcerptToDaily,
    handleExportMd: () => exportDocumentAsMarkdown(client, doc, t),
    handleExportHtml: () =>
      exportDocumentAsHtml({ client, doc, container: primaryContentRef.current, effectiveTheme, typographyPrefs, t }),
    handleExportDocx: () => exportDocumentAsDocx(client, doc, t),
    handlePrintPdf: printDocumentAsPdf,
  };
}
