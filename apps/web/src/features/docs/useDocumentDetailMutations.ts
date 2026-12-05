import {
  asSpaceId,
  resolveDocumentDisplayTitle,
  stripLeadingDuplicateTitle,
  type AuditBatchId,
  type BatchOutlineNodesResult,
  type BatchRollbackConflict,
  type BatchSendHighlightsMode,
  type BridgeSessionId,
  type CreateOutlineNodeInput,
  type DocumentId,
  type DocumentRecord,
  type HighlightColor,
  type HighlightId,
  type MoveOutlineNodeInput,
  type OutlineBatchOperation,
  type OutlineNode,
  type OutlineNodeId,
  type ReaderTypographyPrefs,
  type SelectionAnchor,
  type Space,
  type SpaceId,
  type ThreadBindingId,
  type UpdateOutlineNodeInput,
} from "@inkade/core";
import { getInkadeLocale, type useInkadeTranslation } from "@inkade/i18n";
import { InkadeApiError, inkadeQueryKeys } from "@inkade/sdk";
import {
  useAddHighlightCommentMutation,
  useCreateShareLinkMutation,
  useInkadeClient,
  useReopenHighlightMutation,
  useResolveHighlightMutation,
  useRevokeShareLinkMutation,
  useSendHighlightToAgentMutation,
} from "@inkade/sdk/react";
import { saveBlob } from "@inkade/ui";
import {
  buildStandaloneDocumentHtml,
  type MarginaliaDeliveryReceipt,
  triggerDocxFileDownload,
  triggerHtmlFileDownload,
} from "@inkade/editor/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useState } from "react";
import { runDailyOutlineBatchWithRecovery } from "../shell/daily-studio.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import { inkadeNotifier, notifyBatchRollbackOutcome } from "../shell/notifier.ts";

const conflictLatestDocMap = new WeakMap<object, DocumentRecord>();

function runDocOutlineBatch(options: {
  readonly execute: () => Promise<BatchOutlineNodesResult>;
  readonly applyNodesToCache: (nodes: readonly OutlineNode[]) => void;
  readonly onFullFailureInvalidate: () => void;
  readonly onPartialOrSuccessInvalidate?: () => void;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}): Promise<BatchOutlineNodesResult | void> {
  return runDailyOutlineBatchWithRecovery({
    ...options,
    onErrorToast: (message, err) => inkadeNotifier.error(message, err),
  });
}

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
    | ((patch: {
        readonly title?: string | undefined;
        readonly spaceId?: SpaceId | undefined;
        readonly tags?: readonly string[] | undefined;
        readonly properties?: Record<string, unknown> | null | undefined;
      }) => void)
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
  readonly setHasConflict: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setConflictServerDoc: React.Dispatch<React.SetStateAction<DocumentRecord | null>>;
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
  setHasConflict,
  setConflictServerDoc,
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

  const createShareLinkMutation = useCreateShareLinkMutation({
    onSuccess: () => {
      inkadeNotifier.success(t("inspector.shareLinkCreated"));
    },
    onError: (err) => inkadeNotifier.error(t("inspector.shareLinkCreateFailed"), err),
  });
  const quickShareMutation = {
    ...createShareLinkMutation,
    mutate: () => {
      if (!documentId) return;
      createShareLinkMutation.mutate({ documentId });
    },
    mutateAsync: () => {
      if (!documentId) return Promise.reject(new Error("Draft document not yet created"));
      return createShareLinkMutation.mutateAsync({ documentId });
    },
  };

  const revokeShareLinkMutation = useRevokeShareLinkMutation({
    onSuccess: () => {
      inkadeNotifier.success(t("inspector.shareLinkRevoked"));
    },
    onError: (err) => inkadeNotifier.error(t("inspector.shareLinkRevokeFailed"), err),
  });

  const handlePrimaryOutlineBatch = useCallback(
    async (
      operations: readonly OutlineBatchOperation[],
    ): Promise<BatchOutlineNodesResult | void> => {
      if (!doc) return;
      if (!documentId) {
        onOutlineDraftSnapshot?.(operations);
      }
      const resolvedDocId =
        documentId ?? (await ensureMaterializedDoc?.({ kind: "outline" }))?.id;
      if (!resolvedDocId) return;
      return runDocOutlineBatch({
        execute: () =>
          client.outlineNodes.batch({
            documentId: resolvedDocId,
            operations: [...operations],
          }),
        applyNodesToCache: (nodes) => {
          queryClient.setQueryData(inkadeQueryKeys.outlineNodes(resolvedDocId), nodes);
        },
        onPartialOrSuccessInvalidate: () => {
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.document(resolvedDocId) });
        },
        onFullFailureInvalidate: () => {
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.outlineNodes(resolvedDocId) });
        },
        t,
      });
    },
    [client.outlineNodes, doc, documentId, ensureMaterializedDoc, onOutlineDraftSnapshot, queryClient, t],
  );

  const handleSplitOutlineBatch = useCallback(
    async (
      operations: readonly OutlineBatchOperation[],
    ): Promise<BatchOutlineNodesResult | void> => {
      if (!splitDocId) return;
      return runDocOutlineBatch({
        execute: () =>
          client.outlineNodes.batch({
            documentId: splitDocId,
            operations: [...operations],
          }),
        applyNodesToCache: (nodes) => {
          queryClient.setQueryData(inkadeQueryKeys.outlineNodes(splitDocId), nodes);
        },
        onFullFailureInvalidate: () => {
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.outlineNodes(splitDocId) });
        },
        t,
      });
    },
    [client.outlineNodes, queryClient, splitDocId, t],
  );

  const saveMutation = useMutation({
    mutationFn: async (payload: {
      readonly targetDocId: DocumentId;
      readonly markdown: string;
      readonly expectedVersion: number;
      readonly silent?: boolean;
    }) => {
      try {
        return await client.documents.update(payload.targetDocId, {
          contentMarkdown: payload.markdown,
          expectedVersion: payload.expectedVersion,
        });
      } catch (err) {
        if (
          err instanceof InkadeApiError &&
          (err.status === 409 || err.code === "VERSION_CONFLICT")
        ) {
          const latest = await client.documents.get(payload.targetDocId).catch(() => null);
          if (latest) {
            const normalizedLatest = stripLeadingDuplicateTitle(
              latest.contentMarkdown,
              latest.title,
            );
            if (
              latest.contentMarkdown === payload.markdown ||
              normalizedLatest === payload.markdown
            ) {
              return latest;
            }
            if (typeof err === "object" && err !== null) {
              conflictLatestDocMap.set(err, latest);
            }
          }
        }
        throw err;
      }
    },
    onSuccess: (updated, vars) => {
      if (vars.targetDocId === documentId) {
        onSaveSuccess?.(updated);
      }
      queryClient.setQueryData(inkadeQueryKeys.document(vars.targetDocId), updated);
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.revisions(vars.targetDocId) });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.backlinks(vars.targetDocId) });
      void queryClient.invalidateQueries({
        queryKey: inkadeQueryKeys.documentGraph(vars.targetDocId, 2),
      });
      if (vars.targetDocId === documentId) {
        setHasConflict(false);
        setConflictServerDoc(null);
        const stillSameDraft = latestDraftRef.current === vars.markdown;
        setIsDirty(!stillSameDraft);
        setAutosaveStatus(stillSameDraft ? "saved" : "unsaved");
      }
      if (!vars.silent) {
        inkadeNotifier.success(t("document.saved"), t("common.version", { version: updated.version }));
      }
    },
    onError: async (err, vars) => {
      if (vars.targetDocId !== documentId) return;
      if (err instanceof InkadeApiError && (err.status === 409 || err.code === "VERSION_CONFLICT")) {
        setHasConflict(true);
        setAutosaveStatus("unsaved");
        const cachedLatest =
          typeof err === "object" && err !== null ? conflictLatestDocMap.get(err) : undefined;
        if (cachedLatest) {
          setConflictServerDoc(cachedLatest);
        } else {
          try {
            const latest = await client.documents.get(vars.targetDocId);
            setConflictServerDoc(latest);
          } catch {
            // ignore secondary fetch failure
          }
        }
        inkadeNotifier.error(t("document.conflictToastTitle"), t("document.conflictToastDesc"));
        return;
      }
      setAutosaveStatus("unsaved");
      inkadeNotifier.error(t("document.saveFailed"), err);
    },
  });

  const updateTitleMutation = useMutation({
    mutationFn: (payload: {
      readonly targetDocId?: DocumentId | undefined;
      readonly title: string;
      readonly syncBacklinks: boolean;
    }) => {
      const targetId = payload.targetDocId ?? documentId;
      if (!targetId) throw new Error("Missing targetDocId");
      return client.documents.update(targetId, {
        title: payload.title,
        syncBacklinks: payload.syncBacklinks,
      });
    },
    onSuccess: (updated, vars) => {
      const targetId = vars.targetDocId ?? documentId;
      if (!targetId) return;
      queryClient.setQueryData(inkadeQueryKeys.document(targetId), updated);
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.backlinks(targetId) });
      if (targetId === documentId) {
        setAutosaveStatus("saved");
      }
    },
    onError: (err) => inkadeNotifier.error(t("document.titleUpdateFailed"), err),
  });

  const commitTitle = useCallback(
    (payload: {
      readonly targetDocId?: DocumentId | undefined;
      readonly title: string;
      readonly syncBacklinks: boolean;
      readonly keepalive?: boolean | undefined;
    }): void => {
      const candidateTarget =
        payload.targetDocId && !payload.targetDocId.startsWith("doc_draft_")
          ? payload.targetDocId
          : undefined;
      const targetId = candidateTarget ?? documentId;
      if (!targetId) {
        onUpdateDraftMeta?.({ title: payload.title });
        if (payload.keepalive) {
          onKeepaliveCreateDraft?.(payload.title);
          return;
        }
        if (payload.title.trim().length > 0) {
          void ensureMaterializedDoc?.({ title: payload.title });
        }
        return;
      }
      if (payload.keepalive) {
        void client.documents
          .update(
            targetId,
            {
              title: payload.title,
              syncBacklinks: payload.syncBacklinks,
            },
            { keepalive: true },
          )
          .catch(() => undefined);
        return;
      }
      updateTitleMutation.mutate({
        targetDocId: targetId,
        title: payload.title,
        syncBacklinks: payload.syncBacklinks,
      });
    },
    [
      client.documents,
      documentId,
      ensureMaterializedDoc,
      onKeepaliveCreateDraft,
      onUpdateDraftMeta,
      updateTitleMutation,
    ],
  );

  const pinMutation = useMutation({
    mutationFn: async (pinned: boolean) => {
      const targetDocId = documentId ?? (await ensureMaterializedDoc?.())?.id;
      if (!targetDocId) throw new Error("Draft not created");
      return client.documents.update(targetDocId, { pinned });
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
      inkadeNotifier.success(updated.pinned ? t("document.pinnedToast") : t("document.unpinnedToast"));
    },
    onError: (err) => inkadeNotifier.error(t("document.pinFailed"), err),
  });

  const moveSpaceMutation = useMutation({
    mutationFn: async (spaceId: SpaceId) => {
      if (!documentId) {
        onUpdateDraftMeta?.({ spaceId });
        return null;
      }
      return client.documents.update(documentId, { spaceId });
    },
    onSuccess: (updated) => {
      if (!updated) return;
      queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
      inkadeNotifier.success(t("document.movedSpace"));
    },
    onError: (err) => inkadeNotifier.error(t("document.moveSpaceFailed"), err),
  });

  const updateTagsMutation = useMutation({
    mutationFn: async (tags: readonly string[]) => {
      if (!documentId) {
        onUpdateDraftMeta?.({ tags: [...tags] });
        return null;
      }
      return client.documents.update(documentId, { tags: [...tags] });
    },
    onSuccess: (updated) => {
      if (!updated) return;
      queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
      inkadeNotifier.success(t("document.tagsUpdated"));
    },
    onError: (err) => inkadeNotifier.error(t("document.tagsUpdateFailed"), err),
  });

  const updatePropsMutation = useMutation({
    mutationFn: async (properties: Record<string, unknown> | null) => {
      if (!documentId) {
        onUpdateDraftMeta?.({ properties });
        return null;
      }
      return client.documents.update(documentId, { properties });
    },
    onSuccess: (updated) => {
      if (!updated) return;
      queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
    },
    onError: (err) => inkadeNotifier.error(t("document.saveFailed"), err),
  });

  const acknowledgeSilentMutation = useMutation({
    mutationFn: () => {
      if (!documentId) return Promise.reject(new Error("Missing documentId"));
      return client.documents.acknowledgeSilent(documentId);
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
    },
  });

  const markAgentReadMutation = useMutation({
    mutationFn: () => {
      if (!documentId) return Promise.reject(new Error("Missing documentId"));
      return client.documents.acknowledgeSilent(documentId);
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
      setShowAgentDiff(false);
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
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
      if (result.rolledBackCount > 0 || result.conflicts.length === 0) {
        setShowAgentDiff(false);
      }
      if (documentId) {
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.document(documentId) });
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.revisions(documentId) });
      }
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "audit-batches"] });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
      notifyBatchRollbackOutcome(result, t, "inbox.undoBatchSuccess");
    },
    onError: (err) => inkadeNotifier.error(t("inbox.undoBatchFailed"), err),
  });

  const trashMutation = useMutation({
    mutationFn: () => {
      if (!documentId) return Promise.reject(new Error("Missing documentId"));
      return client.documents.trash(documentId);
    },
    onSuccess: (trashed) => {
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
      const displayTitle = resolveDocumentDisplayTitle(trashed, t("common.untitled"));
      inkadeNotifier.withUndo?.({
        title: t("document.trashedToast", { title: displayTitle }),
        onUndo: async () => {
          await client.documents.restore(trashed.id);
          void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.document(trashed.id) });
          inkadeNotifier.success(t("document.restoredToast"), displayTitle);
        },
      });
      navigation.openLibrary();
    },
    onError: (err) => inkadeNotifier.error(t("document.trashFailed"), err),
  });

  const createHighlightMutation = useMutation({
    mutationFn: (input: {
      readonly quote: string;
      readonly prefixContext: string;
      readonly suffixContext: string;
      readonly color: HighlightColor;
      readonly noteMarkdown?: string;
    }) => {
      if (!documentId) return Promise.reject(new Error("Missing documentId"));
      return client.highlights.create(documentId, input);
    },
    onSuccess: () => {
      if (documentId) {
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.highlights(documentId) });
      }
      inkadeNotifier.success(t("document.highlightCreated"));
    },
    onError: (err) => inkadeNotifier.error(t("document.highlightFailed"), err),
  });

  const updateHighlightMutation = useMutation({
    mutationFn: (payload: {
      readonly highlightId: HighlightId;
      readonly patch: { readonly color?: HighlightColor; readonly noteMarkdown?: string };
    }) => client.highlights.update(payload.highlightId, payload.patch),
    onSuccess: () => {
      if (documentId) {
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.highlights(documentId) });
      }
      inkadeNotifier.success(t("document.highlightUpdated"));
    },
    onError: (err) => inkadeNotifier.error(t("document.highlightFailed"), err),
  });

  const deleteHighlightMutation = useMutation({
    mutationFn: (highlightId: HighlightId) => client.highlights.delete(highlightId),
    onSuccess: () => {
      if (documentId) {
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.highlights(documentId) });
        void queryClient.invalidateQueries({
          queryKey: [...inkadeQueryKeys.all, "comment-threads", documentId],
        });
      }
      inkadeNotifier.success(t("document.highlightDeleted"));
    },
    onError: (err) => inkadeNotifier.error(t("document.highlightFailed"), err),
  });

  const [deliveryReceipts, setDeliveryReceipts] = useState<
    Readonly<Record<string, MarginaliaDeliveryReceipt>>
  >({});

  const addCommentMutation = useAddHighlightCommentMutation({
    onSuccess: () => {
      inkadeNotifier.success(t("document.commentAdded"));
    },
    onError: (err) => inkadeNotifier.error(t("document.commentFailed"), err),
  });

  const sendHighlightToAgentMutation = useSendHighlightToAgentMutation({
    onSuccess: (result) => {
      setDeliveryReceipts((prev) => ({
        ...prev,
        [result.highlight.id]: {
          deliveryTarget: result.deliveryTarget,
          wakeStatus: result.wakeEvent.deliveryStatus,
          agentLabel:
            result.wakeEvent.targetAdeKind ?? result.wakeEvent.senderName,
        },
      }));
      inkadeNotifier.success(
        result.deliveryTarget === "unowned"
          ? t("document.sentToAgentUnowned")
          : t("document.sentToAgentBound"),
      );
    },
    onError: (err) => inkadeNotifier.error(t("document.sentToAgentFailed"), err),
  });

  const resolveHighlightMutation = useResolveHighlightMutation({
    onSuccess: () => {
      inkadeNotifier.success(t("document.threadResolved"));
    },
    onError: (err) => inkadeNotifier.error(t("document.highlightFailed"), err),
  });

  const reopenHighlightMutation = useReopenHighlightMutation({
    onSuccess: () => {
      inkadeNotifier.success(t("document.threadReopened"));
    },
    onError: (err) => inkadeNotifier.error(t("document.highlightFailed"), err),
  });

  const batchSendHighlightsMutation = useMutation({
    mutationFn: (payload: {
      readonly targetDocId: DocumentId;
      readonly highlightIds: readonly HighlightId[];
      readonly mode: BatchSendHighlightsMode;
    }) =>
      client.highlights.batchSend(payload.targetDocId, {
        highlightIds: [...payload.highlightIds],
        mode: payload.mode,
      }),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({
        queryKey: inkadeQueryKeys.commentThreads(result.documentId),
      });
      if (result.mode === "ai_rewrite" && result.updatedDocument) {
        queryClient.setQueryData(
          inkadeQueryKeys.document(result.documentId),
          result.updatedDocument,
        );
        void queryClient.invalidateQueries({
          queryKey: inkadeQueryKeys.revisions(result.documentId),
        });
        onBatchRevisionReady?.({
          updatedDocument: result.updatedDocument,
          matchedHighlightIds: result.matchedHighlightIds,
        });
        setReviewMode?.("inline");
        setShowAgentDiff(true);
        inkadeNotifier.success(
          t("document.batchAiReviseReadyToast", { count: result.matchedHighlightIds.length }),
        );
        return;
      }
      inkadeNotifier.success(
        result.deliveryTarget === "unowned"
          ? t("document.batchSentToAgentUnownedToast", { count: result.matchedHighlightIds.length })
          : t("document.batchSentToAgentBoundToast", { count: result.matchedHighlightIds.length }),
      );
    },
    onError: (err) => inkadeNotifier.error(t("document.batchSendFailedToast"), err),
  });

  const handleBatchSendHighlights = useCallback(
    async (input: {
      readonly highlightIds: readonly HighlightId[];
      readonly mode: BatchSendHighlightsMode;
    }) => {
      if (!documentId || input.highlightIds.length === 0) return;
      await batchSendHighlightsMutation.mutateAsync({
        targetDocId: documentId,
        highlightIds: input.highlightIds,
        mode: input.mode,
      });
    },
    [batchSendHighlightsMutation, documentId],
  );

  const handleAddHighlightComment = useCallback(
    async (highlightId: HighlightId, bodyMarkdown: string) => {
      if (!documentId) return;
      await addCommentMutation.mutateAsync({
        highlightId,
        documentId,
        input: { bodyMarkdown },
      });
    },
    [addCommentMutation, documentId],
  );

  const handleSendHighlightToAgent = useCallback(
    async (
      highlightId: HighlightId,
      options?: {
        readonly bridgeSessionId?: BridgeSessionId | null | undefined;
        readonly bindingId?: ThreadBindingId | null | undefined;
        readonly bodyMarkdown?: string | undefined;
      },
    ) => {
      if (!documentId) return;
      await sendHighlightToAgentMutation.mutateAsync({
        highlightId,
        documentId,
        input: {
          ...(options?.bridgeSessionId !== undefined
            ? { bridgeSessionId: options.bridgeSessionId }
            : {}),
          ...(options?.bindingId !== undefined ? { bindingId: options.bindingId } : {}),
          ...(options?.bodyMarkdown ? { bodyMarkdown: options.bodyMarkdown } : {}),
        },
      });
    },
    [documentId, sendHighlightToAgentMutation],
  );

  const createMissingDocMutation = useMutation({
    mutationFn: (title: string) =>
      client.documents.create({
        spaceId: doc?.spaceId ?? spaces[0]?.id ?? asSpaceId("spc_research"),
        kind: "article",
        title,
        contentMarkdown: `# ${title}\n\n`,
      }),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
      inkadeNotifier.success(t("document.createdFromWikilink", { title: created.title }));
      navigation.openDocument(created.id);
    },
    onError: (err) => inkadeNotifier.error(t("document.createDocFailed"), err),
  });

  const splitCreateNodeMutation = useMutation({
    mutationFn: (input: CreateOutlineNodeInput) => client.outlineNodes.create(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(today) });
    },
  });

  const splitUpdateNodeMutation = useMutation({
    mutationFn: (payload: { readonly nodeId: OutlineNodeId; readonly patch: UpdateOutlineNodeInput }) =>
      client.outlineNodes.update(payload.nodeId, payload.patch),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(today) });
    },
  });

  const splitMoveNodeMutation = useMutation({
    mutationFn: (payload: { readonly nodeId: OutlineNodeId; readonly move: MoveOutlineNodeInput }) =>
      client.outlineNodes.move(payload.nodeId, payload.move),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(today) });
    },
  });

  const splitDeleteNodeMutation = useMutation({
    mutationFn: (nodeId: OutlineNodeId) => client.outlineNodes.delete(nodeId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(today) });
    },
  });

  const handleExcerptToDaily = async (
    _anchor: SelectionAnchor,
    markdownQuote: string,
  ): Promise<void> => {
    try {
      const daily = await client.documents.getDaily(today);
      await client.outlineNodes.create({
        documentId: daily.document.id,
        parentNodeId: null,
        contentMarkdown: markdownQuote,
      });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(today) });
      inkadeNotifier.success(t("document.excerptedToDaily"), today);
    } catch (err) {
      inkadeNotifier.error(t("document.excerptFailed"), err);
    }
  };

  const handleExportMd = async (): Promise<void> => {
    if (!doc) return;
    try {
      const markdown = await client.documents.exportMarkdown(doc.id);
      const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
      saveBlob(blob, `${doc.slug || doc.id}.md`);
    } catch (err) {
      inkadeNotifier.error(t("document.exportMdFailed"), err);
    }
  };

  const handleExportHtml = async (): Promise<void> => {
    if (!doc) return;
    try {
      let bodyHtml: string | undefined;
      const proseEl = primaryContentRef.current?.querySelector<HTMLElement>(".inkade-prose");
      if (proseEl) {
        const cloned = proseEl.cloneNode(true) as HTMLElement;
        for (const artifactNode of cloned.querySelectorAll("[data-inkade-artifact-block]")) {
          const fallbackEl = artifactNode.querySelector<HTMLElement>(
            "[data-inkade-artifact-static-fallback]",
          );
          if (fallbackEl) {
            fallbackEl.classList.remove("hidden");
            fallbackEl.removeAttribute("aria-hidden");
            artifactNode.replaceChildren(fallbackEl);
          } else {
            artifactNode.remove();
          }
        }
        for (const uiNode of cloned.querySelectorAll(
          "[data-inkade-ui-overlay], [data-inkade-dom-search], [data-testid='editor-static-toolbar']",
        )) {
          if (uiNode.hasAttribute("data-inkade-dom-search")) {
            uiNode.replaceWith(document.createTextNode(uiNode.textContent ?? ""));
          } else {
            uiNode.remove();
          }
        }
        bodyHtml = cloned.innerHTML;
      }
      const markdown = bodyHtml ? undefined : await client.documents.exportMarkdown(doc.id);
      const html = buildStandaloneDocumentHtml({
        title: doc.title,
        bodyHtml,
        markdown,
        theme: effectiveTheme,
        paperMode: typographyPrefs.paper,
        font: typographyPrefs.fontFamily,
        fontSize: typographyPrefs.fontSize,
        measure: typographyPrefs.measure,
        tags: doc.tags,
        updatedAt: doc.updatedAt.slice(0, 16).replace("T", " "),
        locale: getInkadeLocale(),
        untitledLabel: t("common.untitled"),
      });
      triggerHtmlFileDownload(`${doc.slug || doc.id}.html`, html);
    } catch (err) {
      inkadeNotifier.error(t("editor.exportHtmlFailed"), err);
    }
  };

  const handlePrintPdf = (): void => {
    if (typeof window !== "undefined") {
      window.print();
    }
  };

  const handleExportDocx = async (): Promise<void> => {
    if (!doc) return;
    try {
      const bytes = await client.documents.exportDocx(doc.id);
      triggerDocxFileDownload(`${doc.slug || doc.id}.docx`, bytes);
    } catch (err) {
      inkadeNotifier.error(t("document.exportDocxFailed"), err);
    }
  };

  return {
    quickShareMutation,
    revokeShareLinkMutation,
    handlePrimaryOutlineBatch,
    handleSplitOutlineBatch,
    saveMutation,
    updateTitleMutation,
    commitTitle,
    pinMutation,
    moveSpaceMutation,
    updateTagsMutation,
    updatePropsMutation,
    acknowledgeSilentMutation,
    markAgentReadMutation,
    undoBatchMutation,
    trashMutation,
    createHighlightMutation,
    updateHighlightMutation,
    deleteHighlightMutation,
    deliveryReceipts,
    addCommentMutation,
    sendHighlightToAgentMutation,
    resolveHighlightMutation,
    reopenHighlightMutation,
    batchSendHighlightsMutation,
    handleBatchSendHighlights,
    handleAddHighlightComment,
    handleSendHighlightToAgent,
    createMissingDocMutation,
    splitCreateNodeMutation,
    splitUpdateNodeMutation,
    splitMoveNodeMutation,
    splitDeleteNodeMutation,
    handleExcerptToDaily,
    handleExportMd,
    handleExportHtml,
    handleExportDocx,
    handlePrintPdf,
  };
}
