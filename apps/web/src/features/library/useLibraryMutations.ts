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
  useInkadeMutation,
  useLocalFirstPatchDocumentMeta,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import { inkadeNotifier } from "../shell/notifier.ts";
import {
  buildLibraryPropertiesPatch,
  buildLibraryTagsDiffPatch,
  runLibraryWriteWithLocalFallback,
} from "./hooks/library-mutation-helpers.ts";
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
  readonly studioDocId: DocumentId | null;
  readonly onClearSelection: () => void;
  readonly onClearSelectedDoc: () => void;
  readonly onClearStudioDoc: () => void;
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

  const quickUpdatePropertiesMutation = useInkadeMutation<
    DocumentRecord | null,
    { readonly docId: DocumentId; readonly properties: Record<string, unknown> | null }
  >(
    {
      mutationFn: (client, { docId, properties }) =>
        runLibraryWriteWithLocalFallback<DocumentRecord | null>({
          engine: syncCtx?.engine,
          runOnline: () => client.documents.update(docId, { properties }),
          runLocalFirst: async () => {
            const prevProps = allDocs.find((d) => d.id === docId)?.properties;
            const propertiesPatch = buildLibraryPropertiesPatch(prevProps, properties);
            return (await localPatchMeta.mutateAsync({ documentId: docId, propertiesPatch })).document;
          },
        }),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        inkadeInvalidations.documentChanged(queryClient, { documentId: variables.docId }),
    },
    {
      networkMode: "always",
      onSuccess: () => inkadeNotifier.success(t("library.quickEditCellSaved")),
      onError: (err) => inkadeNotifier.error(t("library.quickEditCellFailed"), err),
    },
  );

  const togglePinMutation = useInkadeMutation<
    DocumentRecord | null,
    { readonly docId: DocumentId; readonly pinned: boolean }
  >(
    {
      mutationFn: (client, { docId, pinned }) =>
        runLibraryWriteWithLocalFallback<DocumentRecord | null>({
          engine: syncCtx?.engine,
          runOnline: () => client.documents.update(docId, { pinned }),
          runLocalFirst: async () =>
            (await localPatchMeta.mutateAsync({ documentId: docId, pinned })).document,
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
        runLibraryWriteWithLocalFallback<DocumentRecord | null>({
          engine: syncCtx?.engine,
          runOnline: () => client.documents.update(docId, { spaceId: targetSpaceId }),
          runLocalFirst: async () =>
            (await localPatchMeta.mutateAsync({ documentId: docId, spaceId: targetSpaceId })).document,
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

  const quickUpdateTagsMutation = useInkadeMutation<
    DocumentRecord | null,
    { readonly docId: DocumentId; readonly tags: readonly string[] }
  >(
    {
      mutationFn: (client, { docId, tags }) =>
        runLibraryWriteWithLocalFallback<DocumentRecord | null>({
          engine: syncCtx?.engine,
          runOnline: () => client.documents.update(docId, { tags: [...tags] }),
          runLocalFirst: async () => {
            const prevTags = allDocs.find((d) => d.id === docId)?.tags ?? [];
            const diff = buildLibraryTagsDiffPatch(prevTags, tags);
            return (await localPatchMeta.mutateAsync({ documentId: docId, ...diff })).document;
          },
        }),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        inkadeInvalidations.documentChanged(queryClient, { documentId: variables.docId }),
    },
    {
      networkMode: "always",
      onSuccess: () => inkadeNotifier.success(t("library.tagsUpdatedToast")),
      onError: (err) => inkadeNotifier.error(t("library.tagsUpdateFailed"), err),
    },
  );

  const quickUpdatePriorityMutation = useInkadeMutation<
    DocumentRecord | null,
    { readonly doc: DocumentSummary; readonly priority: TaskPriority }
  >(
    {
      mutationFn: (client, { doc, priority }) => {
        const nextProps: Record<string, unknown> = { ...(doc.properties ?? {}) };
        if (priority === "none") delete nextProps["priority"];
        else nextProps["priority"] = priority;
        return runLibraryWriteWithLocalFallback<DocumentRecord | null>({
          engine: syncCtx?.engine,
          runOnline: () => client.documents.update(doc.id, { properties: nextProps }),
          runLocalFirst: async () =>
            (
              await localPatchMeta.mutateAsync({
                documentId: doc.id,
                propertiesPatch: { priority: priority === "none" ? null : priority },
              })
            ).document,
        });
      },
      onSuccessInvalidate: ({ variables, queryClient }) =>
        inkadeInvalidations.documentChanged(queryClient, { documentId: variables.doc.id }),
    },
    {
      networkMode: "always",
      onSuccess: () => {
        onClearPriorityEditor();
        inkadeNotifier.success(t("library.priorityUpdatedToast"));
      },
      onError: (err) => inkadeNotifier.error(t("library.priorityUpdateFailed"), err),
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
