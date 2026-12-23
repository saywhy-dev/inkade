import { stripTagPrefix, type DocumentId, type DocumentSummary, type SpaceId, SYNC_LIFECYCLE_TRANSITIONS } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import {
  useInkadeMutation,
  useLocalFirstPatchDocumentMeta,
  useLocalFirstTrashRestoreDocument,
  useOptionalSyncEngine,
} from "@inkade/client-runtime";
import { presentUserFacingError } from "@inkade/ui";
import { useQueryClient } from "@tanstack/react-query";
import { inkadeNotifier } from "../../shell/notifier.ts";
import {
  isDocumentVersionConflict,
  readCachedDocumentVersion,
} from "../../shell/document-version-guard.ts";

export interface UseLibraryBulkMutationsOptions {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly selectedDocs: readonly DocumentSummary[];
  readonly selectedDocId: DocumentId | null;
  readonly onClearSelection: () => void;
  readonly onClearSelectedDoc: () => void;
  readonly onBulkTagApplied: () => void;
}

function useLibraryBulkAddTagMutation({
  t,
  selectedDocs,
  onClearSelection,
  onBulkTagApplied,
}: Pick<
  UseLibraryBulkMutationsOptions,
  "t" | "selectedDocs" | "onClearSelection" | "onBulkTagApplied"
>) {
  const syncCtx = useOptionalSyncEngine();
  const localPatchMeta = useLocalFirstPatchDocumentMeta();
  const queryClient = useQueryClient();

  return useInkadeMutation<{ readonly cleanTags: readonly string[]; readonly count: number }, readonly string[]>(
    {
      mutationFn: async (_client, rawTags) => {
        const cleanTags = [...new Set(rawTags.map(stripTagPrefix).filter(Boolean))];
        if (cleanTags.length === 0) return { cleanTags: [], count: 0 };
        const targets = selectedDocs;
        await Promise.all(
          targets.map((doc) => {
            const missingTags = cleanTags.filter((tag) => !doc.tags.includes(tag));
            if (missingTags.length === 0) return Promise.resolve();
            const expectedVersion = readCachedDocumentVersion(queryClient, doc.id) ?? doc.version;
            return localPatchMeta.mutateAsync({
              documentId: doc.id,
              addTags: missingTags,
              ...(expectedVersion !== undefined ? { expectedVersion } : {}),
            });
          }),
        );
        return { cleanTags, count: targets.length };
      },
      onSuccessInvalidate: ({ data, queryClient: qc }) =>
        data.cleanTags.length > 0 && !syncCtx?.engine ? inkadeInvalidations.documentChanged(qc) : [],
    },
    {
      networkMode: "always",
      onSuccess: ({ cleanTags, count }) => {
        if (cleanTags.length === 0) return;
        onBulkTagApplied();
        onClearSelection();
        inkadeNotifier.success(t("library.bulkTaggedToast", { tag: cleanTags.join(", "), count }));
      },
      onError: (err) => {
        if (isDocumentVersionConflict(err)) {
          // local-first-document-meta already converged each conflicted doc on 409.
          presentUserFacingError(undefined, {
            notifier: inkadeNotifier,
            title: t("document.conflictToastTitle"),
            fallbackDescription: t("document.conflictToastDesc"),
          });
          return;
        }
        inkadeNotifier.error(t("library.bulkActionFailed"), err);
      },
    },
  );
}

function useLibraryBulkMetaMutations({
  t,
  selectedDocs,
  onClearSelection,
  onBulkTagApplied,
}: UseLibraryBulkMutationsOptions) {
  const syncCtx = useOptionalSyncEngine();
  const localPatchMeta = useLocalFirstPatchDocumentMeta();
  const bulkAddTagMutation = useLibraryBulkAddTagMutation({
    t,
    selectedDocs,
    onClearSelection,
    onBulkTagApplied,
  });

  const bulkMoveSpaceMutation = useInkadeMutation<number, SpaceId>(
    {
      mutationFn: async (_client, targetSpaceId) => {
        const targets = selectedDocs;
        await Promise.all(
          targets.map((doc) =>
            localPatchMeta.mutateAsync({ documentId: doc.id, spaceId: targetSpaceId }),
          ),
        );
        return targets.length;
      },
      onSuccessInvalidate: ({ queryClient }) =>
        syncCtx?.engine ? [] : inkadeInvalidations.documentChanged(queryClient),
    },
    {
      networkMode: "always",
      onSuccess: (count) => {
        onClearSelection();
        inkadeNotifier.success(t("library.bulkMovedToast", { count }));
      },
      onError: (err) => inkadeNotifier.error(t("library.bulkActionFailed"), err),
    },
  );

  const bulkPinMutation = useInkadeMutation<number, boolean>(
    {
      mutationFn: async (_client, nextPinned) => {
        const targets = selectedDocs;
        await Promise.all(
          targets.map((doc) =>
            localPatchMeta.mutateAsync({ documentId: doc.id, pinned: nextPinned }),
          ),
        );
        return targets.length;
      },
      onSuccessInvalidate: ({ queryClient }) =>
        syncCtx?.engine ? [] : inkadeInvalidations.documentChanged(queryClient),
    },
    {
      networkMode: "always",
      onSuccess: (count) => {
        onClearSelection();
        inkadeNotifier.success(t("library.bulkPinnedToast", { count }));
      },
      onError: (err) => inkadeNotifier.error(t("library.bulkActionFailed"), err),
    },
  );

  return { bulkMoveSpaceMutation, bulkAddTagMutation, bulkPinMutation };
}

function useLibraryBulkTrashMutation({
  t,
  selectedDocs,
  selectedDocId,
  onClearSelection,
  onClearSelectedDoc,
}: UseLibraryBulkMutationsOptions) {
  const syncCtx = useOptionalSyncEngine();
  const localTrashRestore = useLocalFirstTrashRestoreDocument();

  const bulkRestoreMutation = useInkadeMutation<void, readonly DocumentId[]>(
    {
      mutationFn: async (_client, ids) => {
        await Promise.all(
          ids.map((id) => localTrashRestore.mutateAsync({ documentId: id, action: SYNC_LIFECYCLE_TRANSITIONS.byKey.Restore })),
        );
      },
      onSuccessInvalidate: ({ queryClient }) =>
        syncCtx?.engine ? [] : inkadeInvalidations.documentChanged(queryClient),
    },
    { networkMode: "always" },
  );

  return useInkadeMutation<readonly DocumentId[], void>(
    {
      mutationFn: async () => {
        const ids = selectedDocs.map((d) => d.id);
        await Promise.all(
          ids.map((id) => localTrashRestore.mutateAsync({ documentId: id, action: SYNC_LIFECYCLE_TRANSITIONS.byKey.Trash })),
        );
        return ids;
      },
      onSuccessInvalidate: ({ queryClient }) =>
        syncCtx?.engine ? [] : inkadeInvalidations.documentChanged(queryClient),
    },
    {
      networkMode: "always",
      onSuccess: (ids) => {
        const idSet = new Set(ids);
        onClearSelection();
        if (selectedDocId && idSet.has(selectedDocId)) onClearSelectedDoc();
        inkadeNotifier.withUndo({
          title: t("library.bulkTrashedToast", { count: ids.length }),
          onUndo: async () => {
            await bulkRestoreMutation.mutateAsync(ids);
            inkadeNotifier.success(t("library.bulkRestoredToast", { count: ids.length }));
          },
        });
      },
      onError: (err) => inkadeNotifier.error(t("library.bulkActionFailed"), err),
    },
  );
}

export function useLibraryBulkMutations(options: UseLibraryBulkMutationsOptions) {
  const bulkMeta = useLibraryBulkMetaMutations(options);
  const bulkTrashMutation = useLibraryBulkTrashMutation(options);
  return { ...bulkMeta, bulkTrashMutation };
}
