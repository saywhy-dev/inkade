import type {
  Space,
  SpaceId,
  WorkspaceGraphEdge,
  WorkspaceGraphNode,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeSpaces } from "@inkade/client-runtime";
import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import {
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  INKADE_MEDIA_QUERIES,
} from "@inkade/ui";
import { QueryClientContext } from "@tanstack/react-query";
import {
  SigmaContainer,
  useCamera,
  useLoadGraph,
  useRegisterEvents,
  useSigma,
} from "@react-sigma/core";
import "@react-sigma/core/lib/style.css";
import { StructureIcon } from "@inkade/ui/icons";
import { MultiUndirectedGraph } from "graphology";
import type React from "react";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useReadOnlyMode } from "../../features/shell/embed-host-bridge.ts";
import type { EntityActionSpec } from "../../features/shell/entity-actions.ts";
import { EntityAnchoredMenu } from "../../features/shell/EntityContextMenu.tsx";
import { useAppNavigation } from "../../features/shell/navigation.ts";
import type { RouteGraphCameraState } from "../../features/shell/useWorkspaceListReturnRestore.ts";
import { GraphCanvasSkeleton } from "../../features/shell/ViewSkeletons.tsx";
import {
  buildGraphologyInstance,
  getGraphToolbarEmptyStateSnapshot,
  isNarrowGraphViewport,
  type GraphEdgeAttr,
  type GraphNodeAttr,
  resolveEdgeColorByKind,
  runGraphForceLayout,
  subscribeGraphCameraZoom,
  subscribeGraphToolbarEmptyState,
} from "./graph-layout.ts";
import { GraphLegend } from "./GraphLegend.tsx";
import {
  buildGraphSigmaOptions,
  buildGraphSigmaSettings,
} from "./graph-sigma.ts";
import type { GraphThemePalette } from "./graph-theme.ts";

function GraphLegendWithQuerySpaces(props: {
  readonly nodes: readonly WorkspaceGraphNode[];
  readonly spaceColorMap: ReadonlyMap<SpaceId, string>;
  readonly palette: GraphThemePalette;
  readonly hasSelectedNode: boolean;
}): React.ReactElement {
  const spacesQuery = useInkadeSpaces();
  return <GraphLegend {...props} spaces={spacesQuery.data ?? []} />;
}

interface GraphCanvasControllerProps {
  readonly nodes: readonly WorkspaceGraphNode[];
  readonly edges: readonly WorkspaceGraphEdge[];
  readonly searchMatchedIds: ReadonlySet<string> | null;
  readonly focusedNodeId: string | null;
  readonly hoveredNodeId: string | null;
  readonly layoutVersion: number;
  readonly fitSignal: number;
  readonly zoomInSignal?: number | undefined;
  readonly zoomOutSignal?: number | undefined;
  readonly isNarrow: boolean;
  readonly initialCamera?: RouteGraphCameraState | undefined;
  readonly palette: GraphThemePalette;
  readonly spaceColorMap: ReadonlyMap<SpaceId, string>;
  readonly onCameraChange?: ((camera: RouteGraphCameraState) => void) | undefined;
  readonly onSelectNode: (nodeId: string | null) => void;
  readonly onHoverNode: (nodeId: string | null) => void;
  readonly onRightClickNode?: ((nodeId: string, anchor: { readonly x: number; readonly y: number }) => void) | undefined;
}

function resolveNodeTint(params: {
  readonly nodeKey: string;
  readonly anchorId: string | null;
  readonly baseColor: string;
  readonly hiddenBySearch: boolean;
  readonly dimmedByFocus: boolean;
  readonly palette: GraphThemePalette;
}): string {
  if (params.nodeKey === params.anchorId) return params.palette.highlightNode;
  if (params.hiddenBySearch || params.dimmedByFocus) return params.palette.dimNode;
  return params.baseColor;
}

function GraphCanvasController({
  nodes,
  edges,
  searchMatchedIds,
  focusedNodeId,
  hoveredNodeId,
  layoutVersion,
  fitSignal,
  zoomInSignal = 0,
  zoomOutSignal = 0,
  isNarrow,
  initialCamera,
  palette,
  spaceColorMap,
  onCameraChange,
  onSelectNode,
  onHoverNode,
  onRightClickNode,
}: GraphCanvasControllerProps): null {
  const sigma = useSigma<GraphNodeAttr, GraphEdgeAttr>();
  const loadGraph = useLoadGraph<GraphNodeAttr, GraphEdgeAttr>();
  const registerEvents = useRegisterEvents();
  const { reset, zoomIn, zoomOut } = useCamera();
  const prevTopologyKeyRef = useRef("");
  const prevIsNarrowRef = useRef(isNarrow);
  const restoredCameraAppliedRef = useRef(false);
  const onCameraChangeRef = useRef(onCameraChange);
  useLayoutEffect(() => {
    onCameraChangeRef.current = onCameraChange;
  }, [onCameraChange]);

  const topologyKey = useMemo(() => {
    const nKey = nodes.map((n) => n.id).join(",");
    const eKey = edges.map((e) => `${e.id}:${e.kind}`).join(",");
    return `${nKey}|${eKey}`;
  }, [edges, nodes]);

  useEffect(() => {
    if (prevTopologyKeyRef.current === topologyKey && sigma.getGraph().order === nodes.length) return;
    prevTopologyKeyRef.current = topologyKey;
    loadGraph(buildGraphologyInstance(nodes, edges, palette, spaceColorMap), true);
  }, [edges, loadGraph, nodes, palette, sigma, spaceColorMap, topologyKey]);

  useEffect(() => {
    if (restoredCameraAppliedRef.current || !initialCamera || nodes.length === 0) return;
    restoredCameraAppliedRef.current = true;
    sigma.getCamera().setState({
      x: initialCamera.x,
      y: initialCamera.y,
      ratio: initialCamera.ratio,
      ...(initialCamera.angle !== undefined ? { angle: initialCamera.angle } : {}),
    });
    sigma.refresh();
  }, [initialCamera, nodes.length, sigma]);

  useEffect(() => {
    const camera = sigma.getCamera();
    const syncCamera = () => {
      const state = camera.getState();
      onCameraChangeRef.current?.({
        x: state.x,
        y: state.y,
        ratio: state.ratio,
        angle: state.angle,
      });
    };
    syncCamera();
    camera.on("updated", syncCamera);
    return () => {
      camera.off("updated", syncCamera);
    };
  }, [sigma]);

  useEffect(() => {
    if (layoutVersion === 0) return;
    const graph = sigma.getGraph();
    if (graph.order < 2) return;
    runGraphForceLayout(graph, isNarrow);
    sigma.refresh();
  }, [isNarrow, layoutVersion, sigma]);

  useEffect(() => {
    if (prevIsNarrowRef.current === isNarrow) return;
    prevIsNarrowRef.current = isNarrow;
    sigma.setSettings(buildGraphSigmaSettings(isNarrow));
    const graph = sigma.getGraph();
    if (graph.order >= 2) {
      runGraphForceLayout(graph, isNarrow);
    }
    sigma.refresh();
  }, [isNarrow, sigma]);

  useEffect(() => {
    if (fitSignal > 0) void reset({ duration: 280 });
  }, [fitSignal, reset]);

  useEffect(() => {
    if (zoomInSignal > 0) void zoomIn({ duration: 180 });
  }, [zoomIn, zoomInSignal]);

  useEffect(() => {
    if (zoomOutSignal > 0) void zoomOut({ duration: 180 });
  }, [zoomOut, zoomOutSignal]);

  useEffect(
    () =>
      subscribeGraphCameraZoom((direction) => {
        if (direction === "zoom-in") void zoomIn({ duration: 180 });
        else void zoomOut({ duration: 180 });
      }),
    [zoomIn, zoomOut],
  );

  useEffect(() => {
    const graph = sigma.getGraph();
    const anchorId = hoveredNodeId ?? focusedNodeId;
    const neighborSet = anchorId && graph.hasNode(anchorId) ? new Set(graph.neighbors(anchorId)) : null;

    graph.forEachNode((nodeKey, attrs) => {
      const series = palette.series.length > 0 ? palette.series : [palette.defaultNode];
      const baseColor = spaceColorMap.get(attrs.spaceId as SpaceId) ?? series[attrs.label.length % series.length] ?? palette.defaultNode;
      const hiddenBySearch = searchMatchedIds !== null && !searchMatchedIds.has(nodeKey);
      const dimmedByFocus = anchorId !== null && nodeKey !== anchorId && !neighborSet?.has(nodeKey);
      let nextZ = 0;
      if (nodeKey === anchorId) nextZ = 2;
      else if (neighborSet?.has(nodeKey)) nextZ = 1;
      graph.mergeNodeAttributes(nodeKey, {
        color: resolveNodeTint({ nodeKey, anchorId, baseColor, hiddenBySearch, dimmedByFocus, palette }),
        baseColor,
        zIndex: nextZ,
      });
    });

    graph.forEachEdge((edgeKey, attrs, source, target) => {
      const activeColor = resolveEdgeColorByKind(attrs.edgeKind, palette);
      const touchesAnchor = anchorId === null || source === anchorId || target === anchorId;
      const matchesSearch = searchMatchedIds === null || searchMatchedIds.has(source) || searchMatchedIds.has(target);
      graph.mergeEdgeAttributes(edgeKey, { baseColor: activeColor, color: touchesAnchor && matchesSearch ? activeColor : palette.dimEdge });
    });

    sigma.refresh();
  }, [focusedNodeId, hoveredNodeId, palette, searchMatchedIds, sigma, spaceColorMap]);

  useEffect(() => {
    registerEvents({
      clickNode: (event) => onSelectNode(event.node),
      clickStage: () => onSelectNode(null),
      rightClickNode: (payload) => {
        if (!onRightClickNode) return;
        payload.preventSigmaDefault();
        payload.event.preventSigmaDefault();
        const orig = payload.event.original;
        if (orig instanceof MouseEvent) orig.preventDefault();
        const x = orig instanceof MouseEvent ? orig.clientX : payload.event.x;
        const y = orig instanceof MouseEvent ? orig.clientY : payload.event.y;
        onRightClickNode(payload.node, { x, y });
      },
      enterNode: (event) => onHoverNode(event.node),
      leaveNode: () => onHoverNode(null),
    });
  }, [onHoverNode, onRightClickNode, onSelectNode, registerEvents]);

  return null;
}

export interface GraphCanvasProps extends Omit<GraphCanvasControllerProps, "onRightClickNode" | "isNarrow"> {
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly onRetry?: (() => void) | undefined;
  readonly hasSelectedNode: boolean;
  readonly hasActiveFilters?: boolean | undefined;
  readonly includeIsolated?: boolean | undefined;
  readonly onClearFilters?: (() => void) | undefined;
  readonly onShowIsolated?: (() => void) | undefined;
  readonly onCreateNote?: (() => void) | undefined;
  readonly isReadOnly?: boolean | undefined;
  readonly spaces?: readonly Space[] | undefined;
  readonly buildNodeMenuItems?: ((node: WorkspaceGraphNode) => readonly EntityActionSpec[]) | undefined;
}

function GraphCanvasEmptyState({
  hasActiveFilters,
  includeIsolated,
  onClearFilters,
  onShowIsolated,
  onCreateNote,
  isReadOnly,
}: {
  readonly hasActiveFilters: boolean;
  readonly includeIsolated: boolean;
  readonly onClearFilters: (() => void) | undefined;
  readonly onShowIsolated: (() => void) | undefined;
  readonly onCreateNote: (() => void) | undefined;
  readonly isReadOnly: boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (hasActiveFilters) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <Empty data-testid="graph-empty-state" surface="dashed">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <StructureIcon />
            </EmptyMedia>
            <EmptyTitle>{t("graph.emptyTitle")}</EmptyTitle>
            <EmptyDescription>{t("graph.emptyDesc")}</EmptyDescription>
          </EmptyHeader>
          {onClearFilters ? (
            <EmptyContent>
              <Button data-testid="graph-empty-clear-filters" onClick={onClearFilters} size="sm" type="button" variant="outline">
                {t("inbox.clearFilter")}
              </Button>
            </EmptyContent>
          ) : null}
        </Empty>
      </div>
    );
  }
  if (!includeIsolated) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <Empty data-testid="graph-empty-state" surface="dashed">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <StructureIcon />
            </EmptyMedia>
            <EmptyTitle>{t("graph.emptyTitle")}</EmptyTitle>
            <EmptyDescription>{t("graph.emptyIsolatedDesc")}</EmptyDescription>
          </EmptyHeader>
          {onShowIsolated ? (
            <EmptyContent>
              <Button data-testid="graph-empty-show-isolated" onClick={onShowIsolated} size="sm" type="button" variant="outline">
                {t("graph.showIsolatedAction")}
              </Button>
            </EmptyContent>
          ) : null}
        </Empty>
      </div>
    );
  }
  return (
    <div className="flex h-full items-center justify-center p-6">
      <Empty data-testid="graph-empty-state" surface="dashed">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <StructureIcon />
          </EmptyMedia>
          <EmptyTitle>{t("graph.emptyWorkspaceTitle")}</EmptyTitle>
          <EmptyDescription>{t("graph.emptyWorkspaceDesc")}</EmptyDescription>
        </EmptyHeader>
        {!isReadOnly && onCreateNote ? (
          <EmptyContent>
            <Button data-testid="graph-empty-create-note" onClick={onCreateNote} size="sm" type="button" variant="default">
              {t("graph.createNoteAction")}
            </Button>
          </EmptyContent>
        ) : null}
      </Empty>
    </div>
  );
}

export function GraphCanvas(props: GraphCanvasProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const effectiveReadOnly = useReadOnlyMode(props.isReadOnly);
  const toolbarBridge = useSyncExternalStore(
    subscribeGraphToolbarEmptyState,
    getGraphToolbarEmptyStateSnapshot,
    () => null,
  );
  const { isPending, isError, onRetry, nodes, palette, hasSelectedNode, spaceColorMap, spaces, buildNodeMenuItems } = props;
  const hasQueryClient = Boolean(useContext(QueryClientContext));
  const hasSdkClient = Boolean(useOptionalInkadeSdkContext());
  const paletteRef = useRef(palette);
  const [isNarrow, setIsNarrow] = useState<boolean>(() => isNarrowGraphViewport());
  const [contextMenu, setContextMenu] = useState<{
    readonly node: WorkspaceGraphNode;
    readonly anchor: { readonly x: number; readonly y: number };
  } | null>(null);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const syncNarrow = () => setIsNarrow(isNarrowGraphViewport());
    window.addEventListener("resize", syncNarrow);
    const mq = typeof window.matchMedia === "function" ? window.matchMedia(INKADE_MEDIA_QUERIES.sm) : null;
    mq?.addEventListener?.("change", syncNarrow);
    return () => {
      window.removeEventListener("resize", syncNarrow);
      mq?.removeEventListener?.("change", syncNarrow);
    };
  }, []);
  const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  const handleRightClickNode = useCallback(
    (nodeId: string, anchor: { readonly x: number; readonly y: number }) => {
      const target = nodeById.get(nodeId);
      if (!target || !buildNodeMenuItems) return;
      setContextMenu({ node: target, anchor });
    },
    [buildNodeMenuItems, nodeById],
  );
  useLayoutEffect(() => {
    paletteRef.current = palette;
  });
  const sigmaOptions = useMemo(() => buildGraphSigmaOptions(paletteRef, isNarrow), [isNarrow]);
  const effectiveHasActiveFilters = props.hasActiveFilters ?? toolbarBridge?.hasActiveFilters ?? false;
  const effectiveIncludeIsolated = props.includeIsolated ?? toolbarBridge?.includeIsolated ?? true;
  const effectiveClearFilters = props.onClearFilters ?? toolbarBridge?.onClearFilters;
  const effectiveShowIsolated = props.onShowIsolated ?? toolbarBridge?.onShowIsolated;
  const effectiveCreateNote =
    props.onCreateNote ?? (navigation.openNewDocument ? () => navigation.openNewDocument?.() : undefined);

  const renderStage = (): React.ReactElement => {
    if (isPending) {
      return <GraphCanvasSkeleton label={t("graph.loading")} />;
    }
    if (isError) {
      return (
        <div className="flex h-full items-center justify-center p-6">
          <Empty data-testid="graph-error-state" role="alert">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <StructureIcon />
              </EmptyMedia>
              <EmptyTitle>{t("graph.errorLoad")}</EmptyTitle>
            </EmptyHeader>
            {onRetry ? (
              <EmptyContent>
                <Button onClick={onRetry} size="sm" variant="outline">
                  {t("common.retry")}
                </Button>
              </EmptyContent>
            ) : null}
          </Empty>
        </div>
      );
    }
    if (nodes.length === 0) {
      return (
        <GraphCanvasEmptyState
          hasActiveFilters={effectiveHasActiveFilters}
          includeIsolated={effectiveIncludeIsolated}
          isReadOnly={effectiveReadOnly}
          onClearFilters={effectiveClearFilters}
          onCreateNote={effectiveCreateNote}
          onShowIsolated={effectiveShowIsolated}
        />
      );
    }
    return (
      <div className="h-full w-full" style={{ "--sigma-background-color": palette.canvasBg } as React.CSSProperties}>
        <SigmaContainer className="h-full w-full" graph={MultiUndirectedGraph} options={sigmaOptions} style={{ height: "100%", width: "100%", background: palette.canvasBg }}>
          <GraphCanvasController {...props} isNarrow={isNarrow} onRightClickNode={buildNodeMenuItems ? handleRightClickNode : undefined} />
        </SigmaContainer>
      </div>
    );
  };

  return (
    <div className="relative min-h-0 flex-1 overflow-hidden">
      {renderStage()}
      {nodes.length > 0 ? (
        spaces !== undefined ? (
          <GraphLegend
            hasSelectedNode={hasSelectedNode}
            nodes={nodes}
            palette={palette}
            spaceColorMap={spaceColorMap}
            spaces={spaces}
          />
        ) : hasQueryClient && hasSdkClient ? (
          <GraphLegendWithQuerySpaces
            hasSelectedNode={hasSelectedNode}
            nodes={nodes}
            palette={palette}
            spaceColorMap={spaceColorMap}
          />
        ) : (
          <GraphLegend
            hasSelectedNode={hasSelectedNode}
            nodes={nodes}
            palette={palette}
            spaceColorMap={spaceColorMap}
            spaces={[]}
          />
        )
      ) : null}
      <EntityAnchoredMenu
        anchor={contextMenu?.anchor ?? null}
        items={contextMenu && buildNodeMenuItems ? buildNodeMenuItems(contextMenu.node) : []}
        onClose={() => setContextMenu(null)}
        testId="graph-node-context-menu"
      />
    </div>
  );
}
