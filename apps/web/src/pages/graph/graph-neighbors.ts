import type {
  DocumentGraphEdgeDirection,
  WorkspaceGraphEdge,
  WorkspaceGraphEdgeKind,
  WorkspaceGraphNode,
} from "@inkade/core";
import { WORKSPACE_GRAPH_EDGE_KINDS } from "@inkade/core";

export type GraphNeighborDirection = DocumentGraphEdgeDirection | "both";

export interface GraphDirectNeighbor {
  readonly node: WorkspaceGraphNode;
  readonly kind: WorkspaceGraphEdgeKind;
  readonly direction: GraphNeighborDirection;
  readonly quotes: readonly string[];
}

export interface GraphSemanticNeighbor {
  readonly node: WorkspaceGraphNode;
  readonly weight: number;
  readonly direction: DocumentGraphEdgeDirection;
}

export interface GraphNeighborGroups {
  readonly directNeighbors: readonly GraphDirectNeighbor[];
  readonly semanticNeighbors: readonly GraphSemanticNeighbor[];
}

interface DirectNeighborAccumulator {
  readonly node: WorkspaceGraphNode;
  kind: WorkspaceGraphEdgeKind;
  direction: GraphNeighborDirection | null;
  readonly quotes: string[];
}

const KIND_PRIORITY: Readonly<Record<WorkspaceGraphEdgeKind, number>> = {
  explicit: 2,
  mirror: 1,
  semantic: 0,
};

function edgeDirectionForNode(edge: WorkspaceGraphEdge, nodeId: string): "out" | "in" {
  return edge.source === nodeId ? "out" : "in";
}

function mergeDirection(
  previous: GraphNeighborDirection | null,
  next: "out" | "in",
): GraphNeighborDirection {
  if (previous === null) return next;
  if (previous === next) return previous;
  return "both";
}

function readVisibleQuote(edge: WorkspaceGraphEdge): string | null {
  const raw = edge.evidenceQuote ?? edge.anchorText;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function addQuote(quotes: string[], quote: string | null): void {
  if (!quote || quotes.includes(quote)) return;
  quotes.push(quote);
}

export function computeGraphNeighbors(
  selectedNode: WorkspaceGraphNode | null,
  edges: readonly WorkspaceGraphEdge[],
  nodeById: ReadonlyMap<string, WorkspaceGraphNode>,
): GraphNeighborGroups {
  if (!selectedNode) {
    return { directNeighbors: [], semanticNeighbors: [] };
  }
  const directMap = new Map<string, DirectNeighborAccumulator>();
  const semanticMap = new Map<string, GraphSemanticNeighbor>();
  for (const edge of edges) {
    if (edge.source !== selectedNode.id && edge.target !== selectedNode.id) continue;
    const otherId = edge.source === selectedNode.id ? edge.target : edge.source;
    const other = nodeById.get(otherId);
    if (!other) continue;
    const direction = edgeDirectionForNode(edge, selectedNode.id);
    if (edge.kind === WORKSPACE_GRAPH_EDGE_KINDS.byKey.Semantic) {
      if (directMap.has(otherId)) continue;
      const existingSemantic = semanticMap.get(otherId);
      if (!existingSemantic || edge.weight > existingSemantic.weight) {
        semanticMap.set(otherId, { node: other, weight: edge.weight, direction });
      }
      continue;
    }
    semanticMap.delete(otherId);
    const quote = readVisibleQuote(edge);
    const existing = directMap.get(otherId);
    if (existing) {
      if (KIND_PRIORITY[edge.kind] > KIND_PRIORITY[existing.kind]) {
        existing.kind = edge.kind;
      }
      existing.direction = mergeDirection(existing.direction, direction);
      addQuote(existing.quotes, quote);
      continue;
    }
    const quotes: string[] = [];
    addQuote(quotes, quote);
    directMap.set(otherId, {
      node: other,
      kind: edge.kind,
      direction,
      quotes,
    });
  }
  return {
    directNeighbors: [...directMap.values()].map((entry) => ({
      node: entry.node,
      kind: entry.kind,
      direction: entry.direction ?? "out",
      quotes: entry.quotes,
    })),
    semanticNeighbors: [...semanticMap.values()].sort((a, b) => b.weight - a.weight),
  };
}
