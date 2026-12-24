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
import { type CardOpenMode, usePreferencesStore } from "../../shell/preferences-store.ts";
import { useWorkspaceShellStore } from "../../shell/workspace-shell-store.ts";
import {
  BOARD_GROUP_SPACE_FIELD,
  computeLibraryBoardGroupSelection,
} from "../library-board-columns.ts";
import { buildLibraryPropertyToggles } from "../library-display-toggles.tsx";
import { LibraryViewSwitcher } from "../LibrarySharedControls.tsx";
import type { LibraryWorkspaceState } from "../useLibraryWorkspace.ts";
import { formatLibraryCountLabel, resolveLibraryTotalCount } from "../library-count-label.ts";
import {
  BUILTIN_COLUMN_IDS,
  isPersistableSortField,
  RESERVED_BUILT_IN_COLS,
} from "../table/column-registry.ts";
import type { LibraryHighlightsSummary } from "../types.ts";
import {
  LIBRARY_PROJECTION_SORT_FIELDS,
  LIBRARY_VIEW_MODES,
  SORT_DIRECTIONS,
  SAVED_VIEW_DISPLAY_MODES,
} from "@inkade/core";

const LIBRARY_SORT_FIELDS: readonly DocumentSortField[] = LIBRARY_PROJECTION_SORT_FIELDS.values;

function buildLibrarySortControl(state: LibraryWorkspaceState): ViewDisplayPopoverProps["sortControl"] {
  const {
    t,
    viewMode,
    sortBy,
    sortDir,
    setSortBy,
    setSortDir,
    applyLibrarySort,
    tableSortRules,
    setTableSortRules,
    activeSchemaFields,
    allSchemaFields,
  } = state;

  const sortLabels: Readonly<Record<DocumentSortField, string>> = {
    updatedAt: t("library.sortUpdatedAt"),
    createdAt: t("library.sortCreatedAt"),
    title: t("library.sortTitle"),
    kind: t("library.sortKind"),
    space: t("library.sortSpace"),
  };

  const primaryTableSort = viewMode === LIBRARY_VIEW_MODES.byKey.Table ? tableSortRules?.[0] : undefined;
  const activeField = primaryTableSort?.field ?? sortBy;
  const activeDir = primaryTableSort?.dir ?? sortDir;
  const nextActiveDir = activeDir === SORT_DIRECTIONS.byKey.Asc ? "desc" : "asc";
  const dirLabel = activeDir === SORT_DIRECTIONS.byKey.Asc ? t("library.sortDirAsc") : t("library.sortDirDesc");

  const options: ViewDisplayOptionItem[] = LIBRARY_SORT_FIELDS.map((field) => ({
    value: field,
    label: sortLabels[field],
  }));

  if (viewMode === LIBRARY_VIEW_MODES.byKey.Table) {
    const schemaFields = activeSchemaFields.length > 0 ? activeSchemaFields : allSchemaFields;
    const priorityField = schemaFields.find((f) => f.key === BUILTIN_COLUMN_IDS.priority);
    options.push({
      value: BUILTIN_COLUMN_IDS.priority,
      label: priorityField?.label ?? t("library.colPriority"),
    });
    for (const field of schemaFields) {
      if (field.showInTable && !RESERVED_BUILT_IN_COLS.has(field.key)) {
        options.push({ value: field.key, label: field.label });
      }
    }
    if (primaryTableSort && !options.some((opt) => opt.value === primaryTableSort.field)) {
      const matchedField = schemaFields.find((f) => f.key === primaryTableSort.field);
      options.push({
        value: primaryTableSort.field,
        label: matchedField?.label ?? t("library.sortCustomField"),
      });
    }
  }

  return {
    sectionLabel: t("library.sortSection"),
    fieldAriaLabel: t("library.sortLabel"),
    value: activeField,
    options,
    onValueChange: (next) => {
      if (viewMode === LIBRARY_VIEW_MODES.byKey.Table) {
        if (isPersistableSortField(next)) {
          applyLibrarySort(next, activeDir);
        }
        setTableSortRules([{ field: next, dir: activeDir }]);
        return;
      }
      setSortBy(next as DocumentSortField);
    },
    direction: activeDir,
    directionAriaLabel: `${t("library.sortDirectionAria")}: ${dirLabel}`,
    directionTitle: dirLabel,
    directionTestId: "library-sort-dir-toggle",
    onToggleDirection: () => {
      if (viewMode === LIBRARY_VIEW_MODES.byKey.Table && primaryTableSort) {
        if (isPersistableSortField(primaryTableSort.field)) {
          applyLibrarySort(primaryTableSort.field, nextActiveDir);
        }
        setTableSortRules([{ field: primaryTableSort.field, dir: nextActiveDir }]);
        return;
      }
      setSortDir(nextActiveDir);
    },
  };
}

function buildLibraryDisplayPopoverProps(
  state: LibraryWorkspaceState,
  cardOpenModeControl: {
    readonly value: CardOpenMode;
    readonly onChange: (next: CardOpenMode) => void;
  },
): ViewDisplayPopoverProps {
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

  const propertyToggles = buildLibraryPropertyToggles({
    displayOptions,
    onUpdateDisplayOptions: updateDisplayOptions,
    labels: {
      showExcerpt: t("library.showExcerpt"),
      showTags: t("library.showTags"),
      showAdeBadge: t("library.showAdeBadge"),
      showProperties: t("library.showProperties"),
      showEmptyDailies: t("library.showEmptyDailies"),
    },
  }).filter((item) => viewMode !== LIBRARY_VIEW_MODES.byKey.Table || item.key !== "showExcerpt");

  const toggles: ViewDisplayToggleItem[] = [
    ...(viewMode === LIBRARY_VIEW_MODES.byKey.List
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
    ...propertyToggles,
  ];

  const usesSplitPreview = viewMode === LIBRARY_VIEW_MODES.byKey.List && Boolean(displayOptions.showSplitPreview);
  const showsCanvasWidth = viewMode === LIBRARY_VIEW_MODES.byKey.Grid || (viewMode === LIBRARY_VIEW_MODES.byKey.List && !usesSplitPreview);

  const boardGrouping =
    viewMode === LIBRARY_VIEW_MODES.byKey.Board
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
        ...boardGrouping.selectFields
          .filter((field) => field.key !== "priority")
          .map((field) => ({ value: field.key, label: field.label })),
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
                displayMode: SAVED_VIEW_DISPLAY_MODES.byKey.Board,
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
    sortControl: buildLibrarySortControl(state),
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
    cardOpenModeControl,
    footerActions,
  };
}

export interface LibraryToolbarHeaderProps {
  readonly state: LibraryWorkspaceState;
  readonly embeddedInSpaceHub?: boolean | undefined;
  readonly surfaceTab: "documents" | "highlights";
  readonly onSurfaceTabChange: (tab: "documents" | "highlights") => void;
  readonly filterSlot?: React.ReactNode | undefined;
  readonly highlightsSummary?: LibraryHighlightsSummary | null | undefined;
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
  highlightsSummary,
  surfaceTab,
  onSurfaceTabChange,
}: {
  readonly embeddedInSpaceHub?: boolean | undefined;
  readonly activeSavedView: SavedView | null;
  readonly activeSpace: Space | null;
  readonly filteredCount: number;
  readonly totalCount?: number | null | undefined;
  readonly hasNextPage: boolean;
  readonly highlightsSummary?: LibraryHighlightsSummary | null | undefined;
  readonly surfaceTab: "documents" | "highlights";
  readonly onSurfaceTabChange: (tab: "documents" | "highlights") => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const headingTitle = activeSavedView?.name ?? activeSpace?.name ?? t("library.title");
  const hideHeadingOnCompact = !activeSavedView && !activeSpace;
  const countText =
    surfaceTab === "highlights"
      ? highlightsSummary
        ? t("library.highlightsCountLabel", { count: highlightsSummary.total })
        : null
      : formatLibraryCountLabel({ loadedCount: filteredCount, hasNextPage, total: totalCount });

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
          {countText !== null ? (
            <span
              className={cn(
                "shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums",
                hideHeadingOnCompact && "sr-only md:not-sr-only",
              )}
              data-testid="library-header-count"
            >
              {countText}
            </span>
          ) : null}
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
  surfaceTab,
  highlightsSummary,
  uploadingPdf,
  onTriggerPdfUpload,
  onOpenSchemaDialog,
}: {
  readonly state: LibraryWorkspaceState;
  readonly surfaceTab: "documents" | "highlights";
  readonly highlightsSummary?: LibraryHighlightsSummary | null | undefined;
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
        {surfaceTab === "highlights" ? (
          <>
            {highlightsSummary ? (
              <MenuItem
                data-testid="library-menu-export-highlights-pack"
                disabled={highlightsSummary.loadedCount === 0}
                onClick={highlightsSummary.onExportContextPack}
              >
                <SparklesIcon />
                <span>
                  {t("connect.packExportHighlightFilterLabel", {
                    count: highlightsSummary.loadedCount,
                  })}
                </span>
              </MenuItem>
            ) : null}
            {highlightsSummary?.hasFilters ? (
              <>
                <MenuSeparator />
                <MenuItem
                  data-testid="library-menu-clear-highlights-filters"
                  onClick={highlightsSummary.onResetFilters}
                >
                  <span>{t("library.clearFilters")}</span>
                </MenuItem>
              </>
            ) : null}
          </>
        ) : (
          <>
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
            {activeSpace && !isReadOnly && state.viewMode === LIBRARY_VIEW_MODES.byKey.List && (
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
  highlightsSummary,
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
  const cardOpenMode = usePreferencesStore((s) => s.cardOpenMode);
  const setCardOpenMode = usePreferencesStore((s) => s.setCardOpenMode);
  const displayPopoverProps = buildLibraryDisplayPopoverProps(state, {
    value: cardOpenMode,
    onChange: setCardOpenMode,
  });

  const showActionsMenu =
    surfaceTab === "highlights"
      ? Boolean(highlightsSummary)
      : !isReadOnly ||
        typeof navigation.openGraph === "function" ||
        (Boolean(activeSavedView) && isSavedViewModified) ||
        hasExtraFilters;

  return (
    <ViewHeaderBar
      actions={
        <div className="flex shrink-0 items-center gap-1.5">
          {filterSlot}
          {surfaceTab === "documents" ? (
            <>
              {isReadOnly ? null : <LibraryHealthAuditAction onOpenHealthAudit={onOpenHealthAudit} />}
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
              highlightsSummary={highlightsSummary}
              onOpenSchemaDialog={onOpenSchemaDialog}
              onTriggerPdfUpload={onTriggerPdfUpload}
              state={state}
              surfaceTab={surfaceTab}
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
          highlightsSummary={highlightsSummary}
          totalCount={resolveLibraryTotalCount(state.docsQuery.data?.pages)}
          onSurfaceTabChange={onSurfaceTabChange}
          surfaceTab={surfaceTab}
        />
      }
    />
  );
}
