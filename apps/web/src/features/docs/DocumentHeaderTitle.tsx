import {
  DOCUMENT_AUTOSAVE_STATUSES,
  resolveDocumentDisplayTitle,
  type DocumentRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { deriveDocumentSyncStatus, type DocumentSyncStatus } from "@inkade/client-runtime";
import { Button, cn, SpaceIcon, StatusDot } from "@inkade/ui";
import { ArrowLeftIcon, PanelLeftCloseIcon, PanelLeftOpenIcon } from "@inkade/ui/icons";
import type React from "react";
import type { DocumentHeaderBarProps } from "./DocumentHeaderBar.tsx";

type SyncStatusLabelKey =
  | "editor.syncStatusConflict"
  | "editor.syncStatusPartialFailed"
  | "editor.syncStatusLocalOnly"
  | "editor.syncStatusPendingSync"
  | "editor.syncStatusSynced";

const SYNC_STATUS_META: Record<
  DocumentSyncStatus,
  { readonly dotClass: string; readonly labelKey: SyncStatusLabelKey }
> = {
  conflict: { dotClass: "bg-destructive", labelKey: "editor.syncStatusConflict" },
  partial_failed: { dotClass: "bg-warning", labelKey: "editor.syncStatusPartialFailed" },
  local_only: { dotClass: "bg-muted-foreground", labelKey: "editor.syncStatusLocalOnly" },
  pending_sync: { dotClass: "bg-info", labelKey: "editor.syncStatusPendingSync" },
  synced: { dotClass: "bg-success", labelKey: "editor.syncStatusSynced" },
};

/** Falls back to the same document-scoped derivation when a thin host does not pass `syncStatus`. */
function resolveHeaderSyncStatus(save: DocumentHeaderBarProps["save"], documentId: DocumentRecord["id"]): DocumentSyncStatus {
  if (save.syncStatus) return save.syncStatus;
  return deriveDocumentSyncStatus({
    documentId,
    hasConflict: save.hasConflict,
    isDirty: save.isDirty,
    autosaveStatus: save.pending ? "saving" : save.autosaveStatus,
  }).status;
}

function openConflictBanner(): void {
  const banner = globalThis.document?.querySelector<HTMLElement>('[data-testid="document-conflict-banner"]');
  banner?.scrollIntoView?.({ block: "center" });
}

export function DocumentHeaderTitle({
  doc,
  space,
  view,
  save,
  navActions,
}: Pick<DocumentHeaderBarProps, "space" | "view" | "save" | "navActions"> & { readonly doc: DocumentRecord }): React.ReactElement {
  const { t } = useInkadeTranslation();
  const syncStatus = resolveHeaderSyncStatus(save, doc.id);
  const statusMeta = SYNC_STATUS_META[syncStatus];
  // Offline / local-only connectivity is surfaced exclusively by the top-right SyncStatusPill.
  const showStatus =
    view.editing &&
    syncStatus !== "local_only" &&
    (save.hasConflict ||
      save.isDirty ||
      save.autosaveStatus !== DOCUMENT_AUTOSAVE_STATUSES.byKey.Idle ||
      syncStatus !== "synced" ||
      Boolean(save.syncConflictMutationId));
  const statusLabel = t(statusMeta.labelKey);

  return (
    <div className="flex min-w-0 items-center gap-1.5 text-xs">
      {view.embeddedInList && navActions.onBackToList && (
        <Button aria-label={t("library.backToList")} className="shrink-0 md:hidden" onClick={navActions.onBackToList} size="icon-xs" title={t("library.backToList")} variant="ghost">
          <ArrowLeftIcon />
        </Button>
      )}
      {view.embeddedInList && navActions.onToggleListPane && (
        <Button
          aria-label={view.listPaneHidden ? t("library.expandListPane") : t("library.collapseListPane")}
          className="hidden shrink-0 text-muted-foreground hover:text-foreground md:inline-flex"
          data-testid="toggle-list-pane-btn"
          onClick={navActions.onToggleListPane}
          size="icon-sm"
          title={view.listPaneHidden ? t("library.expandListPane") : t("library.collapseListPane")}
          variant="ghost"
        >
          {view.listPaneHidden ? <PanelLeftOpenIcon /> : <PanelLeftCloseIcon />}
        </Button>
      )}
      {!view.embeddedInList && (
        <Button
          aria-label={navActions.backLabel ?? t("nav.backToPrevious")}
          className="shrink-0 md:hidden"
          onClick={navActions.onNavigateBack}
          size="icon-xs"
          title={navActions.backLabel ?? t("nav.backToPrevious")}
          variant="ghost"
        >
          <ArrowLeftIcon />
        </Button>
      )}
      <button
        className={cn(
          "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
          view.embeddedInList && !navActions.onToggleListPane && "-ml-1.5",
        )}
        onClick={() => navActions.onNavigateSpace(doc.spaceId)}
        type="button"
      >
        {space.current ? <SpaceIcon color={space.current.color} icon={space.current.icon} size="xs" /> : null}
        <span className="max-w-28 truncate">{space.name}</span>
      </button>
      <span aria-hidden="true" className="hidden text-muted-foreground/50 md:inline">/</span>
      <span className="hidden min-w-0 truncate font-medium text-foreground md:inline">
        {resolveDocumentDisplayTitle(doc, t("document.untitledPlaceholder"))}
      </span>
      {showStatus && (
        <span
          aria-label={t("editor.syncStatusAria", { status: statusLabel })}
          className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground"
          data-dirty={save.isDirty ? "true" : "false"}
          data-sync-status={syncStatus}
          data-testid="document-autosave-status"
        >
          <StatusDot
            className={statusMeta.dotClass}
            pulse={syncStatus === "pending_sync"}
            size="xs"
          />
          <span className="hidden sm:inline">{statusLabel}</span>
          {syncStatus === "conflict" && (
            <Button
              data-testid="document-open-conflict"
              onClick={save.onOpenConflict ?? openConflictBanner}
              size="xs"
              variant="outline"
            >
              {t("editor.syncOpenConflict")}
            </Button>
          )}
        </span>
      )}
    </div>
  );
}
