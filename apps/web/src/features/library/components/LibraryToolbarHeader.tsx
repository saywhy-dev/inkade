import type { SavedView, Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  SegmentedControl,
  SegmentedControlItem,
  SpaceIcon,
} from "@inkade/ui";
import {
  BookmarkCheckIcon,
  DatabaseIcon,
  FilePlusIcon,
  FileSendIcon,
  MoreHorizontalIcon,
  ShieldCheckIcon,
  SparklesIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { ViewHeaderBar } from "../../shell/ViewHeaderBar.tsx";
import { useWorkspaceShellStore } from "../../shell/workspace-shell-store.ts";
import { LibraryViewSwitcher } from "../LibrarySharedControls.tsx";
import type { LibraryWorkspaceState } from "../useLibraryWorkspace.ts";
import { LibraryDisplayOptionsPopover } from "./LibraryDisplayOptionsPopover.tsx";
import { formatLibraryCountLabel, resolveLibraryTotalCount } from "../library-count-label.ts";

function openAskForViewScope({
  activeSavedView,
  activeSpace,
  tagFilter,
}: {
  readonly activeSavedView: SavedView | null;
  readonly activeSpace: Space | null;
  readonly tagFilter: string | null;
}): void {
  const store = useWorkspaceShellStore.getState();
  if (activeSavedView) {
    store.openAskWithScope({ contextMode: "savedView", savedViewId: activeSavedView.id, strictGrounded: true });
    return;
  }
  if (activeSpace) {
    store.openAskWithScope({ contextMode: "space", spaceId: activeSpace.id, strictGrounded: true });
    return;
  }
  if (tagFilter) {
    store.openAskWithScope({ contextMode: "tag", tag: tagFilter, strictGrounded: true });
    return;
  }
  store.openAskWithScope({ contextMode: "all", strictGrounded: true });
}

export interface LibraryToolbarHeaderProps {
  readonly state: LibraryWorkspaceState;
  readonly surfaceTab: "documents" | "highlights";
  readonly onSurfaceTabChange: (tab: "documents" | "highlights") => void;
  readonly uploadingPdf: boolean;
  readonly onTriggerPdfUpload: () => void;
  readonly onOpenHealthAudit: () => void;
  readonly onOpenSchemaDialog: () => void;
}

function LibraryHeaderTitleHeading({
  activeSavedView,
  activeSpace,
  filteredCount,
  totalCount,
  hasNextPage,
  surfaceTab,
  onSurfaceTabChange,
}: {
  readonly activeSavedView: SavedView | null;
  readonly activeSpace: Space | null;
  readonly filteredCount: number;
  readonly totalCount?: number | null | undefined;
  readonly hasNextPage: boolean;
  readonly surfaceTab: "documents" | "highlights";
  readonly onSurfaceTabChange: (tab: "documents" | "highlights") => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const headingTitle = activeSavedView?.name ?? activeSpace?.name ?? t("library.title");

  return (
    <div className="flex min-w-0 shrink-0 items-center gap-2">
      {activeSpace && (
        <SpaceIcon color={activeSpace.color} icon={activeSpace.icon} size="sm" withChip />
      )}
      <h1
        className={cn(
          "shrink-0 whitespace-nowrap text-sm font-semibold tracking-tight text-foreground",
          !activeSavedView && !activeSpace && "sr-only md:not-sr-only",
        )}
      >
        {headingTitle}
      </h1>
      <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
        {formatLibraryCountLabel({ loadedCount: filteredCount, hasNextPage, total: totalCount })}
      </span>
      <SegmentedControl
        aria-label={t("library.surfaceSwitchAria")}
        className="ml-1 shrink-0"
        data-testid="library-surface-toggle"
        size="sm"
      >
        <SegmentedControlItem
          data-testid="library-surface-documents"
          onClick={() => onSurfaceTabChange("documents")}
          pressed={surfaceTab === "documents"}
        >
          {t("library.surfaceDocumentsTab")}
        </SegmentedControlItem>
        <SegmentedControlItem
          data-testid="library-surface-highlights"
          onClick={() => onSurfaceTabChange("highlights")}
          pressed={surfaceTab === "highlights"}
        >
          {t("library.surfaceHighlightsTab")}
        </SegmentedControlItem>
      </SegmentedControl>
    </div>
  );
}

function LibraryHeaderMoreMenu({
  state,
  uploadingPdf,
  onTriggerPdfUpload,
  onOpenHealthAudit,
  onOpenSchemaDialog,
}: {
  readonly state: LibraryWorkspaceState;
  readonly uploadingPdf: boolean;
  readonly onTriggerPdfUpload: () => void;
  readonly onOpenHealthAudit: () => void;
  readonly onOpenSchemaDialog: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const {
    isReadOnly,
    activeSavedView,
    activeSpace,
    tagFilter,
    hasExtraFilters,
    isSavedViewModified,
    handleResetFilters,
    saveViewLayoutMutation,
  } = state;

  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            aria-label={t("common.moreActions")}
            size="icon-sm"
            title={t("common.moreActions")}
            variant="ghost"
          />
        }
      >
        <MoreHorizontalIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem
          data-testid="library-menu-ask-view"
          onClick={() => openAskForViewScope({ activeSavedView, activeSpace, tagFilter })}
        >
          <SparklesIcon />
          <span>{t("library.askCurrentView")}</span>
        </MenuItem>
        {!isReadOnly && (
          <MenuItem data-testid="library-menu-health-audit" onClick={onOpenHealthAudit}>
            <ShieldCheckIcon />
            <span>{t("library.healthAuditMenu")}</span>
          </MenuItem>
        )}
        {!isReadOnly && (
          <MenuItem disabled={uploadingPdf} onClick={onTriggerPdfUpload}>
            <FileSendIcon />
            <span>{t("pdfStudy.uploadPdfBtn")}</span>
          </MenuItem>
        )}
        {activeSpace && !isReadOnly && (
          <MenuItem onClick={onOpenSchemaDialog}>
            <DatabaseIcon />
            <span>{t("library.schemaSettingsButton")}</span>
          </MenuItem>
        )}
        {activeSavedView && isSavedViewModified && (
          <MenuItem
            disabled={saveViewLayoutMutation.isPending}
            onClick={() => saveViewLayoutMutation.mutate()}
          >
            <BookmarkCheckIcon />
            <span>{t("library.saveViewLayout")}</span>
          </MenuItem>
        )}
        {hasExtraFilters && (
          <>
            <MenuSeparator />
            <MenuItem onClick={handleResetFilters}>
              <span>{t("library.clearFilters")}</span>
            </MenuItem>
          </>
        )}
      </MenuPopup>
    </Menu>
  );
}

export function LibraryToolbarHeader({
  state,
  surfaceTab,
  onSurfaceTabChange,
  uploadingPdf,
  onTriggerPdfUpload,
  onOpenHealthAudit,
  onOpenSchemaDialog,
}: LibraryToolbarHeaderProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const {
    navigation,
    canvasWidth,
    updatePreferences,
    isReadOnly,
    viewMode,
    displayOptions,
    displayPopoverOpen,
    setDisplayPopoverOpen,
    updateDisplayOptions,
    activeSavedView,
    activeSpace,
    filteredDocs,
    hasExtraFilters,
    isSavedViewModified,
    handleViewModeChange,
  } = state;

  const showActionsMenu =
    !isReadOnly || (Boolean(activeSavedView) && isSavedViewModified) || hasExtraFilters;

  return (
    <ViewHeaderBar
      actions={
        <div className="flex shrink-0 items-center gap-1.5">
          <LibraryViewSwitcher
            compact
            onViewModeChange={handleViewModeChange}
            viewMode={viewMode}
          />
          <LibraryDisplayOptionsPopover
            canvasWidth={canvasWidth}
            displayOptions={displayOptions}
            onCanvasWidthChange={(next) =>
              updatePreferences({ layout: { workspaceCanvasWidth: next } })
            }
            onOpenChange={setDisplayPopoverOpen}
            onOpenGraph={navigation.openGraph ? () => navigation.openGraph?.() : undefined}
            onUpdateDisplayOptions={updateDisplayOptions}
            open={displayPopoverOpen}
            viewMode={viewMode}
          />
          {showActionsMenu && (
            <LibraryHeaderMoreMenu
              onOpenHealthAudit={onOpenHealthAudit}
              onOpenSchemaDialog={onOpenSchemaDialog}
              onTriggerPdfUpload={onTriggerPdfUpload}
              state={state}
              uploadingPdf={uploadingPdf}
            />
          )}
          {!isReadOnly && (
            <Button
              aria-label={t("library.newDoc")}
              className="active:scale-[0.985] transition-[transform,color,background-color,border-color]"
              onClick={() =>
                navigation.openNewDocument?.({
                  spaceId: activeSpace?.id,
                  kind: activeSpace?.defaultKind === "outline" ? "outline" : "article",
                })
              }
              size="sm"
              title={t("library.newDoc")}
              variant="outline"
            >
              <FilePlusIcon />
              <span className="hidden sm:inline">{t("library.newDoc")}</span>
            </Button>
          )}
        </div>
      }
      testId="library-header"
      title={
        <LibraryHeaderTitleHeading
          activeSavedView={activeSavedView}
          activeSpace={activeSpace}
          filteredCount={filteredDocs.length}
          hasNextPage={Boolean(state.docsQuery.hasNextPage)}
          totalCount={resolveLibraryTotalCount(state.docsQuery.data?.pages)}
          onSurfaceTabChange={onSurfaceTabChange}
          surfaceTab={surfaceTab}
        />
      }
    />
  );
}
