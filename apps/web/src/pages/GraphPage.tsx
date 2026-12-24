import {
  asDocumentId,
  asProjectId,
  CORE_ENTITY_TYPES,
  formatInkadeDeepLink,
  ignoreExpectedError,
  type DocumentKind,
  type EntityType,
  type SpaceId,
  type WorkspaceGraphNode,
  ENTITY_LINK_RELATION_KINDS,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useCreateEntityLinkMutation,
  useInkadeDocument,
  useInkadeSpaces,
  useInkadeWorkspaceGraph,
  useLinkDocumentTargetMutation,
} from "@inkade/client-runtime";
import { useInkadeClient } from "@inkade/sdk/react";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { INKADE_MEDIA_QUERIES } from "@inkade/ui";
import { useMediaQuery } from "usehooks-ts";
import { getDocumentKindLabels } from "../components/shell/domain-labels.ts";
import { copyTextToClipboard } from "../features/context-pack/clipboard.ts";
import { buildGraphNodeContextMenuEntries } from "../features/shell/EntityContextMenus.tsx";
import { useAppNavigation, type AppNavigationAdapter } from "../features/shell/navigation.ts";
import { inkadeNotifier } from "../features/shell/notifier.ts";
import { usePaperMode, useSurfaceTheme, useThemePreference } from "../features/shell/preferences-store.ts";
import type { GraphSearchParams } from "../features/shell/route-search.ts";
import {
  buildCurrentRouteRestoreKey,
  consumeRouteContextSnapshot,
  peekRouteContextSnapshot,
  useRegisterRouteSnapshotCapturer,
  type RouteGraphCameraState,
  type RouteGraphSnapshot,
} from "../features/shell/useWorkspaceListReturnRestore.ts";
import { useWorkspaceShellStore } from "../features/shell/workspace-shell-store.ts";
import { GraphCanvas } from "./graph/GraphCanvas.tsx";
import { GraphListView } from "./graph/GraphListView.tsx";
import { resolveGraphPrimaryNodeTarget } from "./graph/graph-navigation.ts";
import { computeGraphNeighbors } from "./graph/graph-neighbors.ts";
import { buildGraphologyInstance } from "./graph/graph-layout.ts";
import { resolveGraphScope, resolveIsolatedGraphFallback } from "./graph/graph-scope.ts";
import { GraphNodeDrawer } from "./graph/GraphNodeDrawer.tsx";
import { GraphToolbar } from "./graph/GraphToolbar.tsx";
import { type GraphThemePalette, resolveGraphThemePalette } from "./graph/graph-theme.ts";

function computeGraphLayoutVersion(
  layoutEpoch: number,
  nodes: readonly WorkspaceGraphNode[],
): string {
  return `v1:${layoutEpoch}:${nodes.map((n) => n.id).join(",")}`;
}

export function resolveGraphRestorableCamera(
  snapshot: RouteGraphSnapshot | null,
  currentLayoutVersion: string,
): RouteGraphCameraState | undefined {
  if (!snapshot || snapshot.kind !== "graph") return undefined;
  if (snapshot.layoutVersion !== currentLayoutVersion) return undefined;
  return snapshot.camera;
}

export { buildGraphologyInstance, resolveGraphThemePalette, type GraphThemePalette };

function useSyncedGraphPalette(graphProbeRef: React.RefObject<HTMLDivElement | null>): GraphThemePalette {
  const { surfaceTheme } = useSurfaceTheme();
  const { paperMode } = usePaperMode();
  const { effectiveTheme } = useThemePreference();
  const [palette, setPalette] = useState<GraphThemePalette>(() =>
    resolveGraphThemePalette(surfaceTheme, paperMode, effectiveTheme, null),
  );

  // Sync theme palette synchronously in layout phase to eliminate the 1-frame fallback flicker.
  useLayoutEffect(() => {
    const syncPalette = (): void => {
      setPalette(resolveGraphThemePalette(surfaceTheme, paperMode, effectiveTheme, graphProbeRef.current));
    };
    syncPalette();
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(syncPalette);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-accent", "data-surface", "data-paper", "data-skin", "data-theme"],
    });
    return () => observer.disconnect();
  }, [effectiveTheme, graphProbeRef, paperMode, surfaceTheme]);

  return palette;
}

function computeAvailableTags(nodes: readonly WorkspaceGraphNode[]): string[] {
  const counts = new Map<string, number>();
  for (const node of nodes) {
    for (const tag of node.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 30)
    .map(([tag]) => tag);
}

function computeSearchMatchedIds(
  nodes: readonly WorkspaceGraphNode[],
  searchQuery: string,
): ReadonlySet<string> | null {
  const needle = searchQuery.trim().toLowerCase();
  if (!needle) return null;
  const matched = new Set<string>();
  for (const node of nodes) {
    if (
      node.title.toLowerCase().includes(needle) ||
      node.tags.some((tag) => tag.toLowerCase().includes(needle))
    ) {
      matched.add(node.id);
    }
  }
  return matched;
}

function openGraphPrimaryNode(
  node: WorkspaceGraphNode,
  navigation: AppNavigationAdapter,
): void {
  const target = resolveGraphPrimaryNodeTarget(node);
  if (!target) return;
  if (target.kind === CORE_ENTITY_TYPES.byKey.Project) {
    navigation.openProject(asProjectId(target.projectId));
    return;
  }
  if (target.kind === CORE_ENTITY_TYPES.byKey.Task) {
    navigation.openTasks({ taskId: target.taskId });
    return;
  }
  if (target.kind === CORE_ENTITY_TYPES.byKey.Document) {
    navigation.openSidePeek(target.documentId);
    return;
  }
}

function useGraphLinkActions(nodeById: ReadonlyMap<string, WorkspaceGraphNode>) {
  const { t } = useInkadeTranslation();
  const linkTargetMutation = useLinkDocumentTargetMutation({
    onSuccess: (res, vars) => {
      const targetTitle = nodeById.get(vars.targetDocumentId)?.title ?? "";
      inkadeNotifier.success(t(res.alreadyLinked ? "graph.alreadyLinkedToast" : "graph.linkedToast", { title: targetTitle }));
    },
    onError: (err) => inkadeNotifier.error(t("graph.linkFailedToast"), err),
  });
  const createEntityLinkMutation = useCreateEntityLinkMutation({
    onSuccess: (link) => {
      const targetTitle = link.dstId ? (nodeById.get(link.dstId)?.title ?? "") : "";
      inkadeNotifier.success(t("graph.linkedToast", { title: targetTitle }));
    },
    onError: (err) => inkadeNotifier.error(t("graph.linkFailedToast"), err),
  });

  const handleLinkSemantic = (source: WorkspaceGraphNode, target: WorkspaceGraphNode): void => {
    if (source.entityType === CORE_ENTITY_TYPES.byKey.Document && target.entityType === CORE_ENTITY_TYPES.byKey.Document) {
      linkTargetMutation.mutate({
        documentId: asDocumentId(source.id),
        targetDocumentId: asDocumentId(target.id),
      });
      return;
    }
    createEntityLinkMutation.mutate({
      srcType: source.entityType,
      srcId: source.id,
      dstType: target.entityType,
      dstId: target.id,
      relationKind: ENTITY_LINK_RELATION_KINDS.byKey.RelatesTo,
    });
  };

  return {
    handleLinkSemantic,
    linkPending: linkTargetMutation.isPending || createEntityLinkMutation.isPending,
  };
}

interface GraphFiltersState {
  readonly searchQuery: string;
  readonly spaceId: SpaceId | null;
  readonly kind: DocumentKind | null;
  readonly entityTypes: readonly EntityType[];
  readonly tag: string | null;
  readonly includeSemantic: boolean;
  readonly includeIsolated: boolean;
}

const DEFAULT_GRAPH_FILTERS: GraphFiltersState = {
  searchQuery: "",
  spaceId: null,
  kind: null,
  entityTypes: [],
  tag: null,
  // A whole-vault semantic + isolated graph is the day-30 hairball: both stay off by default.
  includeSemantic: false,
  includeIsolated: false,
};

export interface GraphPageProps {
  /** Space the user was already looking at when they opened the graph. */
  readonly focusSpaceId?: SpaceId | null | undefined;
  readonly urlState?: GraphSearchParams | undefined;
  readonly onUrlStateChange?: ((patch: Partial<GraphSearchParams>) => void) | undefined;
}

function buildInitialGraphFilters(
  urlState: GraphSearchParams | undefined,
  focusSpaceId: SpaceId | null,
): GraphFiltersState {
  return {
    ...DEFAULT_GRAPH_FILTERS,
    searchQuery: urlState?.q ?? "",
    spaceId: urlState?.spaceId ?? focusSpaceId,
    kind: urlState?.kind ?? null,
    tag: urlState?.tag ?? null,
    includeSemantic: urlState?.semantic ?? false,
    includeIsolated: urlState?.isolated ?? false,
  };
}

function useHasWebGlSupport(): boolean {
  return useMemo(() => {
    if (typeof document === "undefined") return false;
    try {
      const canvas = document.createElement("canvas");
      const gl = canvas.getContext("webgl2") || canvas.getContext("webgl");
      if (!gl) return false;
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      return true;
    } catch (err) {
      ignoreExpectedError(err, "unsupported_platform");
      return false;
    }
  }, []);
}

function useGraphIsolatedFallback(
  client: ReturnType<typeof useInkadeClient>,
  filters: GraphFiltersState,
  graphQuery: ReturnType<typeof useInkadeWorkspaceGraph>,
): {
  readonly showIsolatedFallback: boolean;
  readonly rawNodes: readonly WorkspaceGraphNode[];
  readonly rawEdges: ReturnType<typeof useInkadeWorkspaceGraph>["data"] extends infer T
    ? T extends { readonly edges: infer E }
      ? E
      : readonly []
    : readonly [];
} {
  const [isolatedFallback, setIsolatedFallback] = useState<{
    readonly key: string;
    readonly nodes: readonly WorkspaceGraphNode[];
  } | null>(null);
  const isolatedFallbackKey = JSON.stringify({
    spaceId: filters.spaceId ?? null,
    kind: filters.kind ?? null,
    tag: filters.tag ?? null,
    includeSemantic: filters.includeSemantic,
  });
  const connectedGraphIsEmpty =
    !graphQuery.isPending &&
    !graphQuery.isError &&
    (graphQuery.data?.nodes?.length ?? 0) === 0;

  // A brand-new vault has no wikilinks, so the default connected-only query is empty even though
  // there are recent notes. Probe once with isolated nodes included; the normal 90-day/200-node
  // window below still applies, and the explicit toggle keeps its own request/state semantics.
  useEffect(() => {
    if (filters.includeIsolated || !connectedGraphIsEmpty) {
      setIsolatedFallback(null);
      return;
    }
    let cancelled = false;
    void client.workspace
      .graph({
        ...(filters.spaceId ? { spaceId: filters.spaceId } : {}),
        ...(filters.kind ? { kind: filters.kind } : {}),
        ...(filters.tag ? { tag: filters.tag } : {}),
        includeSemantic: filters.includeSemantic,
        includeIsolated: true,
      })
      .then((graph) => {
        if (cancelled) return;
        const fallbackNodes = resolveIsolatedGraphFallback(
          graphQuery.data?.nodes ?? [],
          graph.nodes,
          graph.edges,
        );
        setIsolatedFallback(
          fallbackNodes ? { key: isolatedFallbackKey, nodes: fallbackNodes } : null,
        );
      })
      .catch(() => {
        if (!cancelled) setIsolatedFallback(null);
      });
    return () => {
      cancelled = true;
    };
  }, [
    client,
    connectedGraphIsEmpty,
    graphQuery.data?.nodes,
    filters.includeSemantic,
    filters.includeIsolated,
    filters.kind,
    filters.spaceId,
    filters.tag,
    isolatedFallbackKey,
  ]);

  const showIsolatedFallback =
    !filters.includeIsolated &&
    connectedGraphIsEmpty &&
    isolatedFallback?.key === isolatedFallbackKey;
  const rawNodes = useMemo(
    () =>
      showIsolatedFallback && isolatedFallback
        ? isolatedFallback.nodes
        : graphQuery.data?.nodes ?? [],
    [graphQuery.data?.nodes, isolatedFallback, showIsolatedFallback],
  );
  const rawEdges = useMemo(
    () => (showIsolatedFallback ? [] : graphQuery.data?.edges ?? []),
    [graphQuery.data?.edges, showIsolatedFallback],
  );
  return { showIsolatedFallback, rawNodes, rawEdges };
}

function resolveGraphNodeCopyLink(
  node: WorkspaceGraphNode,
  isLgUp: boolean,
  navigation: AppNavigationAdapter,
  handleSelectNode: (id: string | null) => void,
  requestOpenSplitDoc: (docId: ReturnType<typeof asDocumentId>) => void,
  t: ReturnType<typeof useInkadeTranslation>["t"],
) {
  return buildGraphNodeContextMenuEntries(
    {
      node,
      onInspectNode: () => handleSelectNode(node.id),
      onOpenPrimary: resolveGraphPrimaryNodeTarget(node)
        ? () => openGraphPrimaryNode(node, navigation)
        : undefined,
      onOpenSplit:
        isLgUp && node.entityType === CORE_ENTITY_TYPES.byKey.Document
          ? () => requestOpenSplitDoc(asDocumentId(node.id))
          : undefined,
      onCopyLink:
        node.entityType === CORE_ENTITY_TYPES.byKey.Document
          ? () => {
              const link = formatInkadeDeepLink({
                kind: "document",
                documentId: asDocumentId(node.id),
              });
              void copyTextToClipboard(link);
              inkadeNotifier.success(t("common.contextCopyLink"), link);
            }
          : undefined,
    },
    t,
  );
}

export function GraphPage({
  focusSpaceId = null,
  urlState,
  onUrlStateChange,
}: GraphPageProps = {}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const navigation = useAppNavigation();
  const isLgUp = useMediaQuery(INKADE_MEDIA_QUERIES.lg);
  const isSmUp = useMediaQuery(INKADE_MEDIA_QUERIES.sm);
  const [viewModeOverride, setViewModeOverride] = useState<"canvas" | "list" | null>(null);
  const hasWebGl = useHasWebGlSupport();
  const isAutoListFallback = viewModeOverride === null && (!isSmUp || !hasWebGl);
  const effectiveViewMode: "canvas" | "list" = viewModeOverride ?? (isAutoListFallback ? "list" : "canvas");
  const requestOpenSplitDoc = useWorkspaceShellStore((s) => s.openSplitDocument);
  const graphProbeRef = useRef<HTMLDivElement | null>(null);
  const canvasStageRef = useRef<HTMLDivElement | null>(null);
  const lastFocusBeforeDrawerRef = useRef<HTMLElement | null>(null);
  const cameraRef = useRef<RouteGraphCameraState | undefined>(undefined);
  const restoreKey = buildCurrentRouteRestoreKey();
  const [initialGraphSnapshot] = useState<RouteGraphSnapshot | null>(() => {
    const saved = peekRouteContextSnapshot(restoreKey);
    return saved?.kind === "graph" ? saved : null;
  });
  const palette = useSyncedGraphPalette(graphProbeRef);

  const [filters, setFilters] = useState<GraphFiltersState>(() =>
    buildInitialGraphFilters(urlState, focusSpaceId),
  );
  const [scopeExpanded, setScopeExpanded] = useState(
    () => initialGraphSnapshot?.scopeExpanded ?? false,
  );
  const [interaction, setInteraction] = useState<{
    readonly selectedNodeId: string | null;
    readonly hoveredNodeId: string | null;
    readonly layoutVersion: number;
    readonly fitSignal: number;
    readonly zoomInSignal: number;
    readonly zoomOutSignal: number;
  }>({
    selectedNodeId: urlState?.selectedNodeId ?? initialGraphSnapshot?.selectedNodeId ?? null,
    hoveredNodeId: null,
    layoutVersion: 0,
    fitSignal: 0,
    zoomInSignal: 0,
    zoomOutSignal: 0,
  });

  const prevUrlStateRef = useRef(urlState);
  useEffect(() => {
    if (!urlState || urlState === prevUrlStateRef.current) return;
    prevUrlStateRef.current = urlState;
    setFilters(buildInitialGraphFilters(urlState, focusSpaceId));
    setInteraction((prev) => ({ ...prev, selectedNodeId: urlState.selectedNodeId ?? null }));
  }, [focusSpaceId, urlState]);

  const spacesQuery = useInkadeSpaces();
  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const spaceNameMap = useMemo(() => new Map(spaces.map((s) => [s.id, s.name])), [spaces]);
  const spaceColorMap = useMemo(() => {
    const series = palette.series.length > 0 ? palette.series : [palette.defaultNode];
    return new Map(spaces.map((s, idx) => [s.id, series[idx % series.length]!]));
  }, [palette, spaces]);

  const graphQuery = useInkadeWorkspaceGraph({
    ...(filters.spaceId ? { spaceId: filters.spaceId } : {}),
    ...(filters.kind ? { kind: filters.kind } : {}),
    ...(filters.tag ? { tag: filters.tag } : {}),
    includeSemantic: filters.includeSemantic,
    includeIsolated: filters.includeIsolated,
  });
  const { showIsolatedFallback, rawNodes, rawEdges } = useGraphIsolatedFallback(
    client,
    filters,
    graphQuery,
  );
  const scope = useMemo(
    () => resolveGraphScope({ nodes: rawNodes, edges: rawEdges, expanded: scopeExpanded }),
    [rawEdges, rawNodes, scopeExpanded],
  );
  const nodes = scope.nodes;
  const edges = scope.edges;
  const currentLayoutVersion = useMemo(
    () => computeGraphLayoutVersion(interaction.layoutVersion, nodes),
    [interaction.layoutVersion, nodes],
  );
  const restoredCamera = useMemo(
    () =>
      !graphQuery.isPending && nodes.length > 0
        ? resolveGraphRestorableCamera(initialGraphSnapshot, currentLayoutVersion)
        : undefined,
    [currentLayoutVersion, graphQuery.isPending, initialGraphSnapshot, nodes.length],
  );
  const consumedGraphSnapshotRef = useRef<string | null>(null);
  useEffect(() => {
    if (!initialGraphSnapshot || graphQuery.isPending || nodes.length === 0 || !restoreKey) return;
    if (consumedGraphSnapshotRef.current === restoreKey) return;
    const frame = window.requestAnimationFrame(() => {
      consumedGraphSnapshotRef.current = restoreKey;
      consumeRouteContextSnapshot(restoreKey);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [graphQuery.isPending, initialGraphSnapshot, nodes.length, restoreKey]);

  useRegisterRouteSnapshotCapturer(restoreKey, () => {
    if (graphQuery.isPending) return null;
    return {
      kind: "graph",
      ...(cameraRef.current ? { camera: cameraRef.current } : {}),
      scopeExpanded,
      layoutVersion: currentLayoutVersion,
      selectedNodeId: interaction.selectedNodeId,
    };
  });
  const availableTags = useMemo(() => computeAvailableTags(nodes), [nodes]);
  const searchMatchedIds = useMemo(
    () => computeSearchMatchedIds(nodes, filters.searchQuery),
    [filters.searchQuery, nodes],
  );

  const nodeById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const selectedNode = interaction.selectedNodeId ? (nodeById.get(interaction.selectedNodeId) ?? null) : null;
  const selectedDocId =
    selectedNode?.entityType === CORE_ENTITY_TYPES.byKey.Document
      ? asDocumentId(selectedNode.id)
      : undefined;
  const selectedDocQuery = useInkadeDocument(selectedDocId);
  const { handleLinkSemantic, linkPending } = useGraphLinkActions(nodeById);

  const { directNeighbors, semanticNeighbors } = useMemo(
    () => computeGraphNeighbors(selectedNode, edges, nodeById),
    [edges, nodeById, selectedNode],
  );
  const handleSelectNode = useCallback(
    (selectedNodeId: string | null) => {
      if (selectedNodeId && interaction.selectedNodeId === null && typeof document !== "undefined") {
        lastFocusBeforeDrawerRef.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
      }
      setInteraction((prev) => ({ ...prev, selectedNodeId }));
      onUrlStateChange?.({ selectedNodeId: selectedNodeId ?? undefined });
    },
    [interaction.selectedNodeId, onUrlStateChange],
  );
  const handleCloseDrawer = useCallback(() => {
    handleSelectNode(null);
    window.requestAnimationFrame(() => {
      const prior = lastFocusBeforeDrawerRef.current;
      if (prior && prior.isConnected) prior.focus({ preventScroll: true });
      else canvasStageRef.current?.focus({ preventScroll: true });
      lastFocusBeforeDrawerRef.current = null;
    });
  }, [handleSelectNode]);
  const handleHoverNode = useCallback((hoveredNodeId: string | null) => setInteraction((prev) => ({ ...prev, hoveredNodeId })), []);
  const updateGraphFilter = useCallback(
    (patch: Partial<GraphFiltersState>, urlPatch: Partial<GraphSearchParams>) => {
      setFilters((prev) => ({ ...prev, ...patch }));
      onUrlStateChange?.(urlPatch);
    },
    [onUrlStateChange],
  );
  const kindLabels = useMemo(() => getDocumentKindLabels(t, "short"), [t]);
  const buildNodeMenuItems = useCallback(
    (node: WorkspaceGraphNode) =>
      resolveGraphNodeCopyLink(node, isLgUp, navigation, handleSelectNode, requestOpenSplitDoc, t),
    [handleSelectNode, isLgUp, navigation, requestOpenSplitDoc, t],
  );
  const isSelectedDoc = selectedNode?.entityType === CORE_ENTITY_TYPES.byKey.Document;
  const hasActiveFilters =
    filters.searchQuery.trim().length > 0 ||
    filters.spaceId !== null ||
    filters.kind !== null ||
    filters.tag !== null;
  const handleClearFilters = useCallback(() => {
    setFilters({ ...DEFAULT_GRAPH_FILTERS });
    onUrlStateChange?.({
      q: undefined,
      spaceId: undefined,
      kind: undefined,
      tag: undefined,
      semantic: undefined,
      isolated: undefined,
    });
  }, [onUrlStateChange]);
  const handleShowIsolated = useCallback(() => {
    updateGraphFilter({ includeIsolated: true }, { isolated: true });
  }, [updateGraphFilter]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background" ref={graphProbeRef}>
      <GraphToolbar
        onToggleScopeExpanded={() => setScopeExpanded((prev) => !prev)}
        scope={scope}
        scopeExpanded={scopeExpanded}
        scopeSpaceName={filters.spaceId ? spaceNameMap.get(filters.spaceId) : undefined}
        availableTags={availableTags} edgeCount={edges.length} includeIsolated={filters.includeIsolated}
        includeSemantic={filters.includeSemantic} kindFilter={filters.kind} nodeCount={nodes.length}
        onIncludeIsolatedChange={(includeIsolated) =>
          updateGraphFilter({ includeIsolated }, { isolated: includeIsolated ? true : undefined })
        }
        onIncludeSemanticChange={(includeSemantic) =>
          updateGraphFilter({ includeSemantic }, { semantic: includeSemantic ? true : undefined })
        }
        onKindFilterChange={(kind) => updateGraphFilter({ kind }, { kind: kind ?? undefined })}
        onResetCamera={() => setInteraction((prev) => ({ ...prev, fitSignal: prev.fitSignal + 1 }))}
        onZoomIn={() => setInteraction((prev) => ({ ...prev, zoomInSignal: prev.zoomInSignal + 1 }))}
        onZoomOut={() => setInteraction((prev) => ({ ...prev, zoomOutSignal: prev.zoomOutSignal + 1 }))}
        onRunLayout={() => setInteraction((prev) => ({ ...prev, layoutVersion: prev.layoutVersion + 1 }))}
        onClearFilters={handleClearFilters}
        onSearchQueryChange={(searchQuery) =>
          updateGraphFilter({ searchQuery }, { q: searchQuery.trim() ? searchQuery : undefined })
        }
        onSpaceFilterChange={(spaceId) =>
          updateGraphFilter({ spaceId }, { spaceId: spaceId ?? undefined })
        }
        onTagFilterChange={(tag) => updateGraphFilter({ tag }, { tag: tag ?? undefined })}
        onViewModeChange={(mode) => setViewModeOverride(mode)}
        searchQuery={filters.searchQuery} spaceFilter={filters.spaceId} spaces={spaces} tagFilter={filters.tag}
        viewMode={effectiveViewMode}
      />
      {showIsolatedFallback ? (
        <p
          className="border-b bg-muted/25 px-3 py-1.5 text-[11px] text-muted-foreground"
          data-testid="graph-isolated-fallback-notice"
          role="status"
        >
          {t("connect.graphIsolatedFallbackNotice")}
        </p>
      ) : null}
      <div
        className="relative flex min-h-0 flex-1 overflow-hidden focus:outline-none"
        ref={canvasStageRef}
        tabIndex={-1}
      >
        {effectiveViewMode === "list" ? (
          <GraphListView
            canSplit={isLgUp}
            edges={edges}
            hasActiveFilters={hasActiveFilters}
            includeIsolated={filters.includeIsolated}
            isError={graphQuery.isError}
            isFallbackNotice={isAutoListFallback}
            isPending={graphQuery.isPending}
            nodes={nodes}
            onClearFilters={handleClearFilters}
            onOpenPrimary={(node) => openGraphPrimaryNode(node, navigation)}
            onOpenSplit={(node) => requestOpenSplitDoc(asDocumentId(node.id))}
            onRetry={() => void graphQuery.refetch()}
            onSelectNode={handleSelectNode}
            onShowIsolated={handleShowIsolated}
            selectedNodeId={interaction.selectedNodeId}
            spaceNameMap={spaceNameMap}
          />
        ) : (
          <GraphCanvas
            buildNodeMenuItems={buildNodeMenuItems}
            edges={edges} fitSignal={interaction.fitSignal} focusedNodeId={interaction.selectedNodeId}
            hasActiveFilters={hasActiveFilters}
            hasSelectedNode={Boolean(selectedNode)} hoveredNodeId={interaction.hoveredNodeId}
            includeIsolated={filters.includeIsolated}
            initialCamera={restoredCamera}
            isError={graphQuery.isError} isPending={graphQuery.isPending} layoutVersion={interaction.layoutVersion}
            nodes={nodes}
            onCameraChange={(cam) => {
              cameraRef.current = cam;
            }}
            onClearFilters={handleClearFilters}
            onHoverNode={handleHoverNode} onRetry={() => void graphQuery.refetch()} onSelectNode={handleSelectNode}
            onShowIsolated={handleShowIsolated}
            palette={palette} searchMatchedIds={searchMatchedIds} spaceColorMap={spaceColorMap}
            zoomInSignal={interaction.zoomInSignal}
            zoomOutSignal={interaction.zoomOutSignal}
          />
        )}
        {selectedNode ? (
          <GraphNodeDrawer
            buildNodeMenuItems={buildNodeMenuItems}
            directNeighbors={directNeighbors}
            excerpt={isSelectedDoc ? selectedDocQuery.data?.excerpt : null}
            excerptPending={isSelectedDoc ? selectedDocQuery.isPending : false}
            kindLabels={kindLabels}
            linkPending={linkPending}
            onClose={handleCloseDrawer}
            onLinkSemantic={(targetNode) => handleLinkSemantic(selectedNode, targetNode)}
            onOpenPrimary={() => openGraphPrimaryNode(selectedNode, navigation)}
            onOpenSplit={(docId) => requestOpenSplitDoc(asDocumentId(docId))}
            onSelectNode={handleSelectNode}
            selectedNode={selectedNode}
            semanticNeighbors={semanticNeighbors}
            spaceNameMap={spaceNameMap}
          />
        ) : null}
      </div>
    </div>
  );
}
