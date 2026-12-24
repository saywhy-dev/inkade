import type { DocumentKind, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, FilterSelect, Switch, type SwitchProps } from "@inkade/ui";
import { CloseIcon, ListIcon, MaximizeIcon, RefreshIcon, StructureIcon, ZoomInIcon, ZoomOutIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useRef } from "react";
import { getDocumentKindOptions } from "../../components/shell/domain-labels.ts";
import { WorkspaceSearchInput } from "../../features/shell/WorkspaceSearchInput.tsx";
import type { GraphScopeResult } from "./graph-scope.ts";
import { dispatchGraphCameraZoom, publishGraphToolbarEmptyState } from "./graph-layout.ts";

const GRAPH_SWITCH_STYLE: NonNullable<SwitchProps["style"]> = {
  "--cui-switch-inline-size": "1.75rem",
  "--cui-switch-height": "1rem",
  "--cui-switch-thumb-inline-size": "0.75rem",
};

export interface GraphToolbarProps {
  readonly searchQuery: string;
  readonly spaceFilter: SpaceId | null;
  readonly kindFilter: DocumentKind | null;
  readonly tagFilter: string | null;
  readonly includeSemantic: boolean;
  readonly includeIsolated: boolean;
  readonly spaces: readonly Space[];
  readonly availableTags: readonly string[];
  readonly nodeCount: number;
  readonly edgeCount: number;
  readonly onSearchQueryChange: (query: string) => void;
  readonly onSpaceFilterChange: (spaceId: SpaceId | null) => void;
  readonly onKindFilterChange: (kind: DocumentKind | null) => void;
  readonly onTagFilterChange: (tag: string | null) => void;
  readonly onIncludeSemanticChange: (next: boolean) => void;
  readonly onIncludeIsolatedChange: (next: boolean) => void;
  readonly onRunLayout: () => void;
  readonly onResetCamera: () => void;
  readonly onZoomIn?: (() => void) | undefined;
  readonly onZoomOut?: (() => void) | undefined;
  readonly onClearFilters: () => void;
  readonly scope: GraphScopeResult;
  readonly scopeExpanded: boolean;
  readonly scopeSpaceName?: string | undefined;
  readonly onToggleScopeExpanded: () => void;
  readonly viewMode?: "canvas" | "list" | undefined;
  readonly onViewModeChange?: ((mode: "canvas" | "list") => void) | undefined;
}

/**
 * Explains exactly what the canvas is showing. Without this the default bounded scope would look
 * like data loss; with it, "show everything" is one obvious click away.
 */
function GraphScopeBanner({
  scope,
  scopeExpanded,
  scopeSpaceName,
  onToggleScopeExpanded,
}: {
  readonly scope: GraphScopeResult;
  readonly scopeExpanded: boolean;
  readonly scopeSpaceName?: string | undefined;
  readonly onToggleScopeExpanded: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const hiddenCount = Math.max(0, scope.totalNodeCount - scope.nodes.length);
  const label = scopeExpanded
    ? t("graph.scopeExpandedNotice", { total: scope.totalNodeCount, edges: scope.totalEdgeCount })
    : scopeSpaceName
      ? t("graph.scopeBannerFiltered", {
          space: scopeSpaceName,
          days: scope.windowDays,
          limit: scope.nodeLimit,
          total: scope.totalNodeCount,
        })
      : t("graph.scopeBanner", {
          days: scope.windowDays,
          limit: scope.nodeLimit,
          total: scope.totalNodeCount,
        });

  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 bg-muted/30 px-3 py-1.5 text-[11px] text-muted-foreground sm:px-4"
      data-testid="graph-scope-banner"
    >
      <span className="min-w-0" title={hiddenCount > 0 ? t("graph.scopeHiddenHint", { hidden: hiddenCount }) : undefined}>
        {label}
      </span>
      <Button
        data-testid="graph-scope-toggle"
        onClick={onToggleScopeExpanded}
        size="xs"
        type="button"
        variant="outline"
      >
        <span>{scopeExpanded ? t("graph.scopeCollapseAll") : t("graph.scopeExpandAll")}</span>
      </Button>
    </div>
  );
}

function GraphToolbarHeader({
  nodeCount,
  edgeCount,
  viewMode,
  onViewModeChange,
  onRunLayout,
  onResetCamera,
  onZoomIn,
  onZoomOut,
}: {
  readonly nodeCount: number;
  readonly edgeCount: number;
  readonly viewMode: "canvas" | "list";
  readonly onViewModeChange?: ((mode: "canvas" | "list") => void) | undefined;
  readonly onRunLayout: () => void;
  readonly onResetCamera: () => void;
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 sm:px-4">
      <div className="flex min-w-0 items-center gap-2.5">
        <h1 className="truncate text-sm font-semibold tracking-tight text-foreground">
          {t("graph.pageTitle")}
        </h1>
        <span className="hidden text-xs text-muted-foreground sm:inline">
          {t("graph.statsSummary", { nodes: nodeCount, edges: edgeCount })}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
        {onViewModeChange ? (
          <Button
            data-testid="graph-view-mode-toggle"
            onClick={() => onViewModeChange(viewMode === "canvas" ? "list" : "canvas")}
            size="xs"
            type="button"
            variant="outline"
          >
            {viewMode === "canvas" ? <ListIcon /> : <StructureIcon />}
            <span>{viewMode === "canvas" ? t("graph.listViewToggle") : t("graph.canvasViewToggle")}</span>
          </Button>
        ) : null}
        {viewMode === "canvas" ? (
          <>
            <Button
              aria-label={t("graph.zoomOut")}
              data-testid="graph-zoom-out"
              onClick={onZoomOut}
              size="icon-xs"
              title={t("graph.zoomOut")}
              type="button"
              variant="outline"
            >
              <ZoomOutIcon className="size-3.5" />
            </Button>
            <Button
              aria-label={t("graph.zoomIn")}
              data-testid="graph-zoom-in"
              onClick={onZoomIn}
              size="icon-xs"
              title={t("graph.zoomIn")}
              type="button"
              variant="outline"
            >
              <ZoomInIcon className="size-3.5" />
            </Button>
            <Button onClick={onRunLayout} size="xs" type="button" variant="outline">
              <RefreshIcon />
              <span>{t("graph.runLayout")}</span>
            </Button>
            <Button onClick={onResetCamera} size="xs" type="button" variant="ghost">
              <MaximizeIcon />
              <span>{t("graph.resetCamera")}</span>
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}

function GraphToolbarFilters({
  searchQuery,
  spaceFilter,
  kindFilter,
  tagFilter,
  includeSemantic,
  includeIsolated,
  availableTags,
  activeSpaceOptions,
  kindOptions,
  tagOptions,
  onSearchQueryChange,
  onSpaceFilterChange,
  onKindFilterChange,
  onTagFilterChange,
  onIncludeSemanticChange,
  onIncludeIsolatedChange,
  onClearFilters,
}: {
  readonly searchQuery: string;
  readonly spaceFilter: SpaceId | null;
  readonly kindFilter: DocumentKind | null;
  readonly tagFilter: string | null;
  readonly includeSemantic: boolean;
  readonly includeIsolated: boolean;
  readonly availableTags: readonly string[];
  readonly activeSpaceOptions: ReadonlyArray<{ readonly value: SpaceId; readonly label: string }>;
  readonly kindOptions: ReadonlyArray<{ readonly value: DocumentKind; readonly label: string }>;
  readonly tagOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  readonly onSearchQueryChange: (query: string) => void;
  readonly onSpaceFilterChange: (spaceId: SpaceId | null) => void;
  readonly onKindFilterChange: (kind: DocumentKind | null) => void;
  readonly onTagFilterChange: (tag: string | null) => void;
  readonly onIncludeSemanticChange: (next: boolean) => void;
  readonly onIncludeIsolatedChange: (next: boolean) => void;
  readonly onClearFilters: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const hasActiveFilters =
    searchQuery.trim().length > 0 ||
    spaceFilter !== null ||
    kindFilter !== null ||
    tagFilter !== null ||
    includeSemantic ||
    includeIsolated;
  return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border/50 px-3 py-1.5 sm:px-4">
        <div className="w-full sm:w-52 lg:w-60 sm:flex-none">
          <WorkspaceSearchInput
            ariaLabel={t("graph.searchPlaceholder")}
            className="h-8 text-xs sm:h-7"
            onChange={onSearchQueryChange}
            placeholder={t("graph.searchPlaceholder")}
            size="sm"
            testId="graph-search-input"
            value={searchQuery}
          />
        </div>

        <FilterSelect<SpaceId>
          allLabel={t("graph.filterSpaceAll")}
          ariaLabel={t("graph.filterSpaceAll")}
          className="w-28 text-xs"
          onValueChange={onSpaceFilterChange}
          options={activeSpaceOptions}
          size="sm"
          testId="graph-filter-space"
          value={spaceFilter}
        />

        <FilterSelect<DocumentKind>
          allLabel={t("graph.filterKindAll")}
          ariaLabel={t("graph.filterKindAll")}
          className="w-24 text-xs"
          onValueChange={onKindFilterChange}
          options={kindOptions}
          size="sm"
          testId="graph-filter-kind"
          value={kindFilter}
        />

        {availableTags.length > 0 || tagFilter !== null ? (
          <FilterSelect<string>
            allLabel={t("graph.filterTagAll")}
            ariaLabel={t("graph.filterTagAll")}
            className="w-24 text-xs"
            onValueChange={onTagFilterChange}
            options={tagOptions}
            size="sm"
            testId="graph-filter-tag"
            value={tagFilter}
          />
        ) : null}

        <div className="flex flex-wrap items-center gap-3 pl-0.5">
          <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 py-0.5 text-xs font-medium text-foreground select-none">
            <Switch
              aria-label={t("graph.toggleSemantic")}
              checked={includeSemantic}
              onCheckedChange={onIncludeSemanticChange}
              style={GRAPH_SWITCH_STYLE}
            />
            <span className="whitespace-nowrap">{t("graph.toggleSemantic")}</span>
          </label>

          <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 py-0.5 text-xs font-medium text-foreground select-none">
            <Switch
              aria-label={t("graph.toggleIsolated")}
              checked={includeIsolated}
              onCheckedChange={onIncludeIsolatedChange}
              style={GRAPH_SWITCH_STYLE}
            />
            <span className="whitespace-nowrap">{t("graph.toggleIsolated")}</span>
          </label>
        </div>
        {hasActiveFilters ? (
          <Button
            className="h-8 text-muted-foreground hover:text-foreground sm:h-7"
            data-testid="graph-clear-filters"
            onClick={onClearFilters}
            size="xs"
            type="button"
            variant="ghost"
          >
            <CloseIcon />
            <span>{t("inbox.clearFilter")}</span>
          </Button>
        ) : null}
      </div>
  );
}

export function GraphToolbar(props: GraphToolbarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const {
    searchQuery,
    spaceFilter,
    kindFilter,
    tagFilter,
    includeSemantic,
    includeIsolated,
    spaces,
    availableTags,
    nodeCount,
    edgeCount,
    onSearchQueryChange,
    onSpaceFilterChange,
    onKindFilterChange,
    onTagFilterChange,
    onIncludeSemanticChange,
    onIncludeIsolatedChange,
    onRunLayout,
    onResetCamera,
    onZoomIn,
    onZoomOut,
    onClearFilters,
    scope,
    scopeExpanded,
    scopeSpaceName,
    onToggleScopeExpanded,
    viewMode = "canvas",
    onViewModeChange,
  } = props;

  const hasActiveFilters =
    searchQuery.trim().length > 0 ||
    spaceFilter !== null ||
    kindFilter !== null ||
    tagFilter !== null;
  const onClearFiltersRef = useRef(onClearFilters);
  const onIncludeIsolatedChangeRef = useRef(onIncludeIsolatedChange);
  useEffect(() => {
    onClearFiltersRef.current = onClearFilters;
    onIncludeIsolatedChangeRef.current = onIncludeIsolatedChange;
  });
  useEffect(() => {
    publishGraphToolbarEmptyState({
      hasActiveFilters,
      includeIsolated,
      onClearFilters: () => onClearFiltersRef.current(),
      onShowIsolated: () => onIncludeIsolatedChangeRef.current(true),
    });
    return () => {
      publishGraphToolbarEmptyState(null);
    };
  }, [hasActiveFilters, includeIsolated]);

  const activeSpaceOptions = useMemo(
    () =>
      spaces
        .filter((s) => s.archivedAt === null)
        .map((s) => ({ value: s.id, label: s.name })),
    [spaces],
  );
  const kindOptions = useMemo(() => getDocumentKindOptions(t, "short"), [t]);
  const tagOptions = useMemo(() => {
    const seen = new Set(availableTags);
    const items = availableTags.map((tag) => ({ value: tag, label: `#${tag}` }));
    if (tagFilter !== null && !seen.has(tagFilter)) {
      items.unshift({ value: tagFilter, label: `#${tagFilter}` });
    }
    return items;
  }, [availableTags, tagFilter]);

  return (
    <div className="flex flex-col border-b bg-background/95">
      <GraphToolbarHeader
        edgeCount={edgeCount}
        nodeCount={nodeCount}
        onResetCamera={onResetCamera}
        onRunLayout={onRunLayout}
        onViewModeChange={onViewModeChange}
        onZoomIn={onZoomIn ?? (() => dispatchGraphCameraZoom("zoom-in"))}
        onZoomOut={onZoomOut ?? (() => dispatchGraphCameraZoom("zoom-out"))}
        viewMode={viewMode}
      />
      <GraphScopeBanner
        onToggleScopeExpanded={onToggleScopeExpanded}
        scope={scope}
        scopeExpanded={scopeExpanded}
        scopeSpaceName={scopeSpaceName}
      />

      <GraphToolbarFilters
        activeSpaceOptions={activeSpaceOptions}
        availableTags={availableTags}
        includeIsolated={includeIsolated}
        includeSemantic={includeSemantic}
        kindFilter={kindFilter}
        kindOptions={kindOptions}
        onClearFilters={onClearFilters}
        onIncludeIsolatedChange={onIncludeIsolatedChange}
        onIncludeSemanticChange={onIncludeSemanticChange}
        onKindFilterChange={onKindFilterChange}
        onSearchQueryChange={onSearchQueryChange}
        onSpaceFilterChange={onSpaceFilterChange}
        onTagFilterChange={onTagFilterChange}
        searchQuery={searchQuery}
        spaceFilter={spaceFilter}
        tagFilter={tagFilter}
        tagOptions={tagOptions}
      />
    </div>
  );
}
