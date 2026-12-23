import {
  CORE_ENTITY_TYPES,
  WORKSPACE_GRAPH_EDGE_KINDS,
  type SpaceId,
  type WorkspaceGraphEdge,
  type WorkspaceGraphNode,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, Empty, EmptyHeader, EmptyMedia, EmptyTitle, InlineCallout, ScrollArea } from "@inkade/ui";
import { Columns2Icon, ExternalLinkIcon, StructureIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";
import { resolveGraphPrimaryNodeTarget } from "./graph-navigation.ts";

export interface GraphListViewProps {
  readonly nodes: readonly WorkspaceGraphNode[];
  readonly edges: readonly WorkspaceGraphEdge[];
  readonly spaceNameMap: ReadonlyMap<SpaceId, string>;
  readonly selectedNodeId: string | null;
  readonly isFallbackNotice?: boolean | undefined;
  readonly canSplit?: boolean | undefined;
  readonly onSelectNode: (nodeId: string) => void;
  readonly onOpenPrimary: (node: WorkspaceGraphNode) => void;
  readonly onOpenSplit?: ((node: WorkspaceGraphNode) => void) | undefined;
}

interface NodeEdgeSummary {
  readonly explicitCount: number;
  readonly semanticCount: number;
}

function summarizeNodeEdges(edges: readonly WorkspaceGraphEdge[]): ReadonlyMap<string, NodeEdgeSummary> {
  const counts = new Map<string, { explicitCount: number; semanticCount: number }>();
  const ensure = (id: string) => {
    let entry = counts.get(id);
    if (!entry) {
      entry = { explicitCount: 0, semanticCount: 0 };
      counts.set(id, entry);
    }
    return entry;
  };
  for (const edge of edges) {
    const isSemantic = edge.kind === WORKSPACE_GRAPH_EDGE_KINDS.byKey.Semantic;
    const src = ensure(edge.source);
    const dst = ensure(edge.target);
    if (isSemantic) {
      src.semanticCount += 1;
      dst.semanticCount += 1;
    } else {
      src.explicitCount += 1;
      dst.explicitCount += 1;
    }
  }
  return counts;
}

/** Accessible list fallback for narrow screens or environments where WebGL canvas is unavailable. */
export function GraphListView({
  nodes,
  edges,
  spaceNameMap,
  selectedNodeId,
  isFallbackNotice = false,
  canSplit = false,
  onSelectNode,
  onOpenPrimary,
  onOpenSplit,
}: GraphListViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const edgeCounts = useMemo(() => summarizeNodeEdges(edges), [edges]);

  if (nodes.length === 0) {
    return (
      <div className="flex h-full flex-1 items-center justify-center p-6" data-testid="graph-list-view">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <StructureIcon />
            </EmptyMedia>
            <EmptyTitle>{t("graph.listViewEmpty")}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background" data-testid="graph-list-view">
      {isFallbackNotice ? (
        <div className="border-b border-border/50 px-3 py-2 sm:px-4">
          <InlineCallout role="status" testId="graph-list-fallback-notice" tone="neutral">
            <span>{t("graph.listViewFallbackNotice")}</span>
          </InlineCallout>
        </div>
      ) : null}
      <ScrollArea className="min-h-0 flex-1" lockAxis="x" overscrollContain>
        <ul className="mx-auto flex max-w-3xl flex-col gap-2 p-3 sm:p-4">
          {nodes.map((node) => {
            const counts = edgeCounts.get(node.id) ?? { explicitCount: 0, semanticCount: 0 };
            const isSelected = selectedNodeId === node.id;
            const isDoc = node.entityType === CORE_ENTITY_TYPES.byKey.Document;
            const canOpenPrimary = resolveGraphPrimaryNodeTarget(node) !== null;
            return (
              <li
                className={`flex flex-col gap-2 rounded-lg border p-3 transition-colors sm:flex-row sm:items-center sm:justify-between ${
                  isSelected ? "border-primary/60 bg-accent/35" : "border-border/70 bg-card hover:border-foreground/25"
                }`}
                data-testid={`graph-list-item-${node.id}`}
                key={node.id}
              >
                <button
                  className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1.5 text-left focus-visible:outline-none focus-visible:underline"
                  onClick={() => onSelectNode(node.id)}
                  type="button"
                >
                  <span className="truncate text-sm font-medium text-foreground">
                    {node.title.trim() || t("common.untitled")}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge size="sm" variant="outline">
                      {spaceNameMap.get(node.spaceId) ?? t("graph.unknownSpace")}
                    </Badge>
                    <Badge size="sm" variant="secondary">
                      {t("graph.listDirectCount", { count: counts.explicitCount })}
                    </Badge>
                    {counts.semanticCount > 0 ? (
                      <Badge size="sm" variant="warning">
                        {t("graph.listSemanticCount", { count: counts.semanticCount })}
                      </Badge>
                    ) : null}
                  </div>
                </button>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    disabled={!canOpenPrimary}
                    onClick={() => {
                      if (canOpenPrimary) onOpenPrimary(node);
                    }}
                    size="xs"
                    type="button"
                    variant="outline"
                  >
                    <ExternalLinkIcon className="size-3.5" />
                    <span>{t("graph.previewOpenPrimary")}</span>
                  </Button>
                  {canSplit && isDoc && onOpenSplit ? (
                    <Button onClick={() => onOpenSplit(node)} size="xs" type="button" variant="ghost">
                      <Columns2Icon className="size-3.5" />
                      <span>{t("graph.previewOpenSplit")}</span>
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      </ScrollArea>
    </div>
  );
}
