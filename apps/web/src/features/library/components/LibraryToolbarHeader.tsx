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
  BookmarkPlusIcon,
  DatabaseIcon,
  FileSendIcon,
  MoreHorizontalIcon,
  ShieldCheckIcon,
  SparklesIcon,
  StructureIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { buildLibraryContextPackExportRequest } from "../../context-pack/context-pack-export-requests.ts";
import type { DocumentSortField } from "../../shell/typed-properties.ts";
import { toCanonicalFilterRules } from "../../shell/use-view-filter-controller.ts";
import {
  ViewDisplayPopover,
  type ViewDisplayActionItem,
  type ViewDisplayOptionItem,
  type ViewDisplayPopoverProps,
  type ViewDisplayToggleItem,
} from "../../shell/ViewDisplayPopover.tsx";
import { ViewHeaderBar } from "../../shell/ViewHeaderBar.tsx";
import { useWorkspaceShellStore } from "../../shell/workspace-shell-store.ts";
import {
  BOARD_GROUP_SPACE_FIELD,
  computeLibraryBoardGroupSelection,
} from "../library-board-columns.ts";
import { buildLibraryPropertyToggles } from "../library-display-toggles.tsx";
import { LibraryViewSwitcher } from "../LibrarySharedControls.tsx";
import type { LibraryWorkspaceState } from "../useLibraryWorkspace.ts";
import { formatLibraryCountLabel, resolveLibraryTotalCount } from "../library-count-label.ts";

const LIBRARY_SORT_FIELDS: readonly DocumentSortField[] = [
  "updatedAt",
  "createdAt",
  "title",
  "kind",
  "space",
];

function buildLibraryDisplayPopoverProps(state: LibraryWorkspaceState): ViewDisplayPopoverProps {
  const {
    t,
    isReadOnly,
    viewMode,
    canvasWidth,
    updatePreferences,
    displayOptions,
    displayPopoverOpen,
    setDisplayPopoverOpen,
    updateDisplayOptions,
    sortBy,
    sortDir,
    setSortBy,
    setSortDir,
    spaceFilterId,
    kindFilter,
    tagFilter,
    pinnedOnly,
    unreadOnly,
    filterRules,
    searchText,
    activeSpace,
    activeSchemaFields,
    allSchemaFields,
    boardGroupByField,
    setBoardGroupByField,
    tableSortRules,
    tableVisibleColumns,
    tableColumnWidths,
  } = state;

  const sortLabels: Readonly<Record<DocumentSortField, string>> = {
    updatedAt: t("library.sortUpdatedAt"),
    createdAt: t("library.sortCreatedAt"),
    title: t("library.sortTitle"),
    kind: t("library.sortKind"),
    space: t("library.sortSpace"),
  };
  const nextDir = sortDir === "asc" ? "desc" : "asc";
  const dirLabel = sortDir === "asc" ? t("library.sortDirAsc") : t("library.sortDirDesc");

  const toggles: ViewDisplayToggleItem[] = [
    ...(viewMode === "list"
      ? [
          {
            key: "showSplitPreview",
            label: t("library.showSplitPreview"),
            checked: Boolean(displayOptions.showSplitPreview),
            onCheckedChange: (checked: boolean) =>
              updateDisplayOptions({ showSplitPreview: checked }),
          },
        ]
      : []),
    ...buildLibraryPropertyToggles({
      displayOptions,
      onUpdateDisplayOptions: updateDisplayOptions,
      labels: {
        showExcerpt: t("library.showExcerpt"),
        showTags: t("library.showTags"),
        showAdeBadge: t("library.showAdeBadge"),
        showProperties: t("library.showProperties"),
        showEmptyDailies: t("library.showEmptyDailies"),
      },
    }),
  ];

  const usesSplitPreview = viewMode === "list" && Boolean(displayOptions.showSplitPreview);
  const showsCanvasWidth = viewMode === "grid" || (viewMode === "list" && !usesSplitPreview);

  const boardGrouping =
    viewMode === "board"
      ? computeLibraryBoardGroupSelection({
          activeSchemaFields,
          allSchemaFields,
          boardGroupByField,
          hasActiveSpace: Boolean(activeSpace),
        })
      : null;

  const groupByOptions: ViewDisplayOptionItem[] | undefined = boardGrouping
    ? [
        { value: BOARD_GROUP_SPACE_FIELD, label: t("library.boardGroupBySpace") },
        { value: "priority", label: t("library.groupByPriority") },
        ...boardGrouping.selectFields.map((field) => ({ value: field.key, label: field.label })),
      ]
    : undefined;

  const groupByHint =
    boardGrouping &&
    boardGrouping.selectFields.length === 0 &&
    boardGrouping.effectiveGroupField !== BOARD_GROUP_SPACE_FIELD
      ? activeSpace
        ? t("board.noSelectFieldDesc")
        : t("board.noSelectFieldNoSpaceDesc")
      : undefined;

  const footerActions: ViewDisplayActionItem[] | undefined =
    boardGrouping && !isReadOnly
      ? [
          {
            key: "save-board-view",
            label: t("board.saveAsViewButton"),
            icon: <BookmarkPlusIcon className="size-3.5" />,
            onClick: () => {
              setDisplayPopoverOpen(false);
              useWorkspaceShellStore.getState().openSavedViewDialog({
                spaceId: spaceFilterId ?? null,
                kind: kindFilter === "all" ? null : kindFilter,
                tag: tagFilter ?? "",
                pinnedOnly,
                unreadOnly,
                displayMode: "board",
                groupByField: boardGrouping.effectiveGroupField,
                filterRules: toCanonicalFilterRules(filterRules),
                searchText,
                sortRules: tableSortRules,
                visibleColumns: tableVisibleColumns,
                columnWidths: tableColumnWidths,
              });
            },
          },
        ]
      : undefined;

  return {
    open: displayPopoverOpen,
    onOpenChange: setDisplayPopoverOpen,
    compact: true,
    triggerAriaLabel: t("library.displayOptionsAria"),
    triggerTitle: t("library.displayOptionsAria"),
    ...(boardGrouping
      ? {
          groupByLabel: t("board.groupByFieldLabel"),
          groupByValue: boardGrouping.effectiveGroupField,
          groupByOptions,
          groupByVariant: "select" as const,
          groupByHint,
          onGroupByChange: setBoardGroupByField,
        }
      : {}),
    sortControl: {
      sectionLabel: t("library.sortSection"),
      fieldAriaLabel: t("library.sortLabel"),
      value: sortBy,
      options: LIBRARY_SORT_FIELDS.map((field) => ({ value: field, label: sortLabels[field] })),
      onValueChange: (next) => setSortBy(next as DocumentSortField),
      direction: sortDir,
      directionAriaLabel: `${t("library.sortDirectionAria")}: ${dirLabel}`,
      directionTitle: dirLabel,
      directionTestId: "library-sort-dir-toggle",
      onToggleDirection: () => setSortDir(nextDir),
    },
    togglesLabel: t("library.displaySectionProperties"),
    toggles,
    densityValue: displayOptions.density,
    onDensityChange: (density) => updateDisplayOptions({ density }),
    widthControl: showsCanvasWidth
      ? {
          kind: "canvas",
          value: canvasWidth,
          onChange: (next) => updatePreferences({ layout: { workspaceCanvasWidth: next } }),
        }
      : { kind: "none" },
    footerActions,
  };
}

export interface LibraryToolbarHeaderProps {
  readonly state: LibraryWorkspaceState;
  readonly embeddedInSpaceHub?: boolean | undefined;
  readonly surfaceTab: "documents" | "highlights";
  readonly onSurfaceTabChange: (tab: "documents" | "highlights") => void;
  readonly filterSlot?: React.ReactNode | undefined;
  readonly uploadingPdf: boolean;
  readonly onTriggerPdfUpload: () => void;
  readonly onOpenHealthAudit: () => void;
  readonly onOpenSchemaDialog: () => void;
}

function LibraryHeaderTitleHeading({
  embeddedInSpaceHub = false,
  activeSavedView,
  activeSpace,
  filteredCount,
  totalCount,
  hasNextPage,
  surfaceTab,
  onSurfaceTabChange,
}: {
  readonly embeddedInSpaceHub?: boolean | undefined;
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
  const hideHeadingOnCompact = !activeSavedView && !activeSpace;

  return (
    <div className="flex min-w-0 shrink-0 items-center gap-2">
      {!embeddedInSpaceHub ? (
        <>
          {activeSpace && (
            <SpaceIcon color={activeSpace.color} icon={activeSpace.icon} size="sm" withChip />
          )}
          <h1
            className={cn(
              "shrink-0 whitespace-nowrap text-sm font-semibold tracking-tight text-foreground",
              hideHeadingOnCompact && "sr-only md:not-sr-only",
            )}
          >
            {headingTitle}
          </h1>
          <span
            className={cn(
              "shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums",
              hideHeadingOnCompact && "sr-only md:not-sr-only",
            )}
          >
            {formatLibraryCountLabel({ loadedCount: filteredCount, hasNextPage, total: totalCount })}
          </span>
        </>
      ) : null}
      <SegmentedControl
        aria-label={t("library.surfaceSwitchAria")}
        className={cn("shrink-0", !embeddedInSpaceHub && "ml-1")}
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
  onOpenSchemaDialog,
}: {
  readonly state: LibraryWorkspaceState;
  readonly uploadingPdf: boolean;
  readonly onTriggerPdfUpload: () => void;
  readonly onOpenSchemaDialog: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const {
    navigation,
    isReadOnly,
    activeSavedView,
    activeSpace,
    tagFilter,
    filteredDocs,
    docsQuery,
    hasExtraFilters,
    isSavedViewModified,
    handleResetFilters,
    saveViewLayoutMutation,
  } = state;
  const openContextPackExport = useWorkspaceShellStore((s) => s.openContextPackExport);
  const canOpenGraph = typeof navigation.openGraph === "function";
  const handleExportContextPack = (): void => {
    openContextPackExport(
      buildLibraryContextPackExportRequest({
        t,
        activeSavedView,
        activeSpace,
        tagFilter,
        loadedDocIds: filteredDocs.map((doc) => doc.id),
        hasNextPage: Boolean(docsQuery.hasNextPage),
      }),
    );
  };

  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            aria-label={t("common.moreActions")}
            data-testid="library-header-more-menu"
            size="icon-sm"
            title={t("common.moreActions")}
            variant="ghost"
          />
        }
      >
        <MoreHorizontalIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem data-testid="library-menu-export-context-pack" onClick={handleExportContextPack}>
          <SparklesIcon />
          <span>{t("connect.packExportLibraryViewLabel")}</span>
        </MenuItem>
        {canOpenGraph ? (
          <MenuItem
            data-testid="library-menu-open-graph"
            onClick={() => navigation.openGraph(activeSpace?.id ?? null)}
          >
            <StructureIcon />
            <span>{t("library.openGraphLink")}</span>
          </MenuItem>
        ) : null}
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

/**
 * One quiet, first-class entry to the library clinic. It used to hide two levels deep inside the
 * overflow menu, which meant nobody ever found the rollbackable repair that keeps a vault honest.
 */
function LibraryHealthAuditAction({
  onOpenHealthAudit,
}: {
  readonly onOpenHealthAudit: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Button
      aria-label={t("library.healthAuditMenu")}
      className="text-muted-foreground hover:text-foreground"
      data-testid="library-header-health-audit"
      onClick={onOpenHealthAudit}
      size="icon-sm"
      title={t("library.healthAuditMenu")}
      type="button"
      variant="ghost"
    >
      <ShieldCheckIcon className="size-3.5" />
    </Button>
  );
}

export function LibraryToolbarHeader({
  state,
  embeddedInSpaceHub = false,
  surfaceTab,
  onSurfaceTabChange,
  filterSlot,
  uploadingPdf,
  onTriggerPdfUpload,
  onOpenHealthAudit,
  onOpenSchemaDialog,
}: LibraryToolbarHeaderProps): React.ReactElement {
  const {
    navigation,
    isReadOnly,
    viewMode,
    activeSavedView,
    activeSpace,
    filteredDocs,
    hasExtraFilters,
    isSavedViewModified,
    handleViewModeChange,
  } = state;
  const displayPopoverProps = buildLibraryDisplayPopoverProps(state);

  const showActionsMenu =
    !isReadOnly ||
    typeof navigation.openGraph === "function" ||
    (Boolean(activeSavedView) && isSavedViewModified) ||
    hasExtraFilters;

  return (
    <ViewHeaderBar
      actions={
        <div className="flex shrink-0 items-center gap-1.5">
          {filterSlot}
          {isReadOnly ? null : <LibraryHealthAuditAction onOpenHealthAudit={onOpenHealthAudit} />}
          {surfaceTab === "documents" ? (
            <>
              <LibraryViewSwitcher
                compact
                onViewModeChange={handleViewModeChange}
                viewMode={viewMode}
              />
              <ViewDisplayPopover {...displayPopoverProps} />
            </>
          ) : null}
          {showActionsMenu && (
            <LibraryHeaderMoreMenu
              onOpenSchemaDialog={onOpenSchemaDialog}
              onTriggerPdfUpload={onTriggerPdfUpload}
              state={state}
              uploadingPdf={uploadingPdf}
            />
          )}
        </div>
      }
      testId="library-header"
      title={
        <LibraryHeaderTitleHeading
          activeSavedView={activeSavedView}
          activeSpace={activeSpace}
          embeddedInSpaceHub={embeddedInSpaceHub}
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
