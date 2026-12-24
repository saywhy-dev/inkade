import type { DocumentId, DocumentSummary, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Checkbox,
  ConfirmActionDialog,
  DocumentKindIcon,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Skeleton,
  SpaceIcon,
  TagPill,
} from "@inkade/ui";
import { RotateCcwIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { formatTimestamp } from "../../features/shell/dates.ts";
import { EntityContextMenu } from "../../features/shell/EntityContextMenu.tsx";
import { buildTrashDocumentContextMenuEntries } from "../../features/shell/EntityContextMenus.tsx";
import { useAppNavigation } from "../../features/shell/navigation.ts";
import { ViewLoadErrorCard } from "../../features/shell/ViewLoadErrorCard.tsx";
import { usePendingConfirm } from "../../lib/use-pending-confirm.ts";
import { toTrashDeleteTarget, type TrashDeleteTarget } from "./trash-pagination.ts";

export function TrashLoadingList(): React.ReactElement {
  return (
    <div aria-busy="true" className="flex flex-col gap-3">
      {["w-52", "w-44", "w-60"].map((titleW, idx) => (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-3.5"
          key={idx}
        >
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Skeleton className="size-4 shrink-0 rounded-sm" />
              <Skeleton className={`h-4.5 max-w-full ${titleW}`} />
              <Skeleton className="h-5 w-12 rounded-full" />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Skeleton className="h-5 w-20 rounded-md" />
              <Skeleton className="h-4 w-14 rounded-full" />
              <Skeleton className="h-3.5 w-32" />
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Skeleton className="h-6 w-16 rounded-md" />
            <Skeleton className="h-6 w-20 rounded-md" />
          </div>
        </div>
      ))}
    </div>
  );
}

function resolveSpacePathLabel(
  space: Space,
  spaceById: ReadonlyMap<SpaceId, Space> | undefined,
): string {
  if (!spaceById) return space.name;
  const parts: string[] = [space.name];
  const seen = new Set<string>([space.id]);
  let cursor = space.parentId;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const parent = spaceById.get(cursor);
    if (!parent) break;
    parts.unshift(parent.name);
    cursor = parent.parentId;
  }
  return parts.join(" / ");
}

export interface TrashDocumentRowProps {
  readonly doc: DocumentSummary;
  readonly space: Space | undefined;
  readonly spaceById?: ReadonlyMap<SpaceId, Space> | undefined;
  readonly kindLabel: string;
  readonly isReadOnly: boolean;
  readonly canHardDelete: boolean;
  readonly hardDeleteReady: boolean;
  readonly isRestoring: boolean;
  readonly isDeleting: boolean;
  readonly selected: boolean;
  readonly onToggleSelected: (doc: DocumentSummary) => void;
  readonly onRestore: (docId: DocumentId) => void;
  readonly onHardDelete: (target: TrashDeleteTarget) => Promise<unknown> | void;
  readonly onPreview?: ((doc: DocumentSummary) => void) | undefined;
}

export function TrashDocumentRow({
  doc,
  space,
  spaceById,
  kindLabel,
  isReadOnly,
  canHardDelete,
  hardDeleteReady,
  isRestoring,
  isDeleting,
  selected,
  onToggleSelected,
  onRestore,
  onHardDelete,
  onPreview,
}: TrashDocumentRowProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const deleteTarget = toTrashDeleteTarget(doc);
  const canRequestHardDelete = canHardDelete && hardDeleteReady && deleteTarget !== null;
  const hardDeleteConfirm = usePendingConfirm<TrashDeleteTarget>(onHardDelete, {
    externalPending: isDeleting,
  });
  const requestHardDelete = () => {
    const snapshot = toTrashDeleteTarget(doc);
    if (snapshot && hardDeleteReady) {
      hardDeleteConfirm.requestOpen(snapshot);
    }
  };
  const contextMenuItems = buildTrashDocumentContextMenuEntries(
    {
      isReadOnly,
      canHardDelete: canRequestHardDelete,
      isRestoring,
      isDeleting: hardDeleteConfirm.pending,
      onRestore: () => onRestore(doc.id),
      onRequestHardDelete: requestHardDelete,
    },
    t,
  );

  return (
    <>
      <EntityContextMenu items={contextMenuItems}>
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-3.5 py-2.5 text-card-foreground transition-colors duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] hover:border-foreground/20"
          data-testid={`trash-row-${doc.id}`}
        >
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <Checkbox
          aria-label={t("trash.selectRowAria", { title: doc.title })}
          checked={selected}
          className="mt-0.5"
          disabled={isReadOnly}
          onCheckedChange={() => onToggleSelected(doc)}
        />
        <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <DocumentKindIcon kind={doc.kind} />
          {onPreview ? (
            <button
              className="min-w-0 cursor-pointer truncate text-left font-semibold text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
              data-testid={`trash-preview-btn-${doc.id}`}
              onClick={() => onPreview(doc)}
              type="button"
            >
              <span>{doc.title}</span>
            </button>
          ) : (
            <span className="truncate font-semibold">{doc.title}</span>
          )}
          <Badge size="sm" variant="outline">{kindLabel}</Badge>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {space && (
            <span className="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs text-muted-foreground">
              <SpaceIcon color={space.color} icon={space.icon} size="xs" />
              <span>{resolveSpacePathLabel(space, spaceById)}</span>
            </span>
          )}
          {doc.tags.slice(0, 3).map((tag) => (
            <TagPill key={tag} size="sm" tag={tag} />
          ))}
          {doc.trashedAt && (
            <span className="font-mono text-xs tabular-nums text-muted-foreground">
              {t("trash.trashedAt", {
                time: formatTimestamp(doc.trashedAt, { variant: "local-seconds" }),
              })}
            </span>
          )}
        </div>
        </div>
      </div>

      {!isReadOnly ? (
        <div className="flex items-center gap-1.5">
          <Button
            className="active:scale-[0.985] transition-[transform,colors] duration-[var(--duration-micro)] ease-[var(--ease-smooth-out)]"
            disabled={isDeleting}
            loading={isRestoring}
            onClick={() => onRestore(doc.id)}
            size="xs"
            variant="outline"
          >
            <RotateCcwIcon />
            {t("common.restore")}
          </Button>
          {canHardDelete ? (
            <Button
              className="text-muted-foreground hover:bg-destructive-subtle hover:text-destructive-text"
              disabled={hardDeleteConfirm.pending || isRestoring || !canRequestHardDelete}
              onClick={requestHardDelete}
              size="xs"
              variant="ghost"
            >
              <TrashIcon className="size-3.5" />
              <span>{t("trash.hardDelete")}</span>
            </Button>
          ) : null}
        </div>
      ) : null}
        </div>
      </EntityContextMenu>

      <ConfirmActionDialog
        confirmLabel={t("trash.hardDelete")}
        description={t("trash.hardDeleteConfirmDesc")}
        destructive
        onConfirm={hardDeleteConfirm.confirm}
        onOpenChange={hardDeleteConfirm.handleOpenChange}
        open={hardDeleteConfirm.open}
        pending={hardDeleteConfirm.pending}
        testId="trash-hard-delete-confirm"
        title={t("trash.hardDeleteConfirmTitle", {
          title: hardDeleteConfirm.target ? hardDeleteConfirm.target.title : doc.title,
        })}
      />
    </>
  );
}

export function TrashErrorEmptyState({
  onRetry,
}: {
  readonly onRetry: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <ViewLoadErrorCard
      description={t("trash.loadFailedDesc")}
      onRetry={onRetry}
      testId="trash-error-state"
      title={t("trash.loadFailedTitle")}
    />
  );
}

export function TrashOfflineEmptyState({
  onRetry,
}: {
  readonly onRetry: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <ViewLoadErrorCard
      description={t("trash.offlineEmptyDesc")}
      onRetry={onRetry}
      testId="trash-offline-state"
      title={t("trash.offlineEmptyTitle")}
    />
  );
}

export function TrashEmptyState({
  hasActiveFilters = false,
  onClearFilters,
  onBackToLibrary,
}: {
  readonly hasActiveFilters?: boolean | undefined;
  readonly onClearFilters?: (() => void) | undefined;
  readonly onBackToLibrary?: (() => void) | undefined;
} = {}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const handleBack = onBackToLibrary ?? (() => navigation.openLibrary());
  if (hasActiveFilters) {
    return (
      <Empty className="py-14" data-testid="trash-filter-empty-state" surface="dashed">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <TrashIcon />
          </EmptyMedia>
          <EmptyTitle>{t("trash.filterEmptyTitle")}</EmptyTitle>
          <EmptyDescription>{t("trash.filterEmptyDesc")}</EmptyDescription>
        </EmptyHeader>
        {onClearFilters ? (
          <EmptyContent>
            <Button onClick={onClearFilters} size="sm" type="button" variant="outline">
              {t("library.clearFilters")}
            </Button>
          </EmptyContent>
        ) : null}
      </Empty>
    );
  }
  return (
    <Empty className="py-14" data-testid="trash-empty-state" surface="dashed">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <TrashIcon />
        </EmptyMedia>
        <EmptyTitle>{t("trash.emptyTitle")}</EmptyTitle>
        <EmptyDescription>
          {`${t("trash.emptyDesc")} ${t("trash.retentionHint")}`}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button onClick={handleBack} size="sm" type="button" variant="outline">
          {t("spaceHub.backToLibrary")}
        </Button>
      </EmptyContent>
    </Empty>
  );
}
