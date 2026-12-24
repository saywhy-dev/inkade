import {
  truncateText,
  WORKSPACE_GRAPH_EDGE_KINDS,
  type DocumentKind,
  type OpenEntityType,
  type SpaceId,
  type WorkspaceGraphEdge,
  type WorkspaceGraphEdgeKind,
  type WorkspaceGraphNode,
} from "@inkade/core";
import Graph from "graphology";
import forceAtlas2 from "graphology-layout-forceatlas2";
import type { GraphThemePalette } from "./graph-theme.ts";

export interface GraphNodeAttr {
  label: string;
  x: number;
  y: number;
  size: number;
  color: string;
  baseColor: string;
  zIndex: number;
  spaceId: string;
  entityType: OpenEntityType;
  kind: DocumentKind | null;
  degree: number;
}

export interface GraphEdgeAttr {
  size: number;
  color: string;
  baseColor: string;
  edgeKind: WorkspaceGraphEdgeKind;
  weight: number;
  dashSize: number;
  gapSize: number;
}

export function resolveEdgeColorByKind(
  kind: WorkspaceGraphEdgeKind,
  palette: GraphThemePalette,
): string {
  if (kind === WORKSPACE_GRAPH_EDGE_KINDS.byKey.Mirror) return palette.mirrorEdge;
  if (kind === WORKSPACE_GRAPH_EDGE_KINDS.byKey.Semantic) return palette.semanticEdge;
  return palette.explicitEdge;
}

function formatNarrowNodeLabel(title: string): string {
  const isoMatch = title.match(/(?:^|Daily\s*[·•-]\s*)(\d{4})-(\d{2})-(\d{2})\b/i);
  if (isoMatch) return `${isoMatch[2]}-${isoMatch[3]}`;
  const zhMatch = title.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (zhMatch) return `${zhMatch[2]}/${zhMatch[3]}`;
  return truncateText(title, 13);
}

function resolveAxisSign(delta: number, index: number): number {
  if (delta !== 0) return Math.sign(delta);
  return index % 2 === 0 ? -1 : 1;
}

export function isNarrowGraphViewport(): boolean {
  return typeof window !== "undefined" && window.innerWidth < 640;
}

export type GraphCameraZoomDirection = "zoom-in" | "zoom-out";

export interface GraphToolbarEmptyBridgeState {
  readonly hasActiveFilters: boolean;
  readonly includeIsolated: boolean;
  readonly onClearFilters: (() => void) | undefined;
  readonly onShowIsolated: (() => void) | undefined;
}

type GraphZoomListener = (direction: GraphCameraZoomDirection) => void;
type GraphBridgeListener = () => void;

const graphZoomListeners = new Set<GraphZoomListener>();
const graphBridgeListeners = new Set<GraphBridgeListener>();
let currentToolbarEmptyState: GraphToolbarEmptyBridgeState | null = null;

/** Lightweight WebGL-free sibling bridge between GraphToolbar and GraphCanvas/GraphListView inside GraphPage. */
export function dispatchGraphCameraZoom(direction: GraphCameraZoomDirection): void {
  for (const listener of graphZoomListeners) {
    listener(direction);
  }
}

export function subscribeGraphCameraZoom(listener: GraphZoomListener): () => void {
  graphZoomListeners.add(listener);
  return () => {
    graphZoomListeners.delete(listener);
  };
}

export function publishGraphToolbarEmptyState(state: GraphToolbarEmptyBridgeState | null): void {
  currentToolbarEmptyState = state;
  for (const listener of graphBridgeListeners) {
    listener();
  }
}

export function subscribeGraphToolbarEmptyState(listener: GraphBridgeListener): () => void {
  graphBridgeListeners.add(listener);
  return () => {
    graphBridgeListeners.delete(listener);
  };
}

export function getGraphToolbarEmptyStateSnapshot(): GraphToolbarEmptyBridgeState | null {
  return currentToolbarEmptyState;
}

interface LayoutNodeBox {
  key: string;
  x: number;
  y: number;
  hw: number;
  hh: number;
}

const SMALL_GRAPH_MAX_ORDER = 6;

function buildGraphLayoutNodes(
  graph: Graph<GraphNodeAttr, GraphEdgeAttr>,
): LayoutNodeBox[] {
  const nodesData: LayoutNodeBox[] = [];
  graph.forEachNode((key, attrs) => {
    const labelLen = typeof attrs.label === "string" ? Math.min(attrs.label.length, 52) : 12;
    const nodeSize = typeof attrs.size === "number" && Number.isFinite(attrs.size) ? attrs.size : 8;
    nodesData.push({
      key,
      x: typeof attrs.x === "number" && Number.isFinite(attrs.x) ? attrs.x : 0,
      y: typeof attrs.y === "number" && Number.isFinite(attrs.y) ? attrs.y : 0,
      hw: labelLen * 4.1 + 30 + nodeSize * 0.5,
      hh: 46 + nodeSize,
    });
  });
  return nodesData;
}

function separateOverlappingBoxes(nodesData: LayoutNodeBox[], iterations: number): void {
  for (let iter = 0; iter < iterations; iter++) {
    for (let i = 0; i < nodesData.length; i++) {
      const a = nodesData[i];
      if (!a) continue;
      for (let j = i + 1; j < nodesData.length; j++) {
        const b = nodesData[j];
        if (!b) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const ox = a.hw + b.hw - Math.abs(dx);
        const oy = a.hh + b.hh - Math.abs(dy);
        if (ox <= 0 || oy <= 0) continue;

        if (oy * 2.4 <= ox) {
          const push = oy * 0.35 * resolveAxisSign(dy, i);
          a.y -= push;
          b.y += push;
        } else {
          const push = ox * 0.35 * resolveAxisSign(dx, i);
          a.x -= push;
          b.x += push;
        }
      }
    }
  }
}

function commitLayoutBoxes(
  graph: Graph<GraphNodeAttr, GraphEdgeAttr>,
  nodesData: readonly LayoutNodeBox[],
  centerAtOrigin: boolean,
): void {
  let offsetX = 0;
  let offsetY = 0;
  if (centerAtOrigin && nodesData.length > 0) {
    let sumX = 0;
    let sumY = 0;
    for (const n of nodesData) {
      sumX += n.x;
      sumY += n.y;
    }
    offsetX = sumX / nodesData.length;
    offsetY = sumY / nodesData.length;
  }
  for (const n of nodesData) {
    const nextX = n.x - offsetX;
    const nextY = n.y - offsetY;
    graph.setNodeAttribute(n.key, "x", Number.isFinite(nextX) ? nextX : 0);
    graph.setNodeAttribute(n.key, "y", Number.isFinite(nextY) ? nextY : 0);
  }
}

function layoutSmallGraphCentered(
  graph: Graph<GraphNodeAttr, GraphEdgeAttr>,
  isNarrow: boolean,
): void {
  const nodesData = buildGraphLayoutNodes(graph);
  const count = nodesData.length;
  if (count === 0) return;
  if (count === 1) {
    const only = nodesData[0];
    if (only) {
      only.x = 0;
      only.y = 0;
    }
    commitLayoutBoxes(graph, nodesData, false);
    return;
  }

  if (count === 2) {
    const first = nodesData[0];
    const second = nodesData[1];
    if (first && second) {
      if (isNarrow) {
        const halfGapY = (first.hh + second.hh) * 0.5 + 16;
        first.x = 0;
        first.y = -halfGapY;
        second.x = 0;
        second.y = halfGapY;
      } else {
        const halfGapX = (first.hw + second.hw) * 0.5 + 18;
        first.x = -halfGapX;
        first.y = 0;
        second.x = halfGapX;
        second.y = 0;
      }
    }
    commitLayoutBoxes(graph, nodesData, true);
    return;
  }

  let maxHw = 0;
  let maxHh = 0;
  for (const n of nodesData) {
    if (n.hw > maxHw) maxHw = n.hw;
    if (n.hh > maxHh) maxHh = n.hh;
  }
  // Keep 3-6 nodes compactly centered around the origin instead of scattering to a 1020x700 stage.
  const baseRx = isNarrow ? Math.min(180, maxHw * 0.95 + count * 10) : Math.min(280, maxHw * 1.15 + count * 18);
  const baseRy = isNarrow ? Math.min(220, maxHh * 2.2 + count * 12) : Math.min(210, maxHh * 1.85 + count * 16);
  for (let i = 0; i < count; i++) {
    const node = nodesData[i];
    if (!node) continue;
    const angle = -Math.PI / 2 + (i / count) * Math.PI * 2;
    node.x = Math.cos(angle) * baseRx;
    node.y = Math.sin(angle) * baseRy;
  }
  separateOverlappingBoxes(nodesData, 80);
  commitLayoutBoxes(graph, nodesData, true);
}

function relaxGraphNodeLabels(
  graph: Graph<GraphNodeAttr, GraphEdgeAttr>,
  isNarrow: boolean,
): void {
  if (graph.order < 2 || graph.order > 200) return;

  const nodesData = buildGraphLayoutNodes(graph);
  const stageW = isNarrow ? 340 : 1020;
  const stageH = isNarrow ? 440 : 700;

  for (let pass = 0; pass < 6; pass++) {
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const n of nodesData) {
      if (n.x < minX) minX = n.x;
      if (n.x > maxX) maxX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.y > maxY) maxY = n.y;
    }
    const scale = Math.min(
      stageW / Math.max(maxX - minX, 1e-3),
      stageH / Math.max(maxY - minY, 1e-3),
    );
    for (const n of nodesData) {
      n.x = (n.x - minX) * scale;
      n.y = (n.y - minY) * scale;
    }

    separateOverlappingBoxes(nodesData, 50);
  }

  commitLayoutBoxes(graph, nodesData, false);
}

export function runGraphForceLayout(
  graph: Graph<GraphNodeAttr, GraphEdgeAttr>,
  isNarrow: boolean,
): void {
  if (graph.order <= SMALL_GRAPH_MAX_ORDER) {
    layoutSmallGraphCentered(graph, isNarrow);
    return;
  }

  if (graph.size >= 1) {
    const inferred = forceAtlas2.inferSettings(graph);
    forceAtlas2.assign(graph, {
      iterations: 95,
      settings: {
        ...inferred,
        adjustSizes: true,
        gravity: 0.25,
        scalingRatio: Math.max(58, inferred.scalingRatio ?? 58),
        slowDown: 2,
      },
    });
    if (!isNarrow) {
      graph.forEachNode((nodeKey, attrs) => {
        const nextX = attrs.x * 1.65;
        const nextY = attrs.y * 1.15;
        graph.setNodeAttribute(nodeKey, "x", Number.isFinite(nextX) ? nextX : 0);
        graph.setNodeAttribute(nodeKey, "y", Number.isFinite(nextY) ? nextY : 0);
      });
    }
  }

  relaxGraphNodeLabels(graph, isNarrow);
}

export function buildGraphologyInstance(
  nodes: readonly WorkspaceGraphNode[],
  edges: readonly WorkspaceGraphEdge[],
  palette: GraphThemePalette,
  spaceColorMap: ReadonlyMap<SpaceId, string>,
): Graph<GraphNodeAttr, GraphEdgeAttr> {
  const graph = new Graph<GraphNodeAttr, GraphEdgeAttr>({
    type: "undirected",
    multi: true,
    allowSelfLoops: false,
  });

  const series = palette.series.length > 0 ? palette.series : [palette.defaultNode];
  const total = Math.max(1, nodes.length);
  const isNarrow = isNarrowGraphViewport();

  nodes.forEach((node, idx) => {
    const angle = (idx / total) * Math.PI * 2;
    const radius = 12 + (idx % 5) * 6;
    const baseColor =
      spaceColorMap.get(node.spaceId) ?? series[idx % series.length] ?? palette.defaultNode;
    graph.addNode(node.id, {
      label: isNarrow ? formatNarrowNodeLabel(node.title) : node.title,
      x: Math.cos(angle) * radius,
      y: Math.sin(angle) * radius,
      size: 6 + Math.min(13, Math.sqrt(Math.max(1, node.degree)) * 3.2),
      color: baseColor,
      baseColor,
      zIndex: 0,
      spaceId: node.spaceId,
      entityType: node.entityType,
      kind: node.kind ?? null,
      degree: node.degree,
    });
  });

  const EDGE_SIZE_BY_KIND: Readonly<Record<WorkspaceGraphEdgeKind, number>> = {
    explicit: 1.5,
    mirror: 1.9,
    semantic: 1.2,
  };

  for (const edge of edges) {
    if (!graph.hasNode(edge.source) || !graph.hasNode(edge.target)) continue;
    const baseColor = resolveEdgeColorByKind(edge.kind, palette);
    graph.addEdgeWithKey(edge.id, edge.source, edge.target, {
      size: EDGE_SIZE_BY_KIND[edge.kind],
      color: baseColor,
      baseColor,
      edgeKind: edge.kind,
      weight: edge.weight,
      dashSize: edge.kind === WORKSPACE_GRAPH_EDGE_KINDS.byKey.Semantic ? 7 : 10,
      gapSize: edge.kind === WORKSPACE_GRAPH_EDGE_KINDS.byKey.Semantic ? 6 : 0,
    });
  }

  runGraphForceLayout(graph, isNarrow);
  return graph;
}
