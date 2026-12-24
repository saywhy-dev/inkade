import {
  useInkadeWhoami,
  useOptionalSyncEngine,
  usePendingDocumentLifecycle,
  useSyncEngineState,
} from "@inkade/client-runtime";
import {
  canPerformHardDelete,
  CORE_ENTITY_TYPES,
  SYNC_LIFECYCLE_TRANSITIONS,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  cn,
  ConfirmActionDialog,
  ScrollArea,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import type React from "react";
import { useState } from "react";
import { WorkspaceLayout } from "../components/shell/WorkspaceLayout.tsx";
import { getDocumentKindLabels } from "../features/shell/document-kind-ui-registry.ts";
import { useReadOnlyMode } from "../features/shell/embed-host-bridge.ts";
import { resolveWidthContainerClass } from "../features/shell/geometry.ts";
import { useAppNavigation } from "../features/shell/navigation.ts";
import { useUserPreferences } from "../features/shell/preferences-store.ts";
import { TrashHeaderBar } from "./trash/TrashBulkActionsBar.tsx";
import { TrashPageBody } from "./trash/TrashPageBody.tsx";
import { TrashStatusBanners } from "./trash/TrashStatusBanners.tsx";
import { TrashTasksList } from "./trash/TrashTasksList.tsx";
import { useTrashPageMutations } from "./trash/useTrashPageMutations.ts";
import { useTrashSelectionAndData } from "./trash/useTrashSelectionAndData.ts";
import { useTrashedTasksData } from "./trash/useTrashedTasksData.ts";

type TrashTab =
  | typeof CORE_ENTITY_TYPES.byKey.Document
  | typeof CORE_ENTITY_TYPES.byKey.Task;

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

  const [activeTab, setActiveTab] = useState<TrashTab>(CORE_ENTITY_TYPES.byKey.Document);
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

  const tasksData = useTrashedTasksData({
    enabled: activeTab === CORE_ENTITY_TYPES.byKey.Task,
    canHardDelete,
    hardDeleteReady,
    emptyErrorMessage: t("trash.offlineUnavailable"),
  });

  const isTasksTab = activeTab === CORE_ENTITY_TYPES.byKey.Task;
  const headerTotalCount = isTasksTab ? tasksData.totalTrashedTasksCount : data.totalTrashedCount;
  const headerEmptyPending = isTasksTab
    ? tasksData.emptyTasksMutation.isPending || tasksData.emptyTasksSnapshotPending
    : mutations.emptyTrashMutation.isPending || mutations.emptySnapshotPending;

  const header = (
    <TrashHeaderBar
      canHardDelete={canHardDelete}
      canvasWidth={canvasWidth}
      emptyPending={headerEmptyPending}
      hardDeleteReady={hardDeleteReady}
      isReadOnly={isReadOnly}
      onChangeCanvasWidth={(next) => updatePreferences({ layout: { workspaceCanvasWidth: next } })}
      onRequestEmptyTrash={() =>
        void (isTasksTab ? tasksData.handleRequestEmptyTasks() : mutations.handleRequestEmptyTrash())
      }
      totalTrashedCount={headerTotalCount}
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
          <div className="flex items-center gap-2">
            <SegmentedControl aria-label={t("trash.title")}>
              <SegmentedControlItem
                data-testid="trash-tab-documents"
                onClick={() => setActiveTab(CORE_ENTITY_TYPES.byKey.Document)}
                pressed={activeTab === CORE_ENTITY_TYPES.byKey.Document}
              >
                {t("trash.tabDocuments")}
              </SegmentedControlItem>
              <SegmentedControlItem
                data-testid="trash-tab-tasks"
                onClick={() => setActiveTab(CORE_ENTITY_TYPES.byKey.Task)}
                pressed={activeTab === CORE_ENTITY_TYPES.byKey.Task}
              >
                {t("trash.tabTasks")}
              </SegmentedControlItem>
            </SegmentedControl>
          </div>
          {isTasksTab ? (
            <>
              <TrashStatusBanners
                onDismissPartialFailure={() => tasksData.setTasksPartialFailure(null)}
                onRefreshAfterPartialFailure={() => {
                  tasksData.setTasksPartialFailure(null);
                  void tasksData.tasksQuery.refetch();
                }}
                partialFailure={tasksData.tasksPartialFailure}
              />
              <TrashTasksList
                canHardDelete={canHardDelete}
                deletingId={
                  tasksData.hardDeleteTaskMutation.isPending
                    ? (tasksData.hardDeleteTaskMutation.variables ?? null)
                    : null
                }
                hardDeleteReady={hardDeleteReady}
                hasNextPage={Boolean(tasksData.tasksQuery.hasNextPage)}
                isError={tasksData.tasksQuery.isError}
                isFetchingNextPage={tasksData.tasksQuery.isFetchingNextPage}
                isOffline={!engineOnline}
                isPending={tasksData.tasksQuery.isPending}
                isReadOnly={isReadOnly}
                onFetchNextPage={() => void tasksData.tasksQuery.fetchNextPage()}
                onHardDelete={(taskId) => tasksData.hardDeleteTaskMutation.mutateAsync(taskId)}
                onRestore={(taskId) => tasksData.restoreTaskMutation.mutate(taskId)}
                onRetry={() => void tasksData.tasksQuery.refetch()}
                restoringId={
                  tasksData.restoreTaskMutation.isPending
                    ? (tasksData.restoreTaskMutation.variables ?? null)
                    : null
                }
                spaceById={data.spaceById}
                totalTrashedCount={tasksData.totalTrashedTasksCount}
                trashedTasks={tasksData.trashedTasks}
              />
            </>
          ) : (
            <>
              <TrashStatusBanners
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
            </>
          )}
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
      <ConfirmActionDialog
        confirmLabel={t("trash.emptyTrashAction")}
        description={t("trash.emptyTasksConfirmDesc", {
          count: tasksData.emptyTasksConfirm.target?.length ?? 0,
        })}
        destructive
        onConfirm={tasksData.emptyTasksConfirm.confirm}
        onOpenChange={tasksData.emptyTasksConfirm.handleOpenChange}
        open={tasksData.emptyTasksConfirm.open}
        pending={tasksData.emptyTasksConfirm.pending}
        testId="trash-empty-tasks-confirm"
        title={t("trash.emptyTasksConfirmTitle")}
      />
    </WorkspaceLayout>
  );
}
