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
} from "@inkade/client-runtime";
import { presentUserFacingError } from "@inkade/ui";
import { useQueryClient } from "@tanstack/react-query";
import { inkadeNotifier } from "../shell/notifier.ts";
import { isDocumentVersionConflict } from "../shell/document-version-guard.ts";
import { enqueueLibraryDocumentWrite } from "./hooks/library-doc-write-queue.ts";
import {
  applyTagChanges,
  readFreshestLibrarySnapshot,
  readFreshestLibraryVersion,
  writeCachedLibraryDocumentUpdate,
  writeCachedLibrarySnapshot,
} from "./hooks/library-inline-snapshots.ts";
import { writeLibraryPropertiesInline } from "./hooks/library-inline-writes.ts";
import { useLocalFirstSavedViewMutations } from "../shared/local-first-saved-view.ts";
import { useLibraryBulkMutations } from "./hooks/useLibraryBulkMutations.ts";
import { TASK_PRIORITIES } from "@inkade/core";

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
  const savedViewMutations = useLocalFirstSavedViewMutations();

  return useInkadeMutation<SavedView | null, void>(
    {
      mutationFn: async () => {
        if (!activeSavedView) return null;
        return savedViewMutations.update.mutateAsync({
          view: activeSavedView,
          patch: {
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
          },
        });
      },
    },
    {
      networkMode: "always",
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
      mutationFn: (_client, { docId, changes }) =>
        writeLibraryPropertiesInline({
          docId,
          changes,
          queryClient,
          localPatchMeta: (input) => localPatchMeta.mutateAsync(input),
          fallback: inlineFallback(docId),
        }),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        syncCtx?.engine
          ? []
          : inkadeInvalidations.documentChanged(queryClient, { documentId: variables.docId }),
    },
    {
      networkMode: "always",
      onSuccess: () => inkadeNotifier.success(t("library.quickEditCellSaved")),
      onError: (err, variables) => {
        if (!syncCtx?.engine) {
          void inkadeInvalidations.documentChanged(queryClient, { documentId: variables.docId });
        }
        inkadeNotifier.error(t("library.quickEditCellFailed"), err);
      },
    },
  );

  const togglePinMutation = useInkadeMutation<
    DocumentRecord | null,
    { readonly docId: DocumentId; readonly pinned: boolean }
  >(
    {
      mutationFn: (_client, { docId, pinned }) =>
        enqueueLibraryDocumentWrite(docId, async ({ isLatestQueuedWrite }) => {
          const updated = (await localPatchMeta.mutateAsync({ documentId: docId, pinned }))
            .document;
          if (updated) {
            writeCachedLibraryDocumentUpdate(queryClient, updated, {
              versionOnly: !isLatestQueuedWrite(),
            });
          }
          return updated;
        }),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        syncCtx?.engine
          ? []
          : inkadeInvalidations.documentChanged(queryClient, { documentId: variables.docId }),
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
      mutationFn: (_client, { docId, spaceId: targetSpaceId }) =>
        enqueueLibraryDocumentWrite(docId, async ({ isLatestQueuedWrite }) => {
          const updated = (
            await localPatchMeta.mutateAsync({ documentId: docId, spaceId: targetSpaceId })
          ).document;
          if (updated) {
            writeCachedLibraryDocumentUpdate(queryClient, updated, {
              versionOnly: !isLatestQueuedWrite(),
            });
          }
          return updated;
        }),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        syncCtx?.engine
          ? []
          : inkadeInvalidations.documentChanged(queryClient, { documentId: variables.docId }),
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
  const queryClient = useQueryClient();

  const reportLibraryConflict = (err: unknown): boolean => {
    if (!isDocumentVersionConflict(err)) return false;
    // local-first-document-meta already converged cache to authoritative server doc on 409.
    presentUserFacingError(undefined, {
      notifier: inkadeNotifier,
      title: t("document.conflictToastTitle"),
      fallbackDescription: t("document.conflictToastDesc"),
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
      mutationFn: (_client, { docId, addTags, removeTags }) => {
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
          const expectedVersion = readFreshestLibraryVersion(
            queryClient,
            docId,
            fallbackDoc?.version,
          );
          const updated = (
            await localPatchMeta.mutateAsync({
              documentId: docId,
              ...(addTags !== undefined ? { addTags } : {}),
              ...(removeTags !== undefined ? { removeTags } : {}),
              ...(expectedVersion !== undefined ? { expectedVersion } : {}),
            })
          ).document;
          if (updated) {
            writeCachedLibraryDocumentUpdate(queryClient, updated, {
              versionOnly: !isLatestQueuedWrite(),
            });
          }
          return updated;
        });
      },
      onSuccessInvalidate: ({ variables, queryClient }) =>
        syncCtx?.engine
          ? []
          : inkadeInvalidations.documentChanged(queryClient, { documentId: variables.docId }),
    },
    {
      networkMode: "always",
      onSuccess: () => inkadeNotifier.success(t("library.tagsUpdatedToast")),
      onError: (err, variables) => {
        if (!syncCtx?.engine) {
          void inkadeInvalidations.documentChanged(queryClient, { documentId: variables.docId });
        }
        if (reportLibraryConflict(err)) return;
        inkadeNotifier.error(t("library.tagsUpdateFailed"), err);
      },
    },
  );

  const quickUpdatePriorityMutation = useInkadeMutation<
    DocumentRecord | null,
    { readonly doc: DocumentSummary; readonly priority: TaskPriority }
  >(
    {
      mutationFn: (_client, { doc, priority }) =>
        writeLibraryPropertiesInline({
          docId: doc.id,
          changes: { priority: priority === TASK_PRIORITIES.byKey.None ? null : priority },
          queryClient,
          localPatchMeta: (input) => localPatchMeta.mutateAsync(input),
          fallback: { properties: doc.properties ?? {}, tags: doc.tags, version: doc.version },
        }),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        syncCtx?.engine
          ? []
          : inkadeInvalidations.documentChanged(queryClient, { documentId: variables.doc.id }),
    },
    {
      networkMode: "always",
      onSuccess: () => {
        onClearPriorityEditor();
        inkadeNotifier.success(t("library.priorityUpdatedToast"));
      },
      onError: (err) => {
        if (reportLibraryConflict(err)) return;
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
