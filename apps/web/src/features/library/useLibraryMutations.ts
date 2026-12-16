import type {
  DocumentId,
  DocumentRecord,
  DocumentSummary,
  SavedView,
  SavedViewDisplayMode,
  SavedViewFilter,
  SavedViewSortRule,
  SpaceId,
  TaskPriority,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import {
  useInkadeClient,
  useInkadeMutation,
  useLocalFirstPatchDocumentMeta,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import { inkadeNotifier } from "../shell/notifier.ts";
import {
  isDocumentVersionConflict,
  recoverFromDocumentVersionConflict,
} from "../shell/document-version-guard.ts";
import { enqueueLibraryDocumentWrite } from "./hooks/library-doc-write-queue.ts";
import {
  applyTagChanges,
  readFreshestLibrarySnapshot,
  readFreshestLibraryVersion,
  writeCachedLibraryDocumentUpdate,
  writeCachedLibrarySnapshot,
} from "./hooks/library-inline-snapshots.ts";
import { writeLibraryPropertiesInline } from "./hooks/library-inline-writes.ts";
import { buildTagsDiffPatch, runOnlineWithLocalFirstFallback } from "../shared/mutation-helpers.ts";
import { useLibraryBulkMutations } from "./hooks/useLibraryBulkMutations.ts";

export interface UseLibraryMutationsOptions {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly activeSavedView: SavedView | null;
  readonly currentViewFilterSnapshot: SavedViewFilter;
  readonly currentDisplayMode?: SavedViewDisplayMode | undefined;
  readonly currentGroupByField?: string | null | undefined;
  readonly currentVisibleColumns?: readonly string[] | null | undefined;
  readonly currentColumnWidths?: Readonly<Record<string, number>> | null | undefined;
  readonly currentSortRules?: readonly SavedViewSortRule[] | null | undefined;
  readonly allDocs?: readonly DocumentSummary[] | undefined;
  readonly selectedDocs: readonly DocumentSummary[];
  readonly selectedDocId: DocumentId | null;
  readonly onClearSelection: () => void;
  readonly onClearSelectedDoc: () => void;
  readonly onClearPriorityEditor: () => void;
  readonly onBulkTagApplied: () => void;
}

function useSaveViewLayoutMutation(options: UseLibraryMutationsOptions) {
  const {
    t,
    activeSavedView,
    currentViewFilterSnapshot,
    currentDisplayMode,
    currentGroupByField,
    currentVisibleColumns,
    currentColumnWidths,
    currentSortRules,
  } = options;

  return useInkadeMutation<SavedView | null, void>(
    {
      mutationFn: async (client) => {
        if (!activeSavedView) return null;
        return client.savedViews.update(activeSavedView.id, {
          filter: currentViewFilterSnapshot,
          ...(currentDisplayMode !== undefined ? { displayMode: currentDisplayMode } : {}),
          ...(currentGroupByField !== undefined ? { groupByField: currentGroupByField } : {}),
          ...(currentVisibleColumns !== undefined
            ? { visibleColumns: currentVisibleColumns ? [...currentVisibleColumns] : null }
            : {}),
          ...(currentColumnWidths !== undefined
            ? { columnWidths: currentColumnWidths ? { ...currentColumnWidths } : null }
            : {}),
          ...(currentSortRules !== undefined
            ? { sortRules: currentSortRules ? [...currentSortRules] : null }
            : {}),
        });
      },
      onSuccessInvalidate: ({ data, queryClient }) =>
        data ? inkadeInvalidations.savedViewChanged(queryClient) : [],
    },
    {
      onSuccess: (updated) => {
        if (updated) inkadeNotifier.success(t("library.viewLayoutSaved"), updated.name);
      },
      onError: (err) => inkadeNotifier.error(t("library.viewLayoutSaveFailed"), err),
    },
  );
}

function useLibraryQuickCoreMutations(
  t: UseLibraryMutationsOptions["t"],
  allDocs: readonly DocumentSummary[],
) {
  const syncCtx = useOptionalSyncEngine();
  const localPatchMeta = useLocalFirstPatchDocumentMeta();
  const queryClient = useQueryClient();

  const inlineFallback = (docId: DocumentId) => {
    const fallbackDoc = allDocs.find((d) => d.id === docId);
    return {
      properties: fallbackDoc?.properties ?? {},
      tags: fallbackDoc?.tags ?? [],
      ...(fallbackDoc?.version !== undefined ? { version: fallbackDoc.version } : {}),
    };
  };

  const quickUpdatePropertiesMutation = useInkadeMutation<
    DocumentRecord | null,
    {
      readonly docId: DocumentId;
      /** Key-scoped change; `null` removes the property. Merged onto the freshest snapshot. */
      readonly changes: Readonly<Record<string, unknown>>;
    }
  >(
    {
      mutationFn: (client, { docId, changes }) =>
        writeLibraryPropertiesInline({
          client,
          docId,
          changes,
          queryClient,
          engine: syncCtx?.engine,
          localPatchMeta: (input) => localPatchMeta.mutateAsync(input),
          fallback: inlineFallback(docId),
        }),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        inkadeInvalidations.documentChanged(queryClient, { documentId: variables.docId }),
    },
    {
      networkMode: "always",
      onSuccess: () => inkadeNotifier.success(t("library.quickEditCellSaved")),
      onError: (err, variables) => {
        void inkadeInvalidations.documentChanged(queryClient, { documentId: variables.docId });
        inkadeNotifier.error(t("library.quickEditCellFailed"), err);
      },
    },
  );

  const togglePinMutation = useInkadeMutation<
    DocumentRecord | null,
    { readonly docId: DocumentId; readonly pinned: boolean }
  >(
    {
      mutationFn: (client, { docId, pinned }) =>
        enqueueLibraryDocumentWrite(docId, async ({ isLatestQueuedWrite }) => {
          const updated = await runOnlineWithLocalFirstFallback<DocumentRecord | null>({
            engine: syncCtx?.engine,
            runOnline: () => client.documents.update(docId, { pinned }),
            runLocalFirst: async () =>
              (await localPatchMeta.mutateAsync({ documentId: docId, pinned })).document,
          });
          if (updated) {
            writeCachedLibraryDocumentUpdate(queryClient, updated, {
              versionOnly: !isLatestQueuedWrite(),
            });
          }
          return updated;
        }),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        inkadeInvalidations.documentChanged(queryClient, { documentId: variables.docId }),
    },
    {
      networkMode: "always",
      onSuccess: () => inkadeNotifier.success(t("library.pinUpdated")),
      onError: (err) => inkadeNotifier.error(t("library.pinFailed"), err),
    },
  );

  const quickMoveSpaceMutation = useInkadeMutation<
    DocumentRecord | null,
    { readonly docId: DocumentId; readonly spaceId: SpaceId }
  >(
    {
      mutationFn: (client, { docId, spaceId: targetSpaceId }) =>
        enqueueLibraryDocumentWrite(docId, async ({ isLatestQueuedWrite }) => {
          const updated = await runOnlineWithLocalFirstFallback<DocumentRecord | null>({
            engine: syncCtx?.engine,
            runOnline: () => client.documents.update(docId, { spaceId: targetSpaceId }),
            runLocalFirst: async () =>
              (await localPatchMeta.mutateAsync({ documentId: docId, spaceId: targetSpaceId }))
                .document,
          });
          if (updated) {
            writeCachedLibraryDocumentUpdate(queryClient, updated, {
              versionOnly: !isLatestQueuedWrite(),
            });
          }
          return updated;
        }),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        inkadeInvalidations.documentChanged(queryClient, { documentId: variables.docId }),
    },
    {
      networkMode: "always",
      onSuccess: () => inkadeNotifier.success(t("document.movedSpace")),
      onError: (err) => inkadeNotifier.error(t("document.moveSpaceFailed"), err),
    },
  );

  return { quickUpdatePropertiesMutation, togglePinMutation, quickMoveSpaceMutation };
}

function useLibraryQuickTagAndPriorityMutations(
  t: UseLibraryMutationsOptions["t"],
  allDocs: readonly DocumentSummary[],
  onClearPriorityEditor: () => void,
) {
  const syncCtx = useOptionalSyncEngine();
  const localPatchMeta = useLocalFirstPatchDocumentMeta();
  const sdkClient = useInkadeClient();
  const queryClient = useQueryClient();

  const recoverLibraryConflict = async (docId: DocumentId, err: unknown): Promise<boolean> => {
    if (!isDocumentVersionConflict(err)) return false;
    await recoverFromDocumentVersionConflict({
      queryClient,
      documentId: docId,
      t,
      fetchLatest: () => sdkClient.documents.get(docId),
    });
    return true;
  };

  const quickUpdateTagsMutation = useInkadeMutation<
    DocumentRecord | null,
    {
      readonly docId: DocumentId;
      /** Add/remove intent; merged onto the freshest tag list so rapid edits compose. */
      readonly addTags?: readonly string[] | undefined;
      readonly removeTags?: readonly string[] | undefined;
    }
  >(
    {
      mutationFn: (client, { docId, addTags, removeTags }) => {
        const tagChange = { addTags, removeTags };
        const fallbackDoc = allDocs.find((d) => d.id === docId);
        const base = readFreshestLibrarySnapshot(queryClient, docId, {
          properties: fallbackDoc?.properties ?? {},
          tags: fallbackDoc?.tags ?? [],
          ...(fallbackDoc?.version !== undefined ? { version: fallbackDoc.version } : {}),
        });
        writeCachedLibrarySnapshot(queryClient, docId, {
          properties: base.properties,
          tags: applyTagChanges(base.tags, tagChange),
        });
        return enqueueLibraryDocumentWrite(docId, async ({ isLatestQueuedWrite }) => {
          const fresh = readFreshestLibrarySnapshot(queryClient, docId, base);
          const tags = applyTagChanges(fresh.tags, tagChange);
          const expectedVersion = readFreshestLibraryVersion(
            queryClient,
            docId,
            fallbackDoc?.version,
          );
          const updated = await runOnlineWithLocalFirstFallback<DocumentRecord | null>({
            engine: syncCtx?.engine,
            runOnline: () =>
              client.documents.update(docId, {
                tags,
                ...(expectedVersion !== undefined ? { expectedVersion } : {}),
              }),
            runLocalFirst: async () => {
              const diff = buildTagsDiffPatch(fresh.tags, tags);
              return (
                await localPatchMeta.mutateAsync({
                  documentId: docId,
                  ...diff,
                  ...(expectedVersion !== undefined ? { expectedVersion } : {}),
                })
              ).document;
            },
          });
          if (updated) {
            writeCachedLibraryDocumentUpdate(queryClient, updated, {
              versionOnly: !isLatestQueuedWrite(),
            });
          }
          return updated;
        });
      },
      onSuccessInvalidate: ({ variables, queryClient }) =>
        inkadeInvalidations.documentChanged(queryClient, { documentId: variables.docId }),
    },
    {
      networkMode: "always",
      onSuccess: () => inkadeNotifier.success(t("library.tagsUpdatedToast")),
      onError: async (err, variables) => {
        void inkadeInvalidations.documentChanged(queryClient, { documentId: variables.docId });
        if (await recoverLibraryConflict(variables.docId, err)) return;
        inkadeNotifier.error(t("library.tagsUpdateFailed"), err);
      },
    },
  );

  const quickUpdatePriorityMutation = useInkadeMutation<
    DocumentRecord | null,
    { readonly doc: DocumentSummary; readonly priority: TaskPriority }
  >(
    {
      mutationFn: (client, { doc, priority }) =>
        writeLibraryPropertiesInline({
          client,
          docId: doc.id,
          changes: { priority: priority === "none" ? null : priority },
          queryClient,
          engine: syncCtx?.engine,
          localPatchMeta: (input) => localPatchMeta.mutateAsync(input),
          fallback: { properties: doc.properties ?? {}, tags: doc.tags, version: doc.version },
        }),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        inkadeInvalidations.documentChanged(queryClient, { documentId: variables.doc.id }),
    },
    {
      networkMode: "always",
      onSuccess: () => {
        onClearPriorityEditor();
        inkadeNotifier.success(t("library.priorityUpdatedToast"));
      },
      onError: async (err, variables) => {
        if (await recoverLibraryConflict(variables.doc.id, err)) return;
        inkadeNotifier.error(t("library.priorityUpdateFailed"), err);
      },
    },
  );

  return { quickUpdateTagsMutation, quickUpdatePriorityMutation };
}

export function useLibraryMutations(options: UseLibraryMutationsOptions) {
  const allDocs = options.allDocs ?? [];
  const saveViewLayoutMutation = useSaveViewLayoutMutation(options);
  const quickCore = useLibraryQuickCoreMutations(options.t, allDocs);
  const quickMeta = useLibraryQuickTagAndPriorityMutations(
    options.t,
    allDocs,
    options.onClearPriorityEditor,
  );
  const bulk = useLibraryBulkMutations(options);

  return {
    saveViewLayoutMutation,
    ...quickCore,
    ...quickMeta,
    ...bulk,
  };
}
