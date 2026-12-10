import { stripTagPrefix, type DocumentId, type DocumentSummary, type SpaceId } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import {
  useInkadeMutation,
  useLocalFirstPatchDocumentMeta,
  useLocalFirstTrashRestoreDocument,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import { inkadeNotifier } from "../../shell/notifier.ts";
import {
  isDocumentVersionConflict,
  readCachedDocumentVersion,
  refreshDocumentsAfterVersionConflict,
} from "../../shell/document-version-guard.ts";
import { runLibraryWriteWithLocalFallback } from "./library-mutation-helpers.ts";

export interface UseLibraryBulkMutationsOptions {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly selectedDocs: readonly DocumentSummary[];
  readonly selectedDocId: DocumentId | null;
  readonly studioDocId: DocumentId | null;
  readonly onClearSelection: () => void;
  readonly onClearSelectedDoc: () => void;
  readonly onClearStudioDoc: () => void;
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

  return useInkadeMutation<{ readonly cleanTag: string; readonly count: number }, string>(
    {
      mutationFn: async (client, rawTag) => {
        const cleanTag = stripTagPrefix(rawTag);
        if (!cleanTag) return { cleanTag: "", count: 0 };
        const targets = selectedDocs;
        await Promise.all(
          targets.map((doc) => {
            if (doc.tags.includes(cleanTag)) return Promise.resolve();
            const expectedVersion = readCachedDocumentVersion(queryClient, doc.id) ?? doc.version;
            return runLibraryWriteWithLocalFallback<unknown>({
              engine: syncCtx?.engine,
              runOnline: () =>
                client.documents.update(doc.id, {
                  tags: [...doc.tags, cleanTag],
                  ...(expectedVersion !== undefined ? { expectedVersion } : {}),
                }),
              runLocalFirst: () =>
                localPatchMeta.mutateAsync({
                  documentId: doc.id,
                  addTags: [cleanTag],
                  ...(expectedVersion !== undefined ? { expectedVersion } : {}),
                }),
            });
          }),
        );
        return { cleanTag, count: targets.length };
      },
      onSuccessInvalidate: ({ data, queryClient: qc }) =>
        data.cleanTag ? inkadeInvalidations.documentChanged(qc) : [],
    },
    {
      networkMode: "always",
      onSuccess: ({ cleanTag, count }) => {
        if (!cleanTag) return;
        onBulkTagApplied();
        onClearSelection();
        inkadeNotifier.success(t("library.bulkTaggedToast", { tag: cleanTag, count }));
      },
      onError: async (err) => {
        if (isDocumentVersionConflict(err)) {
          await refreshDocumentsAfterVersionConflict({
            queryClient,
            documentIds: selectedDocs.map((doc) => doc.id),
            t,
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
      mutationFn: async (client, targetSpaceId) => {
        const targets = selectedDocs;
        await Promise.all(
          targets.map((doc) =>
            runLibraryWriteWithLocalFallback<unknown>({
              engine: syncCtx?.engine,
              runOnline: () => client.documents.update(doc.id, { spaceId: targetSpaceId }),
              runLocalFirst: () =>
                localPatchMeta.mutateAsync({ documentId: doc.id, spaceId: targetSpaceId }),
            }),
          ),
        );
        return targets.length;
      },
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.documentChanged(queryClient),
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
      mutationFn: async (client, nextPinned) => {
        const targets = selectedDocs;
        await Promise.all(
          targets.map((doc) =>
            runLibraryWriteWithLocalFallback<unknown>({
              engine: syncCtx?.engine,
              runOnline: () => client.documents.update(doc.id, { pinned: nextPinned }),
              runLocalFirst: () =>
                localPatchMeta.mutateAsync({ documentId: doc.id, pinned: nextPinned }),
            }),
          ),
        );
        return targets.length;
      },
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.documentChanged(queryClient),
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
  studioDocId,
  onClearSelection,
  onClearSelectedDoc,
  onClearStudioDoc,
}: UseLibraryBulkMutationsOptions) {
  const syncCtx = useOptionalSyncEngine();
  const localTrashRestore = useLocalFirstTrashRestoreDocument();

  const bulkRestoreMutation = useInkadeMutation<void, readonly DocumentId[]>(
    {
      mutationFn: async (client, ids) => {
        await Promise.all(
          ids.map((id) =>
            runLibraryWriteWithLocalFallback<unknown>({
              engine: syncCtx?.engine,
              runOnline: () => client.documents.restore(id),
              runLocalFirst: () =>
                localTrashRestore.mutateAsync({ documentId: id, action: "restore" }),
            }),
          ),
        );
      },
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.documentChanged(queryClient),
    },
    { networkMode: "always" },
  );

  return useInkadeMutation<readonly DocumentId[], void>(
    {
      mutationFn: async (client) => {
        const ids = selectedDocs.map((d) => d.id);
        await Promise.all(
          ids.map((id) =>
            runLibraryWriteWithLocalFallback<unknown>({
              engine: syncCtx?.engine,
              runOnline: () => client.documents.trash(id),
              runLocalFirst: () =>
                localTrashRestore.mutateAsync({ documentId: id, action: "trash" }),
            }),
          ),
        );
        return ids;
      },
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.documentChanged(queryClient),
    },
    {
      networkMode: "always",
      onSuccess: (ids) => {
        const idSet = new Set(ids);
        onClearSelection();
        if (selectedDocId && idSet.has(selectedDocId)) onClearSelectedDoc();
        if (studioDocId && idSet.has(studioDocId)) onClearStudioDoc();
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
