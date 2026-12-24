import { CORE_ENTITY_TYPES, isCustomEntityType, WORKSPACE_GRAPH_EDGE_KINDS } from "@inkade/core";
import type {
  DocumentKind,
  SpaceId,
  WorkspaceGraphNode,
} from "@inkade/core";
import { InkadeInlineMarkdown } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, cn, ScrollArea, Skeleton } from "@inkade/ui";
import {
  CloseIcon,
  Columns2Icon,
  ExternalLinkIcon,
  Link2Icon,
  SparklesIcon,
} from "@inkade/ui/icons";
import { useEffect, useState } from "react";
import type React from "react";
import { hasActiveOverlayInDom, isImeEvent } from "../../lib/shortcuts.ts";
import type { EntityActionSpec } from "../../features/shell/entity-actions.ts";
import { EntityContextMenu } from "../../features/shell/EntityContextMenu.tsx";
import type {
  GraphDirectNeighbor,
  GraphNeighborDirection,
  GraphSemanticNeighbor,
} from "./graph-neighbors.ts";
import { resolveGraphPrimaryNodeTarget } from "./graph-navigation.ts";

export interface GraphNodeDrawerProps {
  readonly selectedNode: WorkspaceGraphNode;
  readonly spaceNameMap: ReadonlyMap<SpaceId, string>;
  readonly kindLabels: Readonly<Record<DocumentKind, string>>;
  readonly excerptPending: boolean;
  readonly excerpt?: string | null | undefined;
  readonly directNeighbors: readonly GraphDirectNeighbor[];
  readonly semanticNeighbors: readonly GraphSemanticNeighbor[];
  readonly linkPending: boolean;
  readonly pendingTargetId?: string | null | undefined;
  readonly onClose: () => void;
  readonly onSelectNode: (nodeId: string) => void;
  readonly onOpenPrimary: (nodeId: string) => void;
  readonly onOpenSplit: (nodeId: string) => void;
  readonly onLinkSemantic: (targetNode: WorkspaceGraphNode) => void;
  readonly buildNodeMenuItems?: ((node: WorkspaceGraphNode) => readonly EntityActionSpec[]) | undefined;
}

interface GraphDrawerNeighborsProps {
  readonly directNeighbors: GraphNodeDrawerProps["directNeighbors"];
  readonly semanticNeighbors: GraphNodeDrawerProps["semanticNeighbors"];
  readonly linkPending: boolean;
  readonly pendingTargetId?: string | null | undefined;
  readonly onSelectNode: (nodeId: string) => void;
  readonly onLinkSemantic: (targetNode: WorkspaceGraphNode) => void;
  readonly buildNodeMenuItems?: ((node: WorkspaceGraphNode) => readonly EntityActionSpec[]) | undefined;
}

function resolveNeighborDirectionLabel(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  direction: GraphNeighborDirection,
): string {
  if (direction === "both") return t("graph.directionBoth");
  if (direction === "out") return t("graph.directionOut");
  return t("graph.directionIn");
}

function GraphDrawerNeighbors({
  directNeighbors,
  semanticNeighbors,
  linkPending,
  pendingTargetId,
  onSelectNode,
  onLinkSemantic,
  buildNodeMenuItems,
}: GraphDrawerNeighborsProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [activeTargetId, setActiveTargetId] = useState<string | null>(null);
  const [prevLinkPending, setPrevLinkPending] = useState(linkPending);
  if (linkPending !== prevLinkPending) {
    setPrevLinkPending(linkPending);
    if (!linkPending) setActiveTargetId(null);
  }
  const effectivePendingTargetId =
    pendingTargetId !== undefined ? pendingTargetId : (linkPending ? activeTargetId : null);
  return (
    <>
      {directNeighbors.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            {t("graph.previewNeighbors")}
          </div>
          <div className="flex flex-col gap-1">
            {directNeighbors.map(({ node, kind, direction, quotes }) => (
              <EntityContextMenu items={buildNodeMenuItems ? buildNodeMenuItems(node) : []} key={`${kind}:${node.id}`}>
                <div className="flex flex-col gap-1.5 rounded-md border border-transparent px-2 py-1.5 transition-colors hover:border-border hover:bg-muted/50">
                  <button
                    className="flex cursor-pointer items-center justify-between gap-2 text-left text-xs"
                    onClick={() => onSelectNode(node.id)}
                    type="button"
                  >
                    <span className="truncate font-medium text-foreground">
                      {node.title.trim() || t("common.untitled")}
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      <Badge data-direction={direction} size="sm" variant="outline">
                        {resolveNeighborDirectionLabel(t, direction)}
                      </Badge>
                      <Badge size="sm" variant={kind === WORKSPACE_GRAPH_EDGE_KINDS.byKey.Mirror ? "default" : "outline"}>
                        {kind === WORKSPACE_GRAPH_EDGE_KINDS.byKey.Mirror ? t("graph.legendMirror") : t("graph.legendExplicit")}
                      </Badge>
                    </span>
                  </button>
                  {quotes.length > 0 ? (
                    <div
                      className="flex flex-col gap-0.5 pl-1"
                      data-testid={`graph-neighbor-quotes-${node.id}`}
                    >
                      <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                        {t("graph.evidenceQuoteLabel")}
                      </span>
                      {quotes.map((quote) => (
                        <span
                          className="border-l-2 border-border pl-2 text-[11px] italic leading-snug text-muted-foreground"
                          key={quote}
                        >
                          {quote}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              </EntityContextMenu>
            ))}
          </div>
        </div>
      ) : null}

      {semanticNeighbors.length > 0 ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            <SparklesIcon className="size-3" />
            <span>{t("graph.previewSuggestions")}</span>
          </div>
          <div className="flex flex-col gap-2">
            {semanticNeighbors.map(({ node, weight, direction }) => (
              <EntityContextMenu items={buildNodeMenuItems ? buildNodeMenuItems(node) : []} key={node.id}>
                <div className="flex flex-col gap-1.5 rounded-lg border bg-muted/25 p-2">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      className={cn("min-w-0 flex-1 cursor-pointer truncate text-left text-xs font-medium text-foreground hover:underline")}
                      onClick={() => onSelectNode(node.id)}
                      type="button"
                    >
                      {node.title.trim() || t("common.untitled")}
                    </button>
                    <span className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
                      <Badge size="sm" variant="outline">
                        {resolveNeighborDirectionLabel(t, direction)}
                      </Badge>
                      <span>{t("graph.similarityScore", { percent: Math.round(weight * 100) })}</span>
                    </span>
                  </div>
                  <Button
                    data-testid={`graph-link-semantic-${node.id}`}
                    disabled={
                      effectivePendingTargetId !== null && effectivePendingTargetId !== node.id
                    }
                    loading={effectivePendingTargetId === node.id}
                    onClick={() => {
                      setActiveTargetId(node.id);
                      onLinkSemantic(node);
                    }}
                    size="xs"
                    variant="secondary"
                  >
                    <Link2Icon />
                    <span>{t("graph.linkAction")}</span>
                  </Button>
                </div>
              </EntityContextMenu>
            ))}
          </div>
        </div>
      ) : null}
    </>
  );
}

export function GraphNodeDrawer(props: GraphNodeDrawerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const {
    selectedNode,
    spaceNameMap,
    kindLabels,
    excerptPending,
    excerpt,
    directNeighbors,
    semanticNeighbors,
    linkPending,
    pendingTargetId,
    onClose,
    onSelectNode,
    onOpenPrimary,
    onOpenSplit,
    onLinkSemantic,
    buildNodeMenuItems,
  } = props;
  const primaryTarget = resolveGraphPrimaryNodeTarget(selectedNode);
  const displayTitle = selectedNode.title.trim() || t("common.untitled");

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.defaultPrevented || isImeEvent(event) || hasActiveOverlayInDom()) {
        return;
      }
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  return (
    <aside
      aria-label={displayTitle}
      className="absolute inset-x-3 bottom-3 top-auto z-[calc(var(--z-graph-legend)+1)] flex max-h-[55%] flex-col overflow-hidden rounded-[var(--radius-panel)] border bg-background/95 shadow-[var(--inkade-shadow-overlay)] backdrop-blur-sm sm:inset-x-auto sm:top-3 sm:right-3 sm:bottom-3 sm:max-h-none sm:w-80"
      data-slot="graph-node-drawer"
    >
      <EntityContextMenu items={buildNodeMenuItems ? buildNodeMenuItems(selectedNode) : []}>
        <div className="flex items-start justify-between gap-2 border-b px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-sm font-semibold text-foreground">
              {displayTitle}
            </h2>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <Badge size="sm" variant="outline">
                {spaceNameMap.get(selectedNode.spaceId) ?? t("graph.unknownSpace")}
              </Badge>
              <Badge size="sm" variant="secondary">
                {selectedNode.kind
                  ? kindLabels[selectedNode.kind]
                  : t(
                      isCustomEntityType(selectedNode.entityType)
                        ? "entities.document"
                        : `entities.${selectedNode.entityType}`,
                    )}
              </Badge>
              <span className="text-[11px] text-muted-foreground">
                {t("graph.previewDegree", { count: selectedNode.degree })}
              </span>
            </div>
          </div>
          <Button
            aria-label={t("graph.previewClose")}
            className="shrink-0 [--inkade-touch-expand-block-pad:8px] [--inkade-touch-expand-inline-pad:4px]"
            data-touch-expand="true"
            onClick={onClose}
            size="icon-sm"
            variant="ghost"
          >
            <CloseIcon />
          </Button>
        </div>
      </EntityContextMenu>

      <div className="flex items-center gap-2 border-b px-4 py-2">
        <Button
          className="flex-1"
          data-testid="graph-drawer-open-primary"
          disabled={!primaryTarget}
          onClick={() => {
            if (primaryTarget) onOpenPrimary(selectedNode.id);
          }}
          size="xs"
          variant="default"
        >
          <ExternalLinkIcon />
          <span>{t("graph.previewOpenPrimary")}</span>
        </Button>
        {selectedNode.entityType === CORE_ENTITY_TYPES.byKey.Document ? (
          <Button className="hidden flex-1 lg:inline-flex" onClick={() => onOpenSplit(selectedNode.id)} size="xs" variant="outline">
            <Columns2Icon />
            <span>{t("graph.previewOpenSplit")}</span>
          </Button>
        ) : null}
      </div>

      <ScrollArea className="min-h-0 flex-1" lockAxis="x" overscrollContain>
        <div className="flex flex-col gap-4 p-4">
          {excerptPending ? <Skeleton className="h-16 w-full" /> : null}
          {!excerptPending && excerpt ? (
            <p className="text-xs leading-relaxed text-muted-foreground">
              <InkadeInlineMarkdown text={excerpt} />
            </p>
          ) : null}

          {selectedNode.tags.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {selectedNode.tags.map((tag) => (
                <Badge key={tag} size="sm" variant="outline">
                  #{tag}
                </Badge>
              ))}
            </div>
          ) : null}

          <GraphDrawerNeighbors
            buildNodeMenuItems={buildNodeMenuItems}
            directNeighbors={directNeighbors}
            linkPending={linkPending}
            onLinkSemantic={onLinkSemantic}
            onSelectNode={onSelectNode}
            pendingTargetId={pendingTargetId}
            semanticNeighbors={semanticNeighbors}
          />
        </div>
      </ScrollArea>
    </aside>
  );
}
