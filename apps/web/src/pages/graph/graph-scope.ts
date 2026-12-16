import type { WorkspaceGraphEdge, WorkspaceGraphNode } from "@inkade/core";

/**
 * Default graph scope. A whole-vault graph turns into a hairball the moment a real person has a
 * few hundred notes, so the default surface is deliberately bounded: recent notes only, with a
 * hard node ceiling and an explicit "show everything" escape hatch.
 */
export const GRAPH_DEFAULT_WINDOW_DAYS = 90;
export const GRAPH_DEFAULT_NODE_LIMIT = 200;

export interface GraphScopeInput {
  readonly nodes: readonly WorkspaceGraphNode[];
  readonly edges: readonly WorkspaceGraphEdge[];
  /** Explicit opt-in for the full vault. */
  readonly expanded: boolean;
  readonly now?: Date | undefined;
  readonly windowDays?: number | undefined;
  readonly nodeLimit?: number | undefined;
}

export interface GraphScopeResult {
  readonly nodes: readonly WorkspaceGraphNode[];
  readonly edges: readonly WorkspaceGraphEdge[];
  /** Nodes that exist in the fetched graph, before this client-side window/limit. */
  readonly totalNodeCount: number;
  readonly totalEdgeCount: number;
  readonly windowDays: number;
  readonly nodeLimit: number;
  /** True when notes were dropped purely because they are older than the window. */
  readonly truncatedByWindow: boolean;
  /** True when the visible node ceiling hid younger notes. */
  readonly truncatedByNodeLimit: boolean;
  readonly isScoped: boolean;
}

function resolveCutoffMs(now: Date, windowDays: number): number {
  return now.getTime() - windowDays * 24 * 60 * 60 * 1000;
}

function isWithinWindow(node: WorkspaceGraphNode, cutoffMs: number): boolean {
  const timestamp = Date.parse(node.updatedAt);
  // An unparsable timestamp must never silently hide a note; keep it and let the limit decide.
  if (Number.isNaN(timestamp)) return true;
  return timestamp >= cutoffMs;
}

function rankNodes(a: WorkspaceGraphNode, b: WorkspaceGraphNode): number {
  if (b.degree !== a.degree) return b.degree - a.degree;
  const aTime = Date.parse(a.updatedAt);
  const bTime = Date.parse(b.updatedAt);
  if (Number.isNaN(aTime) || Number.isNaN(bTime)) return a.title.localeCompare(b.title);
  return bTime - aTime;
}

/**
 * The connected-only query can be empty in a brand-new vault even though isolated notes exist.
 * Only fall back when the wider probe contains isolated notes and no links at all, so an explicit
 * filter that simply matched nothing never gets silently replaced with unrelated notes.
 */
export function resolveIsolatedGraphFallback(
  connectedNodes: readonly WorkspaceGraphNode[],
  isolatedNodes: readonly WorkspaceGraphNode[],
  isolatedEdges: readonly WorkspaceGraphEdge[],
): readonly WorkspaceGraphNode[] | null {
  if (connectedNodes.length > 0 || isolatedEdges.length > 0 || isolatedNodes.length === 0) {
    return null;
  }
  return isolatedNodes;
}

/**
 * Applies the default "recent, bounded" view to a fetched graph. Expanding keeps every node, and
 * edge endpoints are always filtered together so the canvas never references a missing node.
 */
export function resolveGraphScope(input: GraphScopeInput): GraphScopeResult {
  const windowDays = input.windowDays ?? GRAPH_DEFAULT_WINDOW_DAYS;
  const nodeLimit = input.nodeLimit ?? GRAPH_DEFAULT_NODE_LIMIT;
  const totalNodeCount = input.nodes.length;
  const totalEdgeCount = input.edges.length;

  const baseResult: GraphScopeResult = {
    nodes: input.nodes,
    edges: input.edges,
    totalNodeCount,
    totalEdgeCount,
    windowDays,
    nodeLimit,
    truncatedByWindow: false,
    truncatedByNodeLimit: false,
    isScoped: false,
  };
  if (input.expanded) return baseResult;

  const cutoffMs = resolveCutoffMs(input.now ?? new Date(), windowDays);
  const recentNodes = input.nodes.filter((node) => isWithinWindow(node, cutoffMs));
  const truncatedByWindow = recentNodes.length < totalNodeCount;

  const limitedNodes = [...recentNodes].sort(rankNodes).slice(0, nodeLimit);
  const truncatedByNodeLimit = limitedNodes.length < recentNodes.length;

  const visibleIds = new Set(limitedNodes.map((node) => node.id));
  const visibleEdges = input.edges.filter(
    (edge) => visibleIds.has(edge.source) && visibleIds.has(edge.target),
  );

  return {
    nodes: limitedNodes,
    edges: visibleEdges,
    totalNodeCount,
    totalEdgeCount,
    windowDays,
    nodeLimit,
    truncatedByWindow,
    truncatedByNodeLimit,
    isScoped: truncatedByWindow || truncatedByNodeLimit,
  };
}
