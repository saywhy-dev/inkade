import type {
  AuditBatchId,
  DocumentId,
  DocumentRecord,
  DocumentSummary,
  Space,
  SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeClient } from "@inkade/sdk/react";
import { useMutation, type UseMutationResult } from "@tanstack/react-query";
import type React from "react";
import { useCallback } from "react";
import { inkadeNotifier, notifyBatchRollbackOutcome } from "../shell/notifier.ts";
import type { UnifiedInboxEntry } from "./inbox-engine.ts";
import { setBindingInboxSnooze, setBindingInboxUnread } from "./inbox-local-state.ts";
import { formatSnoozeUntilShort } from "./types.ts";
import {
  notifyWithUndo,
  type RollbackConflictPrompt,
  useBoundItemMutation,
} from "./useInboxPopoverState.ts";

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
}

interface TriageHelpers {
  readonly advanceSelectionIfActive: (removedItemId: string) => void;
  readonly animateTriageExit: (itemId: string, docId?: DocumentId) => void;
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

function useDocIdWrapMutation<TData>(
  base: UseMutationResult<TData, Error, { readonly docId: DocumentId; readonly itemId: string }>,
  prefix: "clip" | "rev",
  resolveDocItemId: (docId: DocumentId, prefix?: "clip" | "rev") => string,
) {
  const resolveVars = useCallback(
    (arg: DocumentId | { readonly docId: DocumentId; readonly itemId?: string | undefined }) => {
      const docId = typeof arg === "string" ? arg : arg.docId;
      return { docId, itemId: (typeof arg === "string" ? undefined : arg.itemId) ?? resolveDocItemId(docId, prefix) };
    },
    [prefix, resolveDocItemId],
  );
  return useBoundItemMutation(base, resolveVars);
}

function useInboxClipMutations(ctx: InboxTriageMutationsOptions, helpers: TriageHelpers) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const { advanceSelectionIfActive, animateTriageExit, invalidateAllTriageQueries, resolveDocItemId, setSelectedItemId } = helpers;

  const moveToSpaceBase = useMutation({
    mutationFn: (v: { readonly doc: DocumentSummary; readonly spaceId: SpaceId; readonly itemId: string }) =>
      client.documents.update(v.doc.id, { spaceId: v.spaceId, triage: { archived: true } }),
    onSuccess: (updated, v) => {
      advanceSelectionIfActive(v.itemId);
      animateTriageExit(v.itemId, updated.id);
      inkadeNotifier.success(t("inbox.movedToSpace"), updated.title);
    },
    onError: (err) => inkadeNotifier.error(t("inbox.moveFailed"), err),
  });
  const resolveMoveVars = useCallback(
    (v: { readonly doc: DocumentSummary; readonly spaceId: SpaceId; readonly itemId?: string | undefined }) => ({
      ...v,
      itemId: v.itemId ?? resolveDocItemId(v.doc.id, "clip"),
    }),
    [resolveDocItemId],
  );
  const moveToSpaceMutation = useBoundItemMutation(moveToSpaceBase, resolveMoveVars);

  const archiveOutBase = useMutation({
    mutationFn: async (v: { readonly doc: DocumentSummary; readonly itemId: string }) => {
      const targetSpaceId = v.doc.spaceId === ctx.inboxSpaceId ? ctx.researchSpaceId : v.doc.spaceId;
      const updated = await client.documents.update(v.doc.id, { spaceId: targetSpaceId, triage: { archived: true } });
      return { updated, originalDoc: v.doc };
    },
    onSuccess: ({ updated, originalDoc }, v) => {
      advanceSelectionIfActive(v.itemId);
      animateTriageExit(v.itemId, updated.id);
      notifyWithUndo(
        t("inbox.archivedToast"),
        async () => {
          await client.documents.update(originalDoc.id, {
            spaceId: originalDoc.spaceId,
            triage: { archived: originalDoc.triage?.archived ?? false },
          });
          invalidateAllTriageQueries(originalDoc.id);
          setSelectedItemId(v.itemId);
          inkadeNotifier.success(t("inbox.restoredClip"), originalDoc.title);
        },
        updated.title,
      );
    },
    onError: (err) => inkadeNotifier.error(t("inbox.archiveFailed"), err),
  });
  const archiveOutMutation = useDocWrapMutation(archiveOutBase, resolveDocItemId);

  const snoozeItemBase = useMutation({
    mutationFn: async (v: { readonly item: UnifiedInboxEntry; readonly untilIso: string | null; readonly itemId: string }) => {
      if (v.item.kind === "clip" || v.item.kind === "digest") {
        await client.documents.update(v.item.doc.id, { triage: { snoozedUntil: v.untilIso } });
      } else {
        setBindingInboxSnooze(v.item.id, v.untilIso);
      }
      return v;
    },
    onSuccess: ({ item, untilIso, itemId }) => {
      ctx.setSnoozePopoverOpen(false);
      advanceSelectionIfActive(itemId);
      if (item.kind === "clip" || item.kind === "digest") animateTriageExit(itemId, item.doc.id);
      inkadeNotifier.success(
        untilIso ? t("inbox.snoozedToast", { until: formatSnoozeUntilShort(untilIso) }) : t("inbox.wokenToast"),
      );
    },
    onError: (err) => inkadeNotifier.error(t("inbox.snoozeFailed"), err),
  });
  const resolveSnoozeVars = useCallback(
    (v: { readonly item: UnifiedInboxEntry; readonly untilIso: string | null; readonly itemId?: string | undefined }) => ({
      ...v,
      itemId: v.itemId ?? v.item.id,
    }),
    [],
  );
  const snoozeItemMutation = useBoundItemMutation(snoozeItemBase, resolveSnoozeVars);

  const toggleUnreadMutation = useMutation({
    mutationFn: async (item: UnifiedInboxEntry) => {
      const nextUnread = !item.unread;
      if (item.kind === "clip" || item.kind === "digest") {
        await client.documents.update(item.doc.id, { triage: { markedUnread: nextUnread } });
        return { nextUnread, docId: item.doc.id };
      }
      setBindingInboxUnread(item.id, nextUnread);
      return { nextUnread, docId: undefined };
    },
    onSuccess: ({ nextUnread, docId }) => {
      if (docId) invalidateAllTriageQueries(docId);
      inkadeNotifier.success(nextUnread ? t("inbox.markedUnreadToast") : t("inbox.markedReadToast"));
    },
    onError: (err) => inkadeNotifier.error(t("inbox.unreadToggleFailed"), err),
  });

  const clearReadMutation = useMutation({
    mutationFn: async () => {
      const readClips = ctx.unifiedItems.filter(
        (item): item is Extract<UnifiedInboxEntry, { kind: "clip" }> => item.kind === "clip" && !item.unread,
      );
      const committedSnapshots: DocumentSummary[] = [];
      try {
        for (const entry of readClips) {
          const targetSpaceId = entry.doc.spaceId === ctx.inboxSpaceId ? ctx.researchSpaceId : entry.doc.spaceId;
          await client.documents.update(entry.doc.id, { spaceId: targetSpaceId, triage: { archived: true } });
          committedSnapshots.push(entry.doc);
        }
        return committedSnapshots;
      } catch (err) {
        if (committedSnapshots.length > 0) {
          const rollbackResults = await Promise.allSettled(
            committedSnapshots.map((orig) =>
              client.documents.update(orig.id, {
                spaceId: orig.spaceId,
                triage: { archived: orig.triage?.archived ?? false },
              }),
            ),
          );
          const failedRollbacks = rollbackResults.filter((r) => r.status === "rejected").length;
          invalidateAllTriageQueries();
          if (failedRollbacks > 0) {
            const reason = err instanceof Error ? err.message : String(err);
            throw new Error(
              t("inbox.clearReadPartialRollbackFailed", {
                failed: failedRollbacks,
                total: committedSnapshots.length,
                reason,
              }),
            );
          }
        } else {
          invalidateAllTriageQueries();
        }
        throw err;
      }
    },
    onSuccess: (snapshots) => {
      if (snapshots.length === 0) {
        inkadeNotifier.success(t("inbox.clearReadNone"));
        return;
      }
      invalidateAllTriageQueries();
      notifyWithUndo(t("inbox.clearedReadToast", { count: snapshots.length }), async () => {
        await Promise.all(
          snapshots.map((orig) =>
            client.documents.update(orig.id, {
              spaceId: orig.spaceId,
              triage: { archived: orig.triage?.archived ?? false },
            }),
          ),
        );
        invalidateAllTriageQueries();
        inkadeNotifier.success(t("inbox.restoredClip"));
      });
    },
    onError: (err) => inkadeNotifier.error(t("inbox.archiveFailed"), err),
  });

  const convertToArticleBase = useMutation({
    mutationFn: async (v: { readonly doc: DocumentSummary | DocumentRecord; readonly itemId: string }) => {
      const fullDoc = "contentMarkdown" in v.doc ? v.doc : await client.documents.get(v.doc.id);
      const article = await client.documents.create({
        spaceId: ctx.researchSpaceId,
        kind: "article",
        title: fullDoc.title,
        contentMarkdown: fullDoc.contentMarkdown || `# ${fullDoc.title}\n\n`,
        tags: [...fullDoc.tags],
        ...(fullDoc.sourceUrl ? { sourceUrl: fullDoc.sourceUrl } : {}),
      });
      try {
        await client.documents.trash(fullDoc.id);
      } catch (trashErr) {
        try {
          await client.documents.delete(article.id, { hard: true });
        } catch {
          try {
            await client.documents.trash(article.id);
          } catch {
            // Best-effort cleanup; original trash failure still surfaces below.
          }
        }
        invalidateAllTriageQueries(fullDoc.id);
        throw trashErr;
      }
      return { article, origId: fullDoc.id };
    },
    onSuccess: ({ article, origId }, v) => {
      advanceSelectionIfActive(v.itemId);
      animateTriageExit(v.itemId, origId);
      const space = ctx.spaces.find((s) => s.id === ctx.researchSpaceId)?.name ?? ctx.researchSpaceId;
      inkadeNotifier.success(t("inbox.convertedToArticle"), t("inbox.promotedStayToast", { title: article.title, space }));
    },
    onError: (err) => inkadeNotifier.error(t("inbox.convertFailed"), err),
  });
  const convertToArticleMutation = useDocWrapMutation(convertToArticleBase, resolveDocItemId);

  return { moveToSpaceMutation, archiveOutMutation, snoozeItemMutation, toggleUnreadMutation, clearReadMutation, convertToArticleMutation };
}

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

function useInboxReviewAndBatchMutations(ctx: InboxTriageMutationsOptions, helpers: TriageHelpers) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const { advanceSelectionIfActive, animateTriageExit, invalidateAllTriageQueries, resolveDocItemId, setSelectedItemId } = helpers;

  const trashBase = useMutation({
    mutationFn: (v: { readonly docId: DocumentId; readonly itemId: string }) => client.documents.trash(v.docId),
    onSuccess: (trashed, v) => {
      advanceSelectionIfActive(v.itemId);
      animateTriageExit(v.itemId, trashed.id);
      notifyWithUndo(t("inbox.removedClip", { title: trashed.title }), async () => {
        await client.documents.restore(trashed.id);
        invalidateAllTriageQueries(trashed.id);
        setSelectedItemId(v.itemId);
        inkadeNotifier.success(t("inbox.restoredClip"), trashed.title);
      });
    },
    onError: (err) => inkadeNotifier.error(t("inbox.trashFailed"), err),
  });
  const trashMutation = useDocIdWrapMutation(trashBase, "clip", resolveDocItemId);

  const applyReviewBase = useMutation({
    mutationFn: async (v: { readonly doc: DocumentRecord; readonly resolvedMarkdown: string; readonly itemId: string }) =>
      v.resolvedMarkdown !== v.doc.contentMarkdown
        ? client.documents.update(v.doc.id, {
            contentMarkdown: v.resolvedMarkdown,
            unreadAgentUpdate: false,
            expectedVersion: v.doc.version,
            changeSummary: t("reviewCenter.reviewAppliedToast"),
          })
        : client.documents.markAgentUpdateRead(v.doc.id),
    onSuccess: (updated, v) => {
      advanceSelectionIfActive(v.itemId);
      invalidateAllTriageQueries(updated.id);
      inkadeNotifier.success(t("reviewCenter.reviewAppliedToast"));
    },
    onError: (err) => inkadeNotifier.error(t("reviewCenter.reviewApplyFailed"), err),
  });
  const resolveApplyReview = useCallback(
    (v: { readonly doc: DocumentRecord; readonly resolvedMarkdown: string; readonly itemId?: string | undefined }) => ({
      ...v,
      itemId: v.itemId ?? resolveDocItemId(v.doc.id, "rev"),
    }),
    [resolveDocItemId],
  );
  const applyReviewMutation = useBoundItemMutation(applyReviewBase, resolveApplyReview);

  const markReadBase = useMutation({
    mutationFn: (v: { readonly docId: DocumentId; readonly itemId: string }) => client.documents.acknowledgeSilent(v.docId),
    onSuccess: (updated, v) => {
      advanceSelectionIfActive(v.itemId);
      invalidateAllTriageQueries(updated.id);
      inkadeNotifier.success(t("reviewCenter.reviewMarkedReadToast"));
    },
    onError: (err) => inkadeNotifier.error(t("reviewCenter.reviewApplyFailed"), err),
  });
  const markReadMutation = useDocIdWrapMutation(markReadBase, "rev", resolveDocItemId);

  const undoBatchBase = useMutation({
    mutationFn: (v: UndoBatchVars) =>
      client.auditLogs.rollbackBatch(v.batchId, v.force ? { force: true } : undefined),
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
  });
  const { selectedItem, filteredItems, unifiedItems, snoozedItems } = ctx;
  const resolveUndoBatch = useCallback(
    (v: UndoBatchVars) => resolveDigestBatchTarget(selectedItem, [filteredItems, unifiedItems, snoozedItems], v),
    [filteredItems, selectedItem, snoozedItems, unifiedItems],
  );
  const undoBatchMutation = useBoundItemMutation(undoBatchBase, resolveUndoBatch);

  const saveQuickEditMutation = useMutation({
    mutationFn: (v: {
      readonly doc: DocumentRecord;
      readonly title: string;
      readonly contentMarkdown: string;
    }) =>
      client.documents.update(v.doc.id, {
        title: v.title,
        contentMarkdown: v.contentMarkdown,
        expectedVersion: v.doc.version,
      }),
    onSuccess: (updated) => {
      invalidateAllTriageQueries(updated.id);
      inkadeNotifier.success(t("inbox.quickEditSavedToast"));
    },
    onError: (err) => inkadeNotifier.error(t("inbox.quickEditFailed"), err),
  });

  const saveTriageNoteMutation = useMutation({
    mutationFn: (v: { readonly docId: DocumentId; readonly noteMarkdown: string | null }) =>
      client.documents.update(v.docId, {
        triage: { noteMarkdown: v.noteMarkdown },
      }),
    onSuccess: (updated) => {
      invalidateAllTriageQueries(updated.id);
      inkadeNotifier.success(t("inbox.triageNoteSavedToast"));
    },
    onError: (err) => inkadeNotifier.error(t("inbox.triageNoteFailed"), err),
  });

  return {
    trashMutation,
    applyReviewMutation,
    markReadMutation,
    undoBatchMutation,
    saveQuickEditMutation,
    saveTriageNoteMutation,
  };
}

/** Provides document triage mutations and selection-advance helpers with eager itemId binding. */
export function useInboxTriageMutations(ctx: InboxTriageMutationsOptions) {
  const { selectedItemIdRef, setSelectedItemId, filteredItems, selectedItem, unifiedItems, snoozedItems } = ctx;
  const advanceSelectionIfActive = useCallback(
    (removedItemId: string): void => {
      if (selectedItemIdRef.current !== removedItemId) return;
      const idx = filteredItems.findIndex((item) => item.id === removedItemId);
      const next =
        idx === -1 ? (filteredItems[0] ?? null) : (filteredItems[idx + 1] ?? filteredItems[idx - 1] ?? null);
      setSelectedItemId(next ? next.id : null);
    },
    [filteredItems, selectedItemIdRef, setSelectedItemId],
  );
  const resolveDocItemId = useCallback(
    (docId: DocumentId, fallbackPrefix: "clip" | "rev" = "clip"): string => {
      if (selectedItem && (selectedItem.kind === "clip" || selectedItem.kind === "digest") && selectedItem.doc.id === docId) {
        return selectedItem.id;
      }
      for (const list of [filteredItems, unifiedItems, snoozedItems]) {
        const match = list.find((e) => (e.kind === "clip" || e.kind === "digest") && e.doc.id === docId);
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
  return { advanceSelectionIfActive, ...useInboxClipMutations(ctx, helpers), ...useInboxReviewAndBatchMutations(ctx, helpers) };
}
