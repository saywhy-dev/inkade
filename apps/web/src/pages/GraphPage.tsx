import type {
  DocumentId,
  DocumentKind,
  SpaceId,
  WorkspaceGraphEdge,
  WorkspaceGraphEdgeKind,
  WorkspaceGraphNode,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeDocument,
  useInkadeSpaces,
  useInkadeWorkspaceGraph,
  useLinkDocumentTargetMutation,
} from "@inkade/sdk/react";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getDocumentKindLabels } from "../components/shell/domain-labels.ts";
import { inkadeNotifier } from "../features/shell/notifier.ts";
import { usePaperMode, useSurfaceTheme, useThemePreference } from "../features/shell/preferences-store.ts";
import { useWorkspaceShellStore } from "../features/shell/workspace-shell-store.ts";
import { GraphCanvas } from "./graph/GraphCanvas.tsx";
import { buildGraphologyInstance } from "./graph/graph-layout.ts";
import { GraphNodeDrawer } from "./graph/GraphNodeDrawer.tsx";
import { GraphToolbar } from "./graph/GraphToolbar.tsx";
import { type GraphThemePalette, resolveGraphThemePalette } from "./graph/graph-theme.ts";

export { buildGraphologyInstance, resolveGraphThemePalette, type GraphThemePalette };

function computeGraphNeighbors(
  selectedNode: WorkspaceGraphNode | null,
  edges: readonly WorkspaceGraphEdge[],
  nodeById: ReadonlyMap<DocumentId, WorkspaceGraphNode>,
) {
  if (!selectedNode) {
    return {
      directNeighbors: [] as Array<{ readonly node: WorkspaceGraphNode; readonly kind: WorkspaceGraphEdgeKind }>,
      semanticNeighbors: [] as Array<{ readonly node: WorkspaceGraphNode; readonly weight: number }>,
    };
  }
  const directMap = new Map<DocumentId, { readonly node: WorkspaceGraphNode; readonly kind: WorkspaceGraphEdgeKind }>();
  const semanticMap = new Map<DocumentId, { readonly node: WorkspaceGraphNode; readonly weight: number }>();
  for (const edge of edges) {
    if (edge.source !== selectedNode.id && edge.target !== selectedNode.id) continue;
    const otherId = edge.source === selectedNode.id ? edge.target : edge.source;
    const other = nodeById.get(otherId);
    if (!other) continue;
    if (edge.kind === "semantic") {
      if (!directMap.has(otherId)) semanticMap.set(otherId, { node: other, weight: edge.weight });
    } else {
      directMap.set(otherId, { node: other, kind: edge.kind });
      semanticMap.delete(otherId);
    }
  }
  return {
    directNeighbors: [...directMap.values()],
    semanticNeighbors: [...semanticMap.values()].sort((a, b) => b.weight - a.weight),
  };
}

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

export function GraphPage(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  const requestOpenSplitDoc = useWorkspaceShellStore((s) => s.openSplitDocument);
  const graphProbeRef = useRef<HTMLDivElement | null>(null);
  const palette = useSyncedGraphPalette(graphProbeRef);

  const [filters, setFilters] = useState<{
    readonly searchQuery: string;
    readonly spaceId: SpaceId | null;
    readonly kind: DocumentKind | null;
    readonly tag: string | null;
    readonly includeSemantic: boolean;
    readonly includeIsolated: boolean;
  }>({ searchQuery: "", spaceId: null, kind: null, tag: null, includeSemantic: true, includeIsolated: true });

  const [interaction, setInteraction] = useState<{
    readonly selectedNodeId: DocumentId | null;
    readonly hoveredNodeId: DocumentId | null;
    readonly layoutVersion: number;
    readonly fitSignal: number;
  }>({ selectedNodeId: null, hoveredNodeId: null, layoutVersion: 0, fitSignal: 0 });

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
  const nodes = useMemo(() => graphQuery.data?.nodes ?? [], [graphQuery.data?.nodes]);
  const edges = useMemo(() => graphQuery.data?.edges ?? [], [graphQuery.data?.edges]);

  const availableTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const node of nodes) {
      for (const tag of node.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 30).map(([tag]) => tag);
  }, [nodes]);

  const searchMatchedIds = useMemo(() => {
    const needle = filters.searchQuery.trim().toLowerCase();
    if (!needle) return null;
    const matched = new Set<DocumentId>();
    for (const node of nodes) {
      if (node.title.toLowerCase().includes(needle) || node.tags.some((tag) => tag.toLowerCase().includes(needle))) matched.add(node.id);
    }
    return matched;
  }, [filters.searchQuery, nodes]);

  const nodeById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const selectedNode = interaction.selectedNodeId ? (nodeById.get(interaction.selectedNodeId) ?? null) : null;
  const selectedDocQuery = useInkadeDocument(selectedNode?.id);

  const linkTargetMutation = useLinkDocumentTargetMutation({
    onSuccess: (res, vars) => {
      const targetTitle = nodeById.get(vars.targetDocumentId)?.title ?? "";
      inkadeNotifier.success(t(res.alreadyLinked ? "graph.alreadyLinkedToast" : "graph.linkedToast", { title: targetTitle }));
    },
    onError: (err) => inkadeNotifier.error(t("graph.linkFailedToast"), err),
  });

  const { directNeighbors, semanticNeighbors } = useMemo(
    () => computeGraphNeighbors(selectedNode, edges, nodeById),
    [edges, nodeById, selectedNode],
  );
  const handleSelectNode = useCallback((selectedNodeId: DocumentId | null) => setInteraction((prev) => ({ ...prev, selectedNodeId })), []);
  const handleHoverNode = useCallback((hoveredNodeId: DocumentId | null) => setInteraction((prev) => ({ ...prev, hoveredNodeId })), []);
  const kindLabels = useMemo(() => getDocumentKindLabels(t, "short"), [t]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background" ref={graphProbeRef}>
      <GraphToolbar
        availableTags={availableTags} edgeCount={edges.length} includeIsolated={filters.includeIsolated}
        includeSemantic={filters.includeSemantic} kindFilter={filters.kind} nodeCount={nodes.length}
        onIncludeIsolatedChange={(includeIsolated) => setFilters((prev) => ({ ...prev, includeIsolated }))}
        onIncludeSemanticChange={(includeSemantic) => setFilters((prev) => ({ ...prev, includeSemantic }))}
        onKindFilterChange={(kind) => setFilters((prev) => ({ ...prev, kind }))}
        onResetCamera={() => setInteraction((prev) => ({ ...prev, fitSignal: prev.fitSignal + 1 }))}
        onRunLayout={() => setInteraction((prev) => ({ ...prev, layoutVersion: prev.layoutVersion + 1 }))}
        onSearchQueryChange={(searchQuery) => setFilters((prev) => ({ ...prev, searchQuery }))}
        onSpaceFilterChange={(spaceId) => setFilters((prev) => ({ ...prev, spaceId }))}
        onTagFilterChange={(tag) => setFilters((prev) => ({ ...prev, tag }))}
        searchQuery={filters.searchQuery} spaceFilter={filters.spaceId} spaces={spaces} tagFilter={filters.tag}
      />
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <GraphCanvas
          edges={edges} fitSignal={interaction.fitSignal} focusedNodeId={interaction.selectedNodeId}
          hasSelectedNode={Boolean(selectedNode)} hoveredNodeId={interaction.hoveredNodeId}
          isError={graphQuery.isError} isPending={graphQuery.isPending} layoutVersion={interaction.layoutVersion}
          nodes={nodes} onHoverNode={handleHoverNode} onRetry={() => void graphQuery.refetch()} onSelectNode={handleSelectNode}
          palette={palette} searchMatchedIds={searchMatchedIds} spaceColorMap={spaceColorMap}
        />
        {selectedNode ? (
          <GraphNodeDrawer
            directNeighbors={directNeighbors} excerpt={selectedDocQuery.data?.excerpt} excerptPending={selectedDocQuery.isPending}
            kindLabels={kindLabels} linkPending={linkTargetMutation.isPending}
            onClose={() => handleSelectNode(null)}
            onLinkSemantic={(targetDocumentId) => linkTargetMutation.mutate({ documentId: selectedNode.id, targetDocumentId })}
            onOpenPrimary={(docId) => void navigate({ to: "/docs/$docId", params: { docId } })}
            onOpenSplit={(docId) => requestOpenSplitDoc(docId)}
            onSelectNode={handleSelectNode} selectedNode={selectedNode} semanticNeighbors={semanticNeighbors} spaceNameMap={spaceNameMap}
          />
        ) : null}
      </div>
    </div>
  );
}
