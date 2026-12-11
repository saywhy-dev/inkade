import type {
  DocumentId,
  Space,
  SpaceId,
  WorkspaceGraphEdge,
  WorkspaceGraphNode,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeSpaces, useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import {
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Skeleton,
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
import forceAtlas2 from "graphology-layout-forceatlas2";
import type React from "react";
import { useContext, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import {
  buildGraphologyInstance,
  type GraphEdgeAttr,
  type GraphNodeAttr,
  resolveEdgeColorByKind,
} from "./graph-layout.ts";
import { GraphLegend } from "./GraphLegend.tsx";
import { buildGraphSigmaOptions } from "./graph-sigma.ts";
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
  readonly searchMatchedIds: ReadonlySet<DocumentId> | null;
  readonly focusedNodeId: DocumentId | null;
  readonly hoveredNodeId: DocumentId | null;
  readonly layoutVersion: number;
  readonly fitSignal: number;
  readonly palette: GraphThemePalette;
  readonly spaceColorMap: ReadonlyMap<SpaceId, string>;
  readonly onSelectNode: (nodeId: DocumentId | null) => void;
  readonly onHoverNode: (nodeId: DocumentId | null) => void;
}

function resolveNodeTint(params: {
  readonly nodeKey: string;
  readonly anchorId: DocumentId | null;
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
  palette,
  spaceColorMap,
  onSelectNode,
  onHoverNode,
}: GraphCanvasControllerProps): null {
  const sigma = useSigma<GraphNodeAttr, GraphEdgeAttr>();
  const loadGraph = useLoadGraph<GraphNodeAttr, GraphEdgeAttr>();
  const registerEvents = useRegisterEvents();
  const { reset } = useCamera();
  const prevTopologyKeyRef = useRef("");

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
    if (layoutVersion === 0) return;
    const graph = sigma.getGraph();
    if (graph.order < 2) return;
    const inferred = forceAtlas2.inferSettings(graph);
    forceAtlas2.assign(graph, {
      iterations: 110,
      settings: { ...inferred, gravity: 1.4, scalingRatio: Math.max(8, inferred.scalingRatio ?? 8), slowDown: 2 },
    });
    sigma.refresh();
  }, [layoutVersion, sigma]);

  useEffect(() => {
    if (fitSignal > 0) void reset({ duration: 280 });
  }, [fitSignal, reset]);

  useEffect(() => {
    const graph = sigma.getGraph();
    const anchorId = hoveredNodeId ?? focusedNodeId;
    const neighborSet = anchorId && graph.hasNode(anchorId) ? new Set(graph.neighbors(anchorId)) : null;

    graph.forEachNode((nodeKey, attrs) => {
      const series = palette.series.length > 0 ? palette.series : [palette.defaultNode];
      const baseColor = spaceColorMap.get(attrs.spaceId as SpaceId) ?? series[attrs.label.length % series.length] ?? palette.defaultNode;
      const hiddenBySearch = searchMatchedIds !== null && !searchMatchedIds.has(nodeKey as DocumentId);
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
      const matchesSearch = searchMatchedIds === null || searchMatchedIds.has(source as DocumentId) || searchMatchedIds.has(target as DocumentId);
      graph.mergeEdgeAttributes(edgeKey, { baseColor: activeColor, color: touchesAnchor && matchesSearch ? activeColor : palette.dimEdge });
    });

    sigma.refresh();
  }, [focusedNodeId, hoveredNodeId, palette, searchMatchedIds, sigma, spaceColorMap]);

  useEffect(() => {
    registerEvents({
      clickNode: (event) => onSelectNode(event.node as DocumentId),
      clickStage: () => onSelectNode(null),
      enterNode: (event) => onHoverNode(event.node as DocumentId),
      leaveNode: () => onHoverNode(null),
    });
  }, [onHoverNode, onSelectNode, registerEvents]);

  return null;
}

export interface GraphCanvasProps extends GraphCanvasControllerProps {
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly onRetry?: (() => void) | undefined;
  readonly hasSelectedNode: boolean;
  readonly spaces?: readonly Space[] | undefined;
}

export function GraphCanvas(props: GraphCanvasProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { isPending, isError, onRetry, nodes, palette, hasSelectedNode, spaceColorMap, spaces } = props;
  const hasQueryClient = Boolean(useContext(QueryClientContext));
  const hasSdkClient = Boolean(useOptionalInkadeSdkContext());
  const paletteRef = useRef(palette);
  useLayoutEffect(() => {
    paletteRef.current = palette;
  });
  const sigmaOptions = useMemo(() => buildGraphSigmaOptions(paletteRef), []);

  const renderStage = (): React.ReactElement => {
    if (isPending) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-3 p-6">
          <Skeleton className="h-64 w-full max-w-2xl rounded-xl" />
          <p className="text-xs text-muted-foreground">{t("graph.loading")}</p>
        </div>
      );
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
        <div className="flex h-full items-center justify-center p-6">
          <Empty><EmptyHeader><EmptyMedia variant="icon"><StructureIcon /></EmptyMedia><EmptyTitle>{t("graph.emptyTitle")}</EmptyTitle><EmptyDescription>{t("graph.emptyDesc")}</EmptyDescription></EmptyHeader></Empty>
        </div>
      );
    }
    return (
      <div className="h-full w-full" style={{ "--sigma-background-color": palette.canvasBg } as React.CSSProperties}>
        <SigmaContainer className="h-full w-full" graph={MultiUndirectedGraph} options={sigmaOptions} style={{ height: "100%", width: "100%", background: palette.canvasBg }}>
          <GraphCanvasController {...props} />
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
    </div>
  );
}
