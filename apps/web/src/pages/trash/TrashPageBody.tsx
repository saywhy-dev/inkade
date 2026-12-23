import type { DocumentId, DocumentKind, DocumentSummary, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button } from "@inkade/ui";
import type React from "react";
import { TrashDocumentRow, TrashEmptyState, TrashErrorEmptyState, TrashLoadingList, TrashOfflineEmptyState } from "./TrashListViews.tsx";
import { TrashBulkActionsBar } from "./TrashBulkActionsBar.tsx";
import { toTrashDeleteTargetKey, type TrashDeleteTarget } from "./trash-pagination.ts";

export interface TrashPageBodyProps {
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly isOffline: boolean;
  readonly trashedDocs: readonly DocumentSummary[];
  readonly totalTrashedCount: number;
  readonly canHardDelete: boolean;
  readonly hardDeleteReady: boolean;
  readonly isReadOnly: boolean;
  readonly kindLabels: Readonly<Record<DocumentKind, string>>;
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly restoringId: DocumentId | null;
  readonly deletingId: DocumentId | null;
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
  readonly selectedKeys: ReadonlySet<string>;
  readonly selectedCount: number;
  readonly onToggleSelected: (doc: DocumentSummary) => void;
  readonly onToggleAll: () => void;
  readonly allSelected: boolean;
  readonly onRestore: (documentId: DocumentId) => void;
  readonly onHardDelete: (target: TrashDeleteTarget) => Promise<unknown> | void;
  readonly onPreview: (doc: DocumentSummary) => void;
  readonly onFetchNextPage: () => void;
  readonly onRetry: () => void;
  readonly onBulkRestore: () => void;
  readonly onRequestBulkHardDelete: () => void;
  readonly bulkRestorePending: boolean;
  readonly bulkDeletePending: boolean;
}

export function TrashPageBody({
  isPending,
  isError,
  isOffline,
  trashedDocs,
  totalTrashedCount,
  canHardDelete,
  hardDeleteReady,
  isReadOnly,
  kindLabels,
  spaceById,
  restoringId,
  deletingId,
  hasNextPage,
  isFetchingNextPage,
  selectedKeys,
  selectedCount,
  onToggleSelected,
  onToggleAll,
  allSelected,
  onRestore,
  onHardDelete,
  onPreview,
  onFetchNextPage,
  onRetry,
  onBulkRestore,
  onRequestBulkHardDelete,
  bulkRestorePending,
  bulkDeletePending,
}: TrashPageBodyProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (isPending) return <TrashLoadingList />;
  if (isOffline && trashedDocs.length === 0) return <TrashOfflineEmptyState onRetry={onRetry} />;
  if (isError && trashedDocs.length === 0) return <TrashErrorEmptyState onRetry={onRetry} />;
  if (trashedDocs.length === 0) return <TrashEmptyState />;

  return (
    <div className="flex flex-col gap-2">
      <TrashBulkActionsBar
        allSelected={allSelected}
        bulkDeletePending={bulkDeletePending}
        bulkRestorePending={bulkRestorePending}
        canHardDelete={canHardDelete}
        hardDeleteReady={hardDeleteReady}
        hasNextPage={hasNextPage}
        isReadOnly={isReadOnly}
        loadedCount={trashedDocs.length}
        onBulkRestore={onBulkRestore}
        onRequestBulkHardDelete={onRequestBulkHardDelete}
        onToggleAll={onToggleAll}
        selectedCount={selectedCount}
        totalTrashedCount={totalTrashedCount}
      />
      {trashedDocs.map((doc) => (
        <TrashDocumentRow
          canHardDelete={canHardDelete}
          doc={doc}
          hardDeleteReady={hardDeleteReady}
          isDeleting={deletingId === doc.id}
          isReadOnly={isReadOnly}
          isRestoring={restoringId === doc.id}
          key={doc.id}
          kindLabel={kindLabels[doc.kind]}
          onHardDelete={onHardDelete}
          onPreview={onPreview}
          onRestore={onRestore}
          onToggleSelected={onToggleSelected}
          selected={selectedKeys.has(toTrashDeleteTargetKey(doc.id, doc.trashGeneration))}
          space={spaceById.get(doc.spaceId)}
          spaceById={spaceById}
        />
      ))}
      {hasNextPage && (
        <div
          className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-1 pt-3 text-xs text-muted-foreground"
          data-testid="trash-pagination-footer"
        >
          <span className="tabular-nums">
            {t("trash.loadedCounter", { loaded: trashedDocs.length, total: totalTrashedCount })}
          </span>
          <Button loading={isFetchingNextPage} onClick={onFetchNextPage} size="xs" variant="outline">
            {isFetchingNextPage ? t("trash.loadingMore") : t("trash.loadMore")}
          </Button>
        </div>
      )}
    </div>
  );
}

