import type { DocumentId, DocumentRecord, DocumentSummary, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeMutation,
  useLocalFirstCreateDocument,
  useLocalFirstPatchDocumentMeta,
  useLocalFirstTrashRestoreDocument,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import type { UseMutationResult } from "@tanstack/react-query";
import type React from "react";
import { useCallback } from "react";
import { inkadeNotifier } from "../shell/notifier.ts";
import type { UnifiedInboxEntry } from "./inbox-engine.ts";
import { isDocBackedInboxItem } from "./inbox-kind-registry.ts";
import { setBindingInboxSnooze, setBindingInboxUnread } from "./inbox-local-state.ts";
import { formatSnoozeUntilShort } from "./inbox-presenter.ts";
import { notifyWithUndo, type RollbackConflictPrompt, useBoundItemMutation } from "./useInboxPopoverState.ts";
import { useInboxReviewAndBatchMutations } from "./useInboxReviewMutations.ts";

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
        if (syncCtx?.engine) {
          const res = await patchDocMeta.mutateAsync({ documentId: v.doc.id, spaceId: v.spaceId, triagePatch: { archived: true } });
          return { id: res.document?.id ?? v.doc.id, title: res.document?.title ?? v.doc.title };
        }
        return client.documents.update(v.doc.id, { spaceId: v.spaceId, triage: { archived: true } });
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
    { readonly updated: { readonly id: DocumentId; readonly title: string }; readonly originalDoc: DocumentSummary },
    { readonly doc: DocumentSummary; readonly itemId: string }
  >(
    {
      mutationFn: async (client, v) => {
        const targetSpaceId = v.doc.spaceId === ctx.inboxSpaceId ? ctx.researchSpaceId : v.doc.spaceId;
        if (syncCtx?.engine) {
          const res = await patchDocMeta.mutateAsync({ documentId: v.doc.id, spaceId: targetSpaceId, triagePatch: { archived: true } });
          return { updated: { id: res.document?.id ?? v.doc.id, title: res.document?.title ?? v.doc.title }, originalDoc: v.doc };
        }
        const updated = await client.documents.update(v.doc.id, { spaceId: targetSpaceId, triage: { archived: true } });
        return { updated, originalDoc: v.doc };
      },
    },
    {
      networkMode: "always",
      onSuccess: ({ updated, originalDoc }, v) => {
        advanceSelectionIfActive(v.itemId);
        animateTriageExit(v.itemId, updated.id, { skipInvalidate: Boolean(syncCtx?.engine) });
        notifyWithUndo(
          t("inbox.archivedToast"),
          async () => {
            await patchDocMeta.mutateAsync({
              documentId: originalDoc.id,
              spaceId: originalDoc.spaceId,
              triagePatch: { archived: originalDoc.triage?.archived ?? false },
            });
            if (!syncCtx?.engine) invalidateAllTriageQueries(originalDoc.id);
            setSelectedItemId(v.itemId);
            inkadeNotifier.success(t("inbox.restoredClip"), originalDoc.title);
          },
          updated.title,
        );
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
  const patchDocMeta = useLocalFirstPatchDocumentMeta();

  const snoozeItemBase = useInkadeMutation<
    {
      readonly item: UnifiedInboxEntry;
      readonly untilIso: string | null;
      readonly prevSnoozedUntil: string | null;
      readonly itemId: string;
    },
    { readonly item: UnifiedInboxEntry; readonly untilIso: string | null; readonly itemId: string }
  >(
    {
      mutationFn: async (_client, v) => {
        const prevSnoozedUntil = v.item.snoozedUntil;
        if (isDocBackedInboxItem(v.item)) {
          await patchDocMeta.mutateAsync({ documentId: v.item.doc.id, triagePatch: { snoozedUntil: v.untilIso } });
        } else {
          setBindingInboxSnooze(v.item.id, v.untilIso);
        }
        return { ...v, prevSnoozedUntil };
      },
    },
    {
      networkMode: "always",
      onSuccess: ({ item, untilIso, prevSnoozedUntil, itemId }) => {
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
              await patchDocMeta.mutateAsync({
                documentId: item.doc.id,
                triagePatch: { snoozedUntil: prevSnoozedUntil },
              });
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
    { readonly nextUnread: boolean; readonly docId: DocumentId | undefined },
    UnifiedInboxEntry
  >(
    {
      mutationFn: async (_client, item) => {
        const nextUnread = !item.unread;
        if (isDocBackedInboxItem(item)) {
          await patchDocMeta.mutateAsync({ documentId: item.doc.id, triagePatch: { markedUnread: nextUnread } });
          return { nextUnread, docId: item.doc.id };
        }
        setBindingInboxUnread(item.id, nextUnread);
        return { nextUnread, docId: undefined };
      },
    },
    {
      networkMode: "always",
      onSuccess: ({ nextUnread, docId }) => {
        if (docId && !syncCtx?.engine) helpers.invalidateAllTriageQueries(docId);
        inkadeNotifier.success(nextUnread ? t("inbox.markedUnreadToast") : t("inbox.markedReadToast"));
      },
      onError: (err) => inkadeNotifier.error(t("inbox.unreadToggleFailed"), err),
    },
  );

  return { snoozeItemMutation: useBoundItemMutation(snoozeItemBase, resolveSnoozeVars), toggleUnreadMutation };
}

function useInboxClearReadMutation(ctx: InboxTriageMutationsOptions, helpers: TriageHelpers) {
  const { t } = useInkadeTranslation();
  const syncCtx = useOptionalSyncEngine();
  const patchDocMeta = useLocalFirstPatchDocumentMeta();
  const { invalidateAllTriageQueries } = helpers;

  return useInkadeMutation<DocumentSummary[], void>(
    {
      mutationFn: async () => {
        const readClips = ctx.unifiedItems.filter(
          (item): item is Extract<UnifiedInboxEntry, { kind: "clip" }> => item.kind === "clip" && !item.unread,
        );
        const committed: DocumentSummary[] = [];
        try {
          for (const entry of readClips) {
            const targetSpaceId = entry.doc.spaceId === ctx.inboxSpaceId ? ctx.researchSpaceId : entry.doc.spaceId;
            await patchDocMeta.mutateAsync({ documentId: entry.doc.id, spaceId: targetSpaceId, triagePatch: { archived: true } });
            committed.push(entry.doc);
          }
          return committed;
        } catch (err) {
          if (committed.length > 0) {
            const results = await Promise.allSettled(
              committed.map((orig) =>
                patchDocMeta.mutateAsync({ documentId: orig.id, spaceId: orig.spaceId, triagePatch: { archived: orig.triage?.archived ?? false } }),
              ),
            );
            const failed = results.filter((r) => r.status === "rejected").length;
            if (!syncCtx?.engine) invalidateAllTriageQueries();
            if (failed > 0) {
              throw new Error(t("inbox.clearReadPartialRollbackFailed", { failed, total: committed.length, reason: err instanceof Error ? err.message : String(err) }));
            }
          } else if (!syncCtx?.engine) {
            invalidateAllTriageQueries();
          }
          throw err;
        }
      },
    },
    {
      networkMode: "always",
      onSuccess: (snapshots) => {
        if (snapshots.length === 0) {
          inkadeNotifier.success(t("inbox.clearReadNone"));
          return;
        }
        if (!syncCtx?.engine) invalidateAllTriageQueries();
        notifyWithUndo(t("inbox.clearedReadToast", { count: snapshots.length }), async () => {
          await Promise.all(
            snapshots.map((orig) =>
              patchDocMeta.mutateAsync({ documentId: orig.id, spaceId: orig.spaceId, triagePatch: { archived: orig.triage?.archived ?? false } }),
            ),
          );
          if (!syncCtx?.engine) invalidateAllTriageQueries();
          inkadeNotifier.success(t("inbox.restoredClip"));
        });
      },
      onError: (err) => inkadeNotifier.error(t("inbox.archiveFailed"), err),
    },
  );
}

function useInboxConvertToArticleMutation(ctx: InboxTriageMutationsOptions, helpers: TriageHelpers) {
  const { t } = useInkadeTranslation();
  const syncCtx = useOptionalSyncEngine();
  const createDoc = useLocalFirstCreateDocument();
  const trashRestore = useLocalFirstTrashRestoreDocument();

  const convertBase = useInkadeMutation<
    { readonly article: DocumentRecord; readonly origId: DocumentId },
    { readonly doc: DocumentSummary | DocumentRecord; readonly itemId: string }
  >(
    {
      mutationFn: async (client, v) => {
        const fullDoc = "contentMarkdown" in v.doc ? v.doc : await client.documents.get(v.doc.id);
        const { document: article } = await createDoc.mutateAsync({
          spaceId: ctx.researchSpaceId,
          kind: "article",
          title: fullDoc.title,
          contentMarkdown: fullDoc.contentMarkdown || `# ${fullDoc.title}\n\n`,
          tags: [...fullDoc.tags],
          ...(fullDoc.sourceUrl ? { sourceUrl: fullDoc.sourceUrl } : {}),
        });
        try {
          await trashRestore.mutateAsync({ documentId: fullDoc.id, action: "trash" });
        } catch (trashErr) {
          try {
            await client.documents.delete(article.id, { hard: true });
          } catch {
            try {
              await trashRestore.mutateAsync({ documentId: article.id, action: "trash" });
            } catch {
              // Best-effort cleanup; original trash failure still surfaces below.
            }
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
    ...useInboxSnoozeAndUnreadMutations(ctx, helpers),
    clearReadMutation: useInboxClearReadMutation(ctx, helpers),
    convertToArticleMutation: useInboxConvertToArticleMutation(ctx, helpers),
    ...useInboxReviewAndBatchMutations(ctx, helpers),
  };
}
