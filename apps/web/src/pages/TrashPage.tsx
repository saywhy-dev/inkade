import {
  useInkadeWhoami,
  useOptionalSyncEngine,
  usePendingDocumentLifecycle,
  useSyncEngineState,
} from "@inkade/client-runtime";
import { canPerformHardDelete, SYNC_LIFECYCLE_TRANSITIONS } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn, ConfirmActionDialog, ScrollArea } from "@inkade/ui";
import type React from "react";
import { WorkspaceLayout } from "../components/shell/WorkspaceLayout.tsx";
import { getDocumentKindLabels } from "../features/shell/document-kind-ui-registry.ts";
import { useReadOnlyMode } from "../features/shell/embed-host-bridge.ts";
import { resolveWidthContainerClass } from "../features/shell/geometry.ts";
import { useAppNavigation } from "../features/shell/navigation.ts";
import { useUserPreferences } from "../features/shell/preferences-store.ts";
import { TrashHeaderBar } from "./trash/TrashBulkActionsBar.tsx";
import { TrashPageBody } from "./trash/TrashPageBody.tsx";
import { TrashStatusBanners } from "./trash/TrashStatusBanners.tsx";
import { useTrashPageMutations } from "./trash/useTrashPageMutations.ts";
import { useTrashSelectionAndData } from "./trash/useTrashSelectionAndData.ts";

export function TrashPage(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const isReadOnly = useReadOnlyMode();
  const kindLabels = getDocumentKindLabels(t);

  const syncCtx = useOptionalSyncEngine();
  const syncState = useSyncEngineState();
  const pendingLifecycle = usePendingDocumentLifecycle();
  const hasEngineWithoutOutbox = Boolean(syncCtx?.engine && !syncCtx.outboxStore);
  let engineOnline = true;
  if (syncCtx?.engine) {
    engineOnline = syncState ? syncState.online : syncCtx.engine.getState().online;
  }
  const pendingLifecycleReady =
    pendingLifecycle.isLoaded && pendingLifecycle.error === null && !hasEngineWithoutOutbox;
  const whoamiQuery = useInkadeWhoami();

  const data = useTrashSelectionAndData({
    emptyErrorMessage: t("trash.offlineUnavailable"),
    pendingRestoreIds: pendingLifecycle.pendingRestoreIds,
  });

  const canHardDelete = canPerformHardDelete(whoamiQuery.data?.effectiveSummary, { isReadOnly });
  const hardDeleteReady = pendingLifecycleReady && engineOnline;
  const { preferences, updatePreferences } = useUserPreferences();
  const canvasWidth = preferences.layout.workspaceCanvasWidth;

  const mutations = useTrashPageMutations({
    canHardDelete,
    hardDeleteReady,
    visibleSelectedDocs: data.visibleSelectedDocs,
    pendingLifecycle,
    removeFromCache: data.removeFromCache,
    removeFromSelectionByIds: data.removeFromSelectionByIds,
    removeFromSelectionKeys: data.removeFromSelectionKeys,
  });

  const header = (
    <TrashHeaderBar
      canHardDelete={canHardDelete}
      canvasWidth={canvasWidth}
      emptyPending={mutations.emptyTrashMutation.isPending || mutations.emptySnapshotPending}
      hardDeleteReady={hardDeleteReady}
      isReadOnly={isReadOnly}
      onChangeCanvasWidth={(next) => updatePreferences({ layout: { workspaceCanvasWidth: next } })}
      onRequestEmptyTrash={() => void mutations.handleRequestEmptyTrash()}
      totalTrashedCount={data.totalTrashedCount}
    />
  );

  return (
    <WorkspaceLayout header={header} paneManaged>
      <ScrollArea className="min-h-0 flex-1" lockAxis="x" scrollFade>
        <div
          className={cn(
            "flex w-full flex-col gap-3.5 px-4 py-3.5 lg:px-6",
            resolveWidthContainerClass({ kind: "single-column", canvasWidth }),
          )}
          data-testid="trash-body-container"
        >
          <TrashStatusBanners
            engineOnline={engineOnline}
            onDismissPartialFailure={() => mutations.setPartialFailure(null)}
            onRefreshAfterPartialFailure={() => {
              mutations.setPartialFailure(null);
              void data.docsQuery.refetch();
            }}
            partialFailure={mutations.partialFailure}
          />
          <TrashPageBody
            allSelected={data.allSelected}
            bulkDeletePending={mutations.bulkHardDeleteMutation.isPending}
            bulkRestorePending={mutations.bulkRestoreMutation.isPending}
            canHardDelete={canHardDelete}
            deletingId={
              mutations.deleteMutation.isPending
                ? (mutations.deleteMutation.variables?.documentId ?? null)
                : null
            }
            hardDeleteReady={hardDeleteReady}
            hasNextPage={Boolean(data.docsQuery.hasNextPage)}
            isError={data.docsQuery.isError}
            isFetchingNextPage={data.docsQuery.isFetchingNextPage}
            isOffline={!engineOnline}
            isPending={data.docsQuery.isPending}
            isReadOnly={isReadOnly}
            kindLabels={kindLabels}
            onBulkRestore={() => mutations.bulkRestoreMutation.mutate([...data.visibleSelectedIds])}
            onFetchNextPage={() => void data.docsQuery.fetchNextPage()}
            onHardDelete={(target) =>
              mutations.deleteMutation.mutateAsync({
                documentId: target.id,
                hard: true,
                expectedTrashGeneration: target.trashGeneration,
              })
            }
            onPreview={(doc) => navigation.openSidePeek(doc.id)}
            onRequestBulkHardDelete={mutations.handleRequestBulkHardDelete}
            onRestore={(documentId) =>
              mutations.restoreMutation.mutate({
                documentId,
                action: SYNC_LIFECYCLE_TRANSITIONS.byKey.Restore,
              })
            }
            onRetry={() => void data.docsQuery.refetch()}
            onToggleAll={data.toggleAll}
            onToggleSelected={data.toggleSelected}
            restoringId={
              mutations.restoreMutation.isPending
                ? (mutations.restoreMutation.variables?.documentId ?? null)
                : null
            }
            selectedCount={data.visibleSelectedDocs.length}
            selectedKeys={data.selectedKeys}
            spaceById={data.spaceById}
            totalTrashedCount={data.totalTrashedCount}
            trashedDocs={data.trashedDocs}
          />
        </div>
      </ScrollArea>
      <ConfirmActionDialog
        confirmLabel={t("trash.hardDelete")}
        description={t("trash.bulkHardDeleteConfirmDesc", {
          count: mutations.bulkDeleteConfirm.target?.length ?? 0,
        })}
        destructive
        onConfirm={mutations.bulkDeleteConfirm.confirm}
        onOpenChange={mutations.bulkDeleteConfirm.handleOpenChange}
        open={mutations.bulkDeleteConfirm.open}
        pending={mutations.bulkDeleteConfirm.pending}
        testId="trash-bulk-hard-delete-confirm"
        title={t("trash.bulkHardDeleteConfirmTitle", {
          count: mutations.bulkDeleteConfirm.target?.length ?? 0,
        })}
      />
      <ConfirmActionDialog
        confirmLabel={t("trash.emptyTrashAction")}
        description={t("trash.emptyTrashConfirmDesc", {
          count: mutations.emptyTrashConfirm.target?.length ?? 0,
        })}
        destructive
        onConfirm={mutations.emptyTrashConfirm.confirm}
        onOpenChange={mutations.emptyTrashConfirm.handleOpenChange}
        open={mutations.emptyTrashConfirm.open}
        pending={mutations.emptyTrashConfirm.pending}
        testId="trash-empty-confirm"
        title={t("trash.emptyTrashConfirmTitle")}
      />
    </WorkspaceLayout>
  );
}
