import {
  DEFAULT_SPACE_SLUGS,
  asSpaceId,
  type AuditBatchId,
  type BatchRollbackConflict,
  type BatchRollbackResult,
  type DocumentId,
  type DocumentRecord,
  type EntityCommentId,
  type OutlineBatchOperation,
  type ReaderTypographyPrefs,
  type SelectionAnchor,
  type Space,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, inkadeQueryKeys, type WhoAmIScopeResponse } from "@inkade/sdk";
import {
  useInkadeClient,
  useInkadeMutation,
  useLocalFirstCreateDocument,
  useLocalFirstPatchDocumentMeta,
  useOptionalSyncEngine,
  type DocumentMutationAckTracker,
} from "@inkade/sdk/react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type React from "react";
import { useAppNavigation } from "../shell/navigation.ts";
import { inkadeNotifier, notifyBatchRollbackOutcome } from "../shell/notifier.ts";
import {
  exportDocumentAsDocx,
  exportDocumentAsHtml,
  exportDocumentAsMarkdown,
  printDocumentAsPdf,
} from "./document-export-actions.ts";
import { createSubmissionDedupe } from "../../lib/submission-dedupe.ts";
import { runOnlineWithLocalFirstFallback } from "../shared/mutation-helpers.ts";
import {
  useDocumentHighlightMutations,
  type UseDocumentHighlightMutationsOptions,
} from "./useDocumentHighlightMutations.ts";
import { type DocumentDraftMetaPatch, useDocumentMetaMutations } from "./useDocumentMetaMutations.ts";
import type { ShareExpiryPreset } from "./inspector/helpers.ts";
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
  readonly shareExpiry?: ShareExpiryPreset | undefined;
  readonly deliveryReceipts?: UseDocumentHighlightMutationsOptions["deliveryReceipts"] | undefined;
  readonly setDeliveryReceipts?: UseDocumentHighlightMutationsOptions["setDeliveryReceipts"] | undefined;
  readonly onBatchRevisionReady?:
    | ((input: {
        readonly updatedDocument: DocumentRecord;
        readonly matchedCommentIds: readonly EntityCommentId[];
      }) => void)
    | undefined;
  readonly onSaveSuccess?: ((updated: DocumentRecord) => void) | undefined;
  readonly conflictRef?: React.MutableRefObject<DocumentConflictState | null> | undefined;
  readonly hasSyncConflictRef?: React.MutableRefObject<boolean> | undefined;
  readonly mutationAck?: DocumentMutationAckTracker | undefined;
  readonly setUndoBatchConflict: React.Dispatch<
    React.SetStateAction<{
      readonly batchId: AuditBatchId;
      readonly conflicts: readonly BatchRollbackConflict[];
    } | null>
  >;
}

function invalidateAgentReadCaches(queryClient: QueryClient, updated: DocumentRecord): readonly unknown[] {
  queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
  return inkadeInvalidations.documentChanged(queryClient, {
    documentId: updated.id,
    kind: updated.kind,
  });
}

function useDocumentAgentReviewMutations(
  options: Pick<
    UseDocumentDetailMutationsOptions,
    "t" | "documentId" | "setShowAgentDiff" | "setUndoBatchConflict"
  >,
) {
  const { t, documentId, setShowAgentDiff, setUndoBatchConflict } = options;

  const markAgentReadMutation = useInkadeMutation<DocumentRecord, void>(
    {
      mutationFn: (client) => {
        if (!documentId) return Promise.reject(new Error("Missing documentId"));
        return client.documents.markAgentUpdateRead(documentId);
      },
      onSuccessInvalidate: ({ data, queryClient }) => invalidateAgentReadCaches(queryClient, data),
    },
    {
      onSuccess: () => {
        setShowAgentDiff(false);
        inkadeNotifier.success(t("document.markedAgentRead"));
      },
      onError: (err) => inkadeNotifier.error(t("document.actionFailed"), err),
    },
  );

  const undoBatchMutation = useInkadeMutation<
    BatchRollbackResult,
    { readonly batchId: AuditBatchId; readonly force?: boolean | undefined }
  >(
    {
      mutationFn: (client, vars) =>
        client.auditLogs.rollbackBatch(vars.batchId, vars.force ? { force: true } : undefined),
      onSuccessInvalidate: ({ data: result, variables: vars, queryClient }) => {
        if (result.conflicts.length > 0 && !vars.force) return [];
        return [
          ...(documentId
            ? [
                queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.document(documentId) }),
                queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.revisions(documentId) }),
              ]
            : []),
          queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() }),
          queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.auditBatchesPrefix() }),
          queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() }),
        ];
      },
    },
    {
      onSuccess: (result, vars) => {
        if (result.conflicts.length > 0 && !vars.force) {
          setUndoBatchConflict({ batchId: vars.batchId, conflicts: result.conflicts });
          return;
        }
        setUndoBatchConflict(null);
        if (result.rolledBackCount > 0 || result.conflicts.length === 0) setShowAgentDiff(false);
        notifyBatchRollbackOutcome(result, t, "inbox.undoBatchSuccess");
      },
      onError: (err) => inkadeNotifier.error(t("inbox.undoBatchFailed"), err),
    },
  );

  return { markAgentReadMutation, undoBatchMutation };
}

function useDocumentPinAndCreateMutations(
  options: Pick<
    UseDocumentDetailMutationsOptions,
    "t" | "documentId" | "doc" | "ensureMaterializedDoc" | "spaces"
  >,
) {
  const { t, documentId, doc, ensureMaterializedDoc, spaces } = options;
  const syncCtx = useOptionalSyncEngine();
  const localPatchMeta = useLocalFirstPatchDocumentMeta();
  const localCreateDoc = useLocalFirstCreateDocument();
  const navigation = useAppNavigation();

  const pinMutation = useInkadeMutation<DocumentRecord | null, boolean>(
    {
      mutationFn: async (client, pinned) => {
        const targetDocId = documentId ?? (await ensureMaterializedDoc?.())?.id;
        if (!targetDocId) throw new Error("Draft not created");
        return runOnlineWithLocalFirstFallback<DocumentRecord | null>({
          engine: syncCtx?.engine,
          runOnline: () => client.documents.update(targetDocId, { pinned }),
          runLocalFirst: async () => (await localPatchMeta.mutateAsync({ documentId: targetDocId, pinned })).document,
        });
      },
      onSuccessInvalidate: ({ data: updated, queryClient }) => {
        if (!updated) return [];
        queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
        return inkadeInvalidations.documentChanged(queryClient, {
          documentId: updated.id,
          kind: updated.kind,
        });
      },
    },
    {
      networkMode: "always",
      onSuccess: (updated) => {
        if (updated) inkadeNotifier.success(updated.pinned ? t("document.pinnedToast") : t("document.unpinnedToast"));
      },
      onError: (err) => inkadeNotifier.error(t("document.pinFailed"), err),
    },
  );

  const createMissingDocMutation = useInkadeMutation<DocumentRecord, string>(
    {
      mutationFn: (client, title) => {
        const researchSpace = spaces.find((s) => s.slug === DEFAULT_SPACE_SLUGS.research) ?? spaces[0];
        const input = {
          spaceId: doc?.spaceId ?? researchSpace?.id ?? asSpaceId("spc_research"),
          kind: "article" as const,
          title,
          contentMarkdown: `# ${title}\n\n`,
        };
        return runOnlineWithLocalFirstFallback<DocumentRecord>({
          engine: syncCtx?.engine,
          runOnline: () => client.documents.create(input),
          runLocalFirst: async () => (await localCreateDoc.mutateAsync(input)).document,
        });
      },
      onSuccessInvalidate: ({ queryClient }) => [
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() }),
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() }),
      ],
    },
    {
      networkMode: "always",
      onSuccess: (created) => {
        inkadeNotifier.success(t("document.createdFromWikilink", { title: created.title }));
        navigation.openDocument(created.id);
      },
      onError: (err) => inkadeNotifier.error(t("document.createDocFailed"), err),
    },
  );

  return { pinMutation, createMissingDocMutation };
}

const documentDailyExcerptDedupe = createSubmissionDedupe({ cooldownMs: 3_000 });

export function useDocumentDetailMutations(options: UseDocumentDetailMutationsOptions) {
  const { t, documentId, doc, today, effectiveTheme, typographyPrefs, primaryContentRef } = options;
  const client = useInkadeClient();
  const queryClient = useQueryClient();

  const ensureMaterializedDoc = options.ensureMaterializedDoc;
  const metaMutations = useDocumentMetaMutations({
    t,
    documentId,
    ensureMaterializedDoc: ensureMaterializedDoc ? () => ensureMaterializedDoc() : undefined,
    onUpdateDraftMeta: options.onUpdateDraftMeta,
    shareExpiry: options.shareExpiry,
  });
  const commentMutations = useDocumentHighlightMutations({
    t,
    documentId,
    spaceId: doc?.spaceId,
    ensureMaterializedDoc: ensureMaterializedDoc ? () => ensureMaterializedDoc() : undefined,
    setShowAgentDiff: options.setShowAgentDiff,
    deliveryReceipts: options.deliveryReceipts,
    setDeliveryReceipts: options.setDeliveryReceipts,
    onBatchRevisionReady: options.onBatchRevisionReady,
  });
  const saveAndOutline = useDocumentSaveAndOutlineMutations(options);
  const reviewActions = useDocumentAgentReviewMutations(options);
  const pinAndCreate = useDocumentPinAndCreateMutations(options);

  const handleExcerptToDaily = async (_anchor: SelectionAnchor, markdownQuote: string): Promise<void> => {
    const workspaceId =
      queryClient.getQueryData<WhoAmIScopeResponse>(inkadeQueryKeys.whoami())?.workspaceId ??
      client.getConnectionConfig().baseUrl;
    const sourceDocumentId = documentId ?? doc?.id ?? "draft";
    const dedupeKey = `document-daily-excerpt:${workspaceId}:${sourceDocumentId}:${today}:${markdownQuote}`;
    try {
      const result = await documentDailyExcerptDedupe.run(dedupeKey, async () => {
        const daily = await client.documents.getDaily(today);
        await client.outlineNodes.create({
          documentId: daily.document.id,
          parentNodeId: null,
          contentMarkdown: markdownQuote,
        });
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(today) });
        return daily.document.id;
      });
      if (result.status === "duplicate") return;
      inkadeNotifier.success(t("document.excerptedToDaily"), today);
    } catch (err) {
      inkadeNotifier.error(t("document.excerptFailed"), err);
    }
  };

  return {
    ...metaMutations,
    ...commentMutations,
    ...saveAndOutline,
    ...reviewActions,
    ...pinAndCreate,
    handleExcerptToDaily,
    handleExportMd: () => exportDocumentAsMarkdown(client, doc, t),
    handleExportHtml: () =>
      exportDocumentAsHtml({ client, doc, container: primaryContentRef.current, effectiveTheme, typographyPrefs, t }),
    handleExportDocx: () => exportDocumentAsDocx(client, doc, t),
    handlePrintPdf: printDocumentAsPdf,
  };
}
