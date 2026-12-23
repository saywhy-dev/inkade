import type { DocumentId, DocumentRecord, DocumentSummary, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeClient } from "@inkade/sdk/react";
import {
  useInkadeMutation,
  useLocalFirstCreateDocument,
  useLocalFirstPatchDocumentMeta,
  useLocalFirstTrashRestoreDocument,
  useOptionalSyncEngine,
} from "@inkade/client-runtime";
import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type React from "react";
import { createElement, useCallback } from "react";
import { inkadeNotifier } from "../shell/notifier.ts";
import { readDocumentReplicaFirst } from "../../lib/replica-read-helpers.ts";
import {
  getFollowUpMetaMutationId,
  recordFollowUpMetaMutation,
} from "../shared/mutation-helpers.ts";
import type { UnifiedInboxEntry } from "./inbox-engine.ts";
import { getBindingDocumentId, getConflictDocumentId } from "./inbox-binding-helpers.ts";
import { isDocBackedInboxItem } from "./inbox-kind-registry.ts";
import { setBindingInboxSnooze, setBindingInboxUnread } from "./inbox-local-state.ts";
import { formatSnoozeUntilShort } from "./inbox-presenter.ts";
import { notifyWithUndo, useBoundItemMutation } from "./inbox-mutation-helpers.ts";
import {
  executeBatchArchiveDocs,
  executeBatchRestoreDocs,
  notifyPartialBatchTriageUndo,
  PartialBatchTriageError,
  useArchiveClipsMutation,
  type BatchArchiveDocsResult,
} from "./useArchiveClipsMutation.ts";
import type { RollbackConflictPrompt } from "./useInboxPopoverState.ts";
import { useInboxHandoffMutation } from "./useInboxHandoffMutation.ts";
import { useInboxReviewAndBatchMutations } from "./useInboxReviewMutations.ts";
import { DOCUMENT_KINDS, SYNC_LIFECYCLE_TRANSITIONS } from "@inkade/core";

export interface InboxTriageMutationsOptions {
  readonly spaces: readonly Space[];
  readonly inboxSpaceId: SpaceId;
  readonly researchSpaceId: SpaceId;
  readonly selectedItem: UnifiedInboxEntry | null;
  readonly selectedItemIdRef: React.MutableRefObject<string | null>;
  readonly setSelectedItemId: (itemId: string | null) => void;
  readonly filteredItems: readonly UnifiedInboxEntry[];
  readonly unifiedItems: readonly UnifiedInboxEntry[];
  readonly snoozedItems: readonly UnifiedInboxEntry[];
  readonly invalidateAllTriageQueries: (docId?: DocumentId) => void;
  readonly animateTriageExit: (itemId: string, docId?: DocumentId) => void;
  readonly setSnoozePopoverOpen: (open: boolean) => void;
  readonly setRollbackConflictPrompt: (next: RollbackConflictPrompt | null) => void;
  readonly onRequestArchiveNote?: ((doc: DocumentSummary) => void) | undefined;
}

export interface TriageHelpers {
  readonly advanceSelectionIfActive: (removedItemId: string) => void;
  readonly animateTriageExit: (
    itemId: string,
    docId?: DocumentId,
    opts?: { readonly skipInvalidate?: boolean | undefined },
  ) => void;
  readonly invalidateAllTriageQueries: (docId?: DocumentId) => void;
  readonly resolveDocItemId: (docId: DocumentId, fallbackPrefix?: "clip" | "rev") => string;
  readonly setSelectedItemId: (itemId: string | null) => void;
}

function useDocWrapMutation<TData, TDoc extends DocumentSummary>(
  base: UseMutationResult<TData, Error, { readonly doc: TDoc; readonly itemId: string }>,
  resolveDocItemId: (docId: DocumentId, prefix?: "clip" | "rev") => string,
) {
  const resolveVars = useCallback(
    (arg: TDoc | { readonly doc: TDoc; readonly itemId?: string | undefined }) => {
      const doc = "doc" in arg ? arg.doc : arg;
      return { doc, itemId: ("doc" in arg ? arg.itemId : undefined) ?? resolveDocItemId(doc.id, "clip") };
    },
    [resolveDocItemId],
  );
  return useBoundItemMutation(base, resolveVars);
}

function useInboxMoveAndArchiveMutations(ctx: InboxTriageMutationsOptions, helpers: TriageHelpers) {
  const { t } = useInkadeTranslation();
  const syncCtx = useOptionalSyncEngine();
  const patchDocMeta = useLocalFirstPatchDocumentMeta();
  const { advanceSelectionIfActive, animateTriageExit, invalidateAllTriageQueries, resolveDocItemId, setSelectedItemId } = helpers;

  const moveToSpaceBase = useInkadeMutation<
    { readonly id: DocumentId; readonly title: string },
    { readonly doc: DocumentSummary; readonly spaceId: SpaceId; readonly itemId: string }
  >(
    {
      mutationFn: async (client, v) => {
        const targetSpace = ctx.spaces.find((space) => space.id === v.spaceId);
        if (!targetSpace || targetSpace.archivedAt !== null) {
          throw new Error(t("inbox.moveTargetInvalid"));
        }
        if (syncCtx?.engine) {
          const res = await patchDocMeta.mutateAsync({
            documentId: v.doc.id,
            spaceId: v.spaceId,
            triagePatch: { archived: true },
            expectedVersion: v.doc.version,
          });
          return { id: res.document?.id ?? v.doc.id, title: res.document?.title ?? v.doc.title };
        }
        return client.documents.update(v.doc.id, {
          spaceId: v.spaceId,
          triage: { archived: true },
          expectedVersion: v.doc.version,
        });
      },
    },
    {
      networkMode: "always",
      onSuccess: (updated, v) => {
        advanceSelectionIfActive(v.itemId);
        animateTriageExit(v.itemId, updated.id, { skipInvalidate: Boolean(syncCtx?.engine) });
        inkadeNotifier.success(t("inbox.movedToSpace"), updated.title);
      },
      onError: (err) => inkadeNotifier.error(t("inbox.moveFailed"), err),
    },
  );
  const resolveMoveVars = useCallback(
    (v: { readonly doc: DocumentSummary; readonly spaceId: SpaceId; readonly itemId?: string | undefined }) => ({
      ...v,
      itemId: v.itemId ?? resolveDocItemId(v.doc.id, "clip"),
    }),
    [resolveDocItemId],
  );

  const archiveOutBase = useInkadeMutation<
    {
      readonly updated: { readonly id: DocumentId; readonly title: string; readonly version?: number | undefined };
      readonly originalDoc: DocumentSummary;
      readonly mutationId: string | null;
    },
    { readonly doc: DocumentSummary; readonly itemId: string }
  >(
    {
      mutationFn: async (client, v) => {
        if (syncCtx?.engine) {
          const res = await patchDocMeta.mutateAsync({
            documentId: v.doc.id,
            triagePatch: { archived: true },
            expectedVersion: v.doc.version,
          });
          return {
            updated: {
              id: res.document?.id ?? v.doc.id,
              title: res.document?.title ?? v.doc.title,
              version: res.document?.version,
            },
            originalDoc: v.doc,
            mutationId: res.mutationId,
          };
        }
        const updated = await client.documents.update(v.doc.id, {
          triage: { archived: true },
          expectedVersion: v.doc.version,
        });
        return { updated, originalDoc: v.doc, mutationId: null };
      },
    },
    {
      networkMode: "always",
      onSuccess: ({ updated, originalDoc, mutationId }, v) => {
        advanceSelectionIfActive(v.itemId);
        animateTriageExit(v.itemId, updated.id, { skipInvalidate: Boolean(syncCtx?.engine) });
        const undoArchive = async () => {
          await patchDocMeta.mutateAsync({
            documentId: originalDoc.id,
            triagePatch: { archived: originalDoc.triage?.archived ?? false },
            expectedVersion: updated.version ?? originalDoc.version,
            followUpMutationId: mutationId,
          });
          if (!syncCtx?.engine) invalidateAllTriageQueries(originalDoc.id);
          setSelectedItemId(v.itemId);
          inkadeNotifier.success(t("inbox.restoredClip"), originalDoc.title);
        };
        if (ctx.onRequestArchiveNote) {
          const openNote = ctx.onRequestArchiveNote;
          inkadeNotifier.withUndo({
            title: t("inbox.archivedToast"),
            description: ({ close }) =>
              createElement(
                "span",
                { className: "inline-flex flex-wrap items-center gap-x-2 gap-y-1" },
                createElement("span", null, updated.title),
                createElement(
                  "button",
                  {
                    className:
                      "cursor-pointer font-medium text-primary underline underline-offset-2 hover:text-primary/80",
                    "data-testid": "inbox-archive-leave-note-btn",
                    onClick: () => {
                      close();
                      openNote(originalDoc);
                    },
                    type: "button",
                  },
                  t("inbox.archiveLeaveNoteAction"),
                ),
              ),
            onUndo: undoArchive,
            timeout: 7000,
          });
        } else {
          notifyWithUndo(t("inbox.archivedToast"), undoArchive, updated.title);
        }
      },
      onError: (err) => inkadeNotifier.error(t("inbox.archiveFailed"), err),
    },
  );

  return {
    moveToSpaceMutation: useBoundItemMutation(moveToSpaceBase, resolveMoveVars),
    archiveOutMutation: useDocWrapMutation(archiveOutBase, resolveDocItemId),
  };
}

function useInboxSnoozeAndUnreadMutations(ctx: InboxTriageMutationsOptions, helpers: TriageHelpers) {
  const { t } = useInkadeTranslation();
  const syncCtx = useOptionalSyncEngine();
  const queryClient = useQueryClient();
  const patchDocMeta = useLocalFirstPatchDocumentMeta();

  const snoozeItemBase = useInkadeMutation<
    {
      readonly item: UnifiedInboxEntry;
      readonly untilIso: string | null;
      readonly prevSnoozedUntil: string | null;
      readonly nextExpectedVersion: number | undefined;
      readonly followUpMutationId: string | null;
      readonly itemId: string;
    },
    { readonly item: UnifiedInboxEntry; readonly untilIso: string | null; readonly itemId: string }
  >(
    {
      mutationFn: async (_client, v) => {
        const prevSnoozedUntil = v.item.snoozedUntil;
        let nextExpectedVersion: number | undefined;
        let followUpMutationId: string | null = null;
        if (isDocBackedInboxItem(v.item)) {
          const prevFollowUpId = getFollowUpMetaMutationId(
            queryClient,
            v.item.doc.id,
            v.item.doc.version,
          );
          const res = await patchDocMeta.mutateAsync({
            documentId: v.item.doc.id,
            triagePatch: { snoozedUntil: v.untilIso },
            expectedVersion: v.item.doc.version,
            ...(prevFollowUpId ? { followUpMutationId: prevFollowUpId } : {}),
          });
          recordFollowUpMetaMutation(queryClient, v.item.doc.id, v.item.doc.version, res);
          nextExpectedVersion = res.document?.version ?? v.item.doc.version;
          followUpMutationId = res.mutationId;
        } else {
          setBindingInboxSnooze(v.item.id, v.untilIso);
        }
        return { ...v, prevSnoozedUntil, nextExpectedVersion, followUpMutationId };
      },
    },
    {
      networkMode: "always",
      onSuccess: ({ item, untilIso, prevSnoozedUntil, nextExpectedVersion, followUpMutationId, itemId }) => {
        ctx.setSnoozePopoverOpen(false);
        helpers.advanceSelectionIfActive(itemId);
        if (isDocBackedInboxItem(item)) {
          helpers.animateTriageExit(itemId, item.doc.id, { skipInvalidate: Boolean(syncCtx?.engine) });
        }
        const toastTitle = untilIso
          ? t("inbox.snoozedToast", { until: formatSnoozeUntilShort(untilIso) })
          : t("inbox.wokenToast");
        notifyWithUndo(
          toastTitle,
          async () => {
            if (isDocBackedInboxItem(item)) {
              const undoRes = await patchDocMeta.mutateAsync({
                documentId: item.doc.id,
                triagePatch: { snoozedUntil: prevSnoozedUntil },
                expectedVersion: nextExpectedVersion ?? item.doc.version,
                followUpMutationId,
              });
              recordFollowUpMetaMutation(
                queryClient,
                item.doc.id,
                nextExpectedVersion ?? item.doc.version,
                undoRes,
              );
              if (!syncCtx?.engine) helpers.invalidateAllTriageQueries(item.doc.id);
            } else {
              setBindingInboxSnooze(item.id, prevSnoozedUntil);
            }
            helpers.setSelectedItemId(itemId);
            inkadeNotifier.success(
              prevSnoozedUntil
                ? t("inbox.snoozedToast", { until: formatSnoozeUntilShort(prevSnoozedUntil) })
                : t("inbox.wokenToast"),
              item.title,
            );
          },
          item.title,
        );
      },
      onError: (err) => inkadeNotifier.error(t("inbox.snoozeFailed"), err),
    },
  );
  const resolveSnoozeVars = useCallback(
    (v: { readonly item: UnifiedInboxEntry; readonly untilIso: string | null; readonly itemId?: string | undefined }) => ({
      ...v,
      itemId: v.itemId ?? v.item.id,
    }),
    [],
  );

  const toggleUnreadMutation = useInkadeMutation<
    { readonly nextUnread: boolean; readonly docId: DocumentId | undefined; readonly syncedBinding: boolean },
    UnifiedInboxEntry
  >(
    {
      mutationFn: async (client, item) => {
        const nextUnread = !item.unread;
        if (isDocBackedInboxItem(item)) {
          const prevFollowUpId = getFollowUpMetaMutationId(
            queryClient,
            item.doc.id,
            item.doc.version,
          );
          const res = await patchDocMeta.mutateAsync({
            documentId: item.doc.id,
            triagePatch: { markedUnread: nextUnread },
            expectedVersion: item.doc.version,
            ...(prevFollowUpId ? { followUpMutationId: prevFollowUpId } : {}),
          });
          recordFollowUpMetaMutation(queryClient, item.doc.id, item.doc.version, res);
          return { nextUnread, docId: item.doc.id, syncedBinding: false };
        }
        if (item.kind === "briefing_failed" || item.kind === "comment_reply") {
          setBindingInboxUnread(item.id, nextUnread);
          return { nextUnread, docId: undefined, syncedBinding: false };
        }
        if (item.kind === "conflict") {
          await Promise.all(
            item.conflict.bindings.map((binding) =>
              client.threadBindings.update(binding.id, { unreadResult: nextUnread }),
            ),
          );
          return {
            nextUnread,
            docId: getConflictDocumentId(item.conflict) ?? undefined,
            syncedBinding: true,
          };
        }
        await client.threadBindings.update(item.binding.id, { unreadResult: nextUnread });
        return {
          nextUnread,
          docId: getBindingDocumentId(item.binding) ?? undefined,
          syncedBinding: true,
        };
      },
    },
    {
      networkMode: "always",
      onSuccess: ({ nextUnread, docId, syncedBinding }) => {
        if (syncedBinding || (docId && !syncCtx?.engine)) helpers.invalidateAllTriageQueries(docId);
        inkadeNotifier.success(nextUnread ? t("inbox.markedUnreadToast") : t("inbox.markedReadToast"));
      },
      onError: (err) => inkadeNotifier.error(t("inbox.unreadToggleFailed"), err),
    },
  );

  return { snoozeItemMutation: useBoundItemMutation(snoozeItemBase, resolveSnoozeVars), toggleUnreadMutation };
}

function useInboxClearReadMutation(ctx: InboxTriageMutationsOptions, helpers: TriageHelpers) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const queryClient = useQueryClient();
  const { invalidateAllTriageQueries } = helpers;

  return useInkadeMutation<BatchArchiveDocsResult, { readonly docs?: readonly DocumentSummary[] | undefined } | void>(
    {
      mutationFn: async (client, vars) => {
        const explicitDocs = vars && "docs" in vars ? vars.docs : undefined;
        const targetDocs =
          explicitDocs ??
          ctx.filteredItems
            .filter((item): item is Extract<UnifiedInboxEntry, { kind: "clip" | "digest" }> => isDocBackedInboxItem(item) && !item.unread)
            .map((item) => item.doc);
        return executeBatchArchiveDocs({
          client,
          docs: targetDocs,
          syncCtx,
          queryClient,
        });
      },
    },
    {
      networkMode: "always",
      onSuccess: ({ archivedDocs, queuedOffline, followUpMutationIds }) => {
        if (archivedDocs.length === 0) {
          inkadeNotifier.success(t("inbox.clearReadNone"));
          return;
        }
        if (!syncCtx?.engine) invalidateAllTriageQueries();
        if (queuedOffline) {
          inkadeNotifier.warning(t("inbox.batchTriageQueuedOffline", { count: archivedDocs.length }));
          return;
        }
        notifyWithUndo(t("inbox.clearedReadToast", { count: archivedDocs.length }), async () => {
          await executeBatchRestoreDocs({
            client,
            docs: archivedDocs,
            followUpMutationIds,
            syncCtx,
            queryClient,
          });
          if (!syncCtx?.engine) invalidateAllTriageQueries();
          inkadeNotifier.success(t("inbox.restoredClip"));
        });
      },
      onError: (err) => {
        if (err instanceof PartialBatchTriageError) {
          notifyPartialBatchTriageUndo({
            t,
            error: err,
            client,
            syncCtx,
            queryClient,
            invalidateAllTriageQueries,
          });
          return;
        }
        inkadeNotifier.error(t("inbox.archiveFailed"), err);
      },
    },
  );
}

function useInboxConvertToArticleMutation(ctx: InboxTriageMutationsOptions, helpers: TriageHelpers) {
  const { t } = useInkadeTranslation();
  const syncCtx = useOptionalSyncEngine();
  const queryClient = useQueryClient();
  const createDoc = useLocalFirstCreateDocument();
  const trashRestore = useLocalFirstTrashRestoreDocument();

  const convertBase = useInkadeMutation<
    { readonly article: DocumentRecord; readonly origId: DocumentId },
    { readonly doc: DocumentSummary | DocumentRecord; readonly itemId: string }
  >(
    {
      mutationFn: async (client, v) => {
        const fullDoc =
          "contentMarkdown" in v.doc
            ? v.doc
            : await readDocumentReplicaFirst({
                client,
                documentId: v.doc.id,
                syncCtx,
                queryClient,
              });
        const { document: article } = await createDoc.mutateAsync({
          spaceId: ctx.researchSpaceId,
          kind: DOCUMENT_KINDS.byKey.Article,
          title: fullDoc.title,
          contentMarkdown: fullDoc.contentMarkdown || `# ${fullDoc.title}\n\n`,
          tags: [...fullDoc.tags],
          ...(fullDoc.sourceUrl ? { sourceUrl: fullDoc.sourceUrl } : {}),
          ...(fullDoc.sourceMeta ? { sourceMeta: fullDoc.sourceMeta } : {}),
        });
        try {
          await trashRestore.mutateAsync({ documentId: fullDoc.id, action: SYNC_LIFECYCLE_TRANSITIONS.byKey.Trash });
        } catch (trashErr) {
          try {
            await trashRestore.mutateAsync({ documentId: article.id, action: SYNC_LIFECYCLE_TRANSITIONS.byKey.Trash });
          } catch {
            // Best-effort reversible cleanup; original trash failure still surfaces below.
          }
          if (!syncCtx?.engine) helpers.invalidateAllTriageQueries(fullDoc.id);
          throw trashErr;
        }
        return { article, origId: fullDoc.id };
      },
    },
    {
      networkMode: "always",
      onSuccess: ({ article, origId }, v) => {
        helpers.advanceSelectionIfActive(v.itemId);
        helpers.animateTriageExit(v.itemId, origId, { skipInvalidate: Boolean(syncCtx?.engine) });
        const space = ctx.spaces.find((s) => s.id === ctx.researchSpaceId)?.name ?? ctx.researchSpaceId;
        inkadeNotifier.success(t("inbox.convertedToArticle"), t("inbox.promotedStayToast", { title: article.title, space }));
      },
      onError: (err) => inkadeNotifier.error(t("inbox.convertFailed"), err),
    },
  );
  return useDocWrapMutation(convertBase, helpers.resolveDocItemId);
}

/** Provides document triage mutations and selection-advance helpers with eager itemId binding. */
export function useInboxTriageMutations(ctx: InboxTriageMutationsOptions) {
  const { selectedItemIdRef, setSelectedItemId, filteredItems, selectedItem, unifiedItems, snoozedItems } = ctx;
  const advanceSelectionIfActive = useCallback(
    (removedItemId: string): void => {
      if (selectedItemIdRef.current !== removedItemId) return;
      const idx = filteredItems.findIndex((item) => item.id === removedItemId);
      const next = idx === -1 ? (filteredItems[0] ?? null) : (filteredItems[idx + 1] ?? filteredItems[idx - 1] ?? null);
      setSelectedItemId(next ? next.id : null);
    },
    [filteredItems, selectedItemIdRef, setSelectedItemId],
  );
  const resolveDocItemId = useCallback(
    (docId: DocumentId, fallbackPrefix: "clip" | "rev" = "clip"): string => {
      if (isDocBackedInboxItem(selectedItem) && selectedItem.doc.id === docId) return selectedItem.id;
      for (const list of [filteredItems, unifiedItems, snoozedItems]) {
        const match = list.find((e) => isDocBackedInboxItem(e) && e.doc.id === docId);
        if (match) return match.id;
      }
      return `${fallbackPrefix}:${docId}`;
    },
    [filteredItems, selectedItem, snoozedItems, unifiedItems],
  );
  const helpers: TriageHelpers = {
    advanceSelectionIfActive,
    animateTriageExit: ctx.animateTriageExit,
    invalidateAllTriageQueries: ctx.invalidateAllTriageQueries,
    resolveDocItemId,
    setSelectedItemId,
  };
  return {
    advanceSelectionIfActive,
    ...useInboxMoveAndArchiveMutations(ctx, helpers),
    bulkArchiveClipsMutation: useArchiveClipsMutation(ctx.invalidateAllTriageQueries),
    ...useInboxSnoozeAndUnreadMutations(ctx, helpers),
    clearReadMutation: useInboxClearReadMutation(ctx, helpers),
    convertToArticleMutation: useInboxConvertToArticleMutation(ctx, helpers),
    handoffMutation: useInboxHandoffMutation(ctx, helpers),
    ...useInboxReviewAndBatchMutations(ctx, helpers),
  };
}
