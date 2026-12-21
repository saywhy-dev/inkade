"use client";

import {
  DOCUMENT_GRAPH_EDGE_KINDS,
  DOCUMENT_KINDS,
  type DocumentGraph,
  type DocumentGraphEdgeDirection,
  type DocumentGraphEdgeKind,
  type DocumentGraphNode,
  type DocumentId,
  type Space,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  cn,
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  SegmentedControl,
  SegmentedControlItem,
  SEMANTIC_PALETTE,
  type SpaceColorName,
} from "@inkade/ui";
import { StructureIcon } from "@inkade/ui/icons";
import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { LocalGraphEdgeEvidenceCard } from "./LocalGraphEdgeEvidenceCard.tsx";
import {
  LOCAL_GRAPH_SVG_HEIGHT,
  LOCAL_GRAPH_SVG_WIDTH,
  LocalGraphHeaderBar,
  LocalGraphSvgCanvas,
} from "./LocalGraphCanvas.tsx";

export interface GraphSimNode extends SimulationNodeDatum {
  readonly id: DocumentId;
  readonly title: string;
  readonly kind: DocumentGraphNode["kind"];
  readonly depth: number;
  readonly spaceId: string;
  readonly colorHex: string;
  readonly isCenter: boolean;
  readonly degree: number;
}

export interface GraphSimLink extends SimulationLinkDatum<GraphSimNode> {
  readonly id: string;
  readonly sourceId: DocumentId;
  readonly targetId: DocumentId;
  readonly sourceTitle: string;
  readonly targetTitle: string;
  readonly anchorText: string | null;
  readonly kind: DocumentGraphEdgeKind;
  readonly relationKind: string | null;
  readonly direction: DocumentGraphEdgeDirection;
  readonly evidenceQuote: string | null;
  readonly weight: number | null;
}

/**
 * Projects a `DocumentGraph` and Space metadata into deterministic `d3-force` node & link data.
 */
export function buildLocalGraphSimulationData(
  graph: DocumentGraph,
  spaces: readonly Pick<Space, "id" | "color">[] = [],
  width = 320,
  height = 260,
): {
  readonly nodes: GraphSimNode[];
  readonly links: GraphSimLink[];
} {
  const spaceColorMap = new Map(spaces.map((s) => [s.id, s.color]));
  const degreeMap = new Map<string, number>();

  for (const edge of graph.edges) {
    degreeMap.set(edge.sourceDocumentId, (degreeMap.get(edge.sourceDocumentId) ?? 0) + 1);
    degreeMap.set(edge.targetDocumentId, (degreeMap.get(edge.targetDocumentId) ?? 0) + 1);
  }

  const total = Math.max(1, graph.nodes.length);
  const cx = width / 2;
  const cy = height / 2;

  const nodes: GraphSimNode[] = graph.nodes.map((n, index) => {
    const spaceColor = spaceColorMap.get(n.spaceId) as SpaceColorName | undefined;
    const fallbackColor =
      n.kind === DOCUMENT_KINDS.byKey.Outline
        ? SEMANTIC_PALETTE.indigo.oklchBase
        : n.kind === DOCUMENT_KINDS.byKey.Clip
          ? SEMANTIC_PALETTE.teal.oklchBase
          : SEMANTIC_PALETTE.amber.oklchBase;
    const colorHex = (spaceColor && SEMANTIC_PALETTE[spaceColor]?.oklchBase) ?? fallbackColor;
    const isCenter = n.id === graph.centerDocumentId;
    const angle = (index / total) * Math.PI * 2;
    const radius = isCenter ? 0 : 48 + n.depth * 32;

    return {
      id: n.id,
      title: n.title,
      kind: n.kind,
      depth: n.depth,
      spaceId: n.spaceId,
      colorHex,
      isCenter,
      degree: degreeMap.get(n.id) ?? 0,
      x: cx + Math.cos(angle) * radius,
      y: cy + Math.sin(angle) * radius,
    };
  });

  const nodeIds = new Set(nodes.map((n) => n.id));
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const links: GraphSimLink[] = graph.edges
    .filter((e) => nodeIds.has(e.sourceDocumentId) && nodeIds.has(e.targetDocumentId))
    .map((e) => ({
      id: e.id,
      source: e.sourceDocumentId,
      target: e.targetDocumentId,
      sourceId: e.sourceDocumentId,
      targetId: e.targetDocumentId,
      sourceTitle: nodeById.get(e.sourceDocumentId)?.title ?? "",
      targetTitle: nodeById.get(e.targetDocumentId)?.title ?? "",
      anchorText: e.anchorText,
      kind: e.kind,
      relationKind: e.relationKind,
      direction: e.direction,
      evidenceQuote: e.evidenceQuote,
      weight: e.kind === DOCUMENT_GRAPH_EDGE_KINDS.byKey.Semantic ? e.weight : null,
    }));

  return { nodes, links };
}

export interface LocalGraphPanelProps {
  readonly graph: DocumentGraph;
  readonly spaces?: readonly Pick<Space, "id" | "name" | "color">[] | undefined;
  readonly depth?: 1 | 2 | undefined;
  readonly onDepthChange?: ((depth: 1 | 2) => void) | undefined;
  readonly onSelectDocument?: ((documentId: DocumentId) => void) | undefined;
  readonly className?: string | undefined;
}

function collectConnectedIds(links: readonly GraphSimLink[], hoveredId: string | null): ReadonlySet<string> {
  const connected = new Set<string>();
  if (!hoveredId) return connected;
  connected.add(hoveredId);
  for (const link of links) {
    const s = typeof link.source === "object" ? link.source.id : String(link.source);
    const tgt = typeof link.target === "object" ? link.target.id : String(link.target);
    if (s === hoveredId) connected.add(tgt);
    if (tgt === hoveredId) connected.add(s);
  }
  return connected;
}

function LocalGraphEmptyState({
  depth,
  onDepthChange,
  className,
}: {
  readonly depth: 1 | 2;
  readonly onDepthChange?: ((depth: 1 | 2) => void) | undefined;
  readonly className?: string | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className={cn("rounded-lg border border-border bg-card p-3", className)}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-foreground">{t("reader.graphTitle")}</span>
        {onDepthChange && (
          <SegmentedControl size="sm">
            <SegmentedControlItem onClick={() => onDepthChange(1)} pressed={depth === 1}>{t("reader.graphDepth1")}</SegmentedControlItem>
            <SegmentedControlItem onClick={() => onDepthChange(2)} pressed={depth === 2}>{t("reader.graphDepth2")}</SegmentedControlItem>
          </SegmentedControl>
        )}
      </div>
      <Empty className="py-5" density="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon"><StructureIcon /></EmptyMedia>
          <EmptyTitle>{t("reader.graphEmpty")}</EmptyTitle>
        </EmptyHeader>
      </Empty>
    </div>
  );
}

const EMPTY_LOCAL_GRAPH_SPACES: readonly Pick<Space, "id" | "name" | "color">[] = [];

export function LocalGraphPanel({
  graph,
  spaces = EMPTY_LOCAL_GRAPH_SPACES,
  depth = 1,
  onDepthChange,
  onSelectDocument,
  className,
}: LocalGraphPanelProps): React.ReactElement {
  const [zoom, setZoom] = useState(1);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [selectedLinkId, setSelectedLinkId] = useState<string | null>(null);
  const [tickCount, setTickCount] = useState(0);
  const draggingNodeRef = useRef<GraphSimNode | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  const simData = useMemo(() => {
    const data = buildLocalGraphSimulationData(graph, spaces, LOCAL_GRAPH_SVG_WIDTH, LOCAL_GRAPH_SVG_HEIGHT);
    const sim = forceSimulation<GraphSimNode>(data.nodes)
      .force(
        "link",
        forceLink<GraphSimNode, GraphSimLink>(data.links)
          .id((d) => d.id)
          .distance((d) => ((d.source as GraphSimNode).isCenter ? 68 : 88)),
      )
      .force("charge", forceManyBody().strength(-160))
      .force("center", forceCenter(LOCAL_GRAPH_SVG_WIDTH / 2, LOCAL_GRAPH_SVG_HEIGHT / 2))
      .force("collide", forceCollide<GraphSimNode>(22))
      .stop();
    for (let i = 0; i < 90; i++) sim.tick();
    return { ...data, sim };
  }, [graph, spaces]);

  useEffect(() => {
    setTickCount((c) => c + 1);
    return () => { simData.sim.stop(); };
  }, [simData]);

  useEffect(() => {
    setSelectedLinkId(null);
  }, [graph]);

  const selectedLink = useMemo(
    () =>
      selectedLinkId
        ? (simData.links.find((link) => link.id === selectedLinkId) ?? null)
        : null,
    [selectedLinkId, simData.links],
  );

  const toSvgCoords = (clientX: number, clientY: number): { x: number; y: number } => {
    const svg = svgRef.current;
    if (!svg) return { x: LOCAL_GRAPH_SVG_WIDTH / 2, y: LOCAL_GRAPH_SVG_HEIGHT / 2 };
    const rect = svg.getBoundingClientRect();
    const rawX = (clientX - rect.left) * (LOCAL_GRAPH_SVG_WIDTH / Math.max(1, rect.width));
    const rawY = (clientY - rect.top) * (LOCAL_GRAPH_SVG_HEIGHT / Math.max(1, rect.height));
    return {
      x: LOCAL_GRAPH_SVG_WIDTH / 2 + (rawX - LOCAL_GRAPH_SVG_WIDTH / 2) / zoom,
      y: LOCAL_GRAPH_SVG_HEIGHT / 2 + (rawY - LOCAL_GRAPH_SVG_HEIGHT / 2) / zoom,
    };
  };

  if (graph.nodes.length <= 1 && graph.edges.length === 0) {
    return <LocalGraphEmptyState className={className} depth={depth} onDepthChange={onDepthChange} />;
  }

  return (
    <div className={cn("flex flex-col overflow-hidden rounded-lg border border-border bg-card text-card-foreground", className)} data-tick={tickCount}>
      <LocalGraphHeaderBar
        depth={depth} nodeCount={simData.nodes.length} onDepthChange={onDepthChange}
        onResetZoom={() => setZoom(1)}
        onZoomIn={() => setZoom((z) => Math.min(2.2, Number((z + 0.2).toFixed(2))))}
        onZoomOut={() => setZoom((z) => Math.max(0.6, Number((z - 0.2).toFixed(2))))}
      />
      <LocalGraphSvgCanvas
        connectedToHovered={collectConnectedIds(simData.links, hoveredId)}
        hoveredId={hoveredId} links={simData.links} nodes={simData.nodes} onHoverNode={setHoveredId}
        onSelectLink={setSelectedLinkId} selectedLinkId={selectedLinkId}
        onPointerMove={(e) => {
          const node = draggingNodeRef.current;
          if (!node) return;
          const pt = toSvgCoords(e.clientX, e.clientY);
          node.fx = pt.x; node.fy = pt.y; node.x = pt.x; node.y = pt.y;
          simData.sim.tick();
          setTickCount((c) => c + 1);
        }}
        onPointerUp={() => {
          const node = draggingNodeRef.current;
          if (node) { node.fx = null; node.fy = null; draggingNodeRef.current = null; }
        }}
        onSelectDocument={onSelectDocument}
        onStartDragNode={(node, x, y) => { draggingNodeRef.current = node; node.fx = x; node.fy = y; }}
        onWheel={(e) => {
          e.preventDefault();
          setZoom((z) => Math.min(2.2, Math.max(0.6, Number((z + (e.deltaY < 0 ? 0.1 : -0.1)).toFixed(2)))));
        }}
        svgRef={svgRef} zoom={zoom}
      />
      {selectedLink ? (
        <LocalGraphEdgeEvidenceCard
          centerDocumentId={graph.centerDocumentId}
          link={selectedLink}
          onClose={() => setSelectedLinkId(null)}
          onOpenDocument={onSelectDocument}
        />
      ) : null}
    </div>
  );
}
