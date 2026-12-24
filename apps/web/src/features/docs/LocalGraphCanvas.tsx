"use client";

import type { DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, SegmentedControl, SegmentedControlItem } from "@inkade/ui";
import { RotateCcwIcon, StructureIcon, ZoomInIcon, ZoomOutIcon } from "@inkade/ui/icons";
import type React from "react";
import { useId } from "react";
import type { GraphSimLink, GraphSimNode } from "./LocalGraphPanel.tsx";
import { DOCUMENT_GRAPH_EDGE_KINDS } from "@inkade/core";

export const LOCAL_GRAPH_SVG_WIDTH = 340;
export const LOCAL_GRAPH_SVG_HEIGHT = 270;

export function LocalGraphHeaderBar({
  nodeCount,
  depth,
  onDepthChange,
  onZoomIn,
  onZoomOut,
  onResetZoom,
}: {
  readonly nodeCount: number;
  readonly depth: 1 | 2;
  readonly onDepthChange?: ((depth: 1 | 2) => void) | undefined;
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
  readonly onResetZoom: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-3 py-2">
      <div className="flex items-center gap-1.5">
        <StructureIcon className="size-3.5 text-primary" />
        <span className="text-xs font-semibold">{t("reader.graphTitle")}</span>
        <Badge size="sm" variant="outline">{nodeCount}</Badge>
      </div>
      <div className="flex items-center gap-1">
        {onDepthChange && (
          <SegmentedControl size="sm">
            <SegmentedControlItem onClick={() => onDepthChange(1)} pressed={depth === 1}>
              {t("reader.graphDepth1")}
            </SegmentedControlItem>
            <SegmentedControlItem onClick={() => onDepthChange(2)} pressed={depth === 2}>
              {t("reader.graphDepth2")}
            </SegmentedControlItem>
          </SegmentedControl>
        )}
        <Button aria-label={t("reader.graphZoomOut")} onClick={onZoomOut} size="icon-xs" variant="ghost">
          <ZoomOutIcon />
        </Button>
        <Button aria-label={t("reader.graphZoomIn")} onClick={onZoomIn} size="icon-xs" variant="ghost">
          <ZoomInIcon />
        </Button>
        <Button aria-label={t("reader.graphReset")} onClick={onResetZoom} size="icon-xs" variant="ghost">
          <RotateCcwIcon />
        </Button>
      </div>
    </div>
  );
}

export function LocalGraphSvgCanvas({
  nodes,
  links,
  zoom,
  hoveredId,
  connectedToHovered,
  svgRef,
  onPointerMove,
  onPointerUp,
  onWheel,
  onHoverNode,
  onStartDragNode,
  onSelectDocument,
  selectedLinkId,
  onSelectLink,
}: {
  readonly nodes: readonly GraphSimNode[];
  readonly links: readonly GraphSimLink[];
  readonly zoom: number;
  readonly hoveredId: string | null;
  readonly connectedToHovered: ReadonlySet<string>;
  readonly svgRef: React.RefObject<SVGSVGElement | null>;
  readonly onPointerMove: (e: React.PointerEvent<SVGSVGElement>) => void;
  readonly onPointerUp: () => void;
  readonly onWheel: (e: React.WheelEvent<SVGSVGElement>) => void;
  readonly onHoverNode: (id: string | null) => void;
  readonly onStartDragNode: (node: GraphSimNode, x: number, y: number) => void;
  readonly onSelectDocument?: ((documentId: DocumentId) => void) | undefined;
  readonly selectedLinkId?: string | null | undefined;
  readonly onSelectLink?: ((linkId: string) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const arrowMarkerId = `inkade-local-graph-arrow-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <div className="overflow-hidden bg-background/50">
      <svg
        className="block h-[270px] w-full select-none touch-none"
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onWheel={onWheel}
        ref={svgRef}
        viewBox={`0 0 ${LOCAL_GRAPH_SVG_WIDTH} ${LOCAL_GRAPH_SVG_HEIGHT}`}
      >
        <defs>
          <marker
            id={arrowMarkerId}
            markerHeight="5"
            markerWidth="5"
            orient="auto-start-reverse"
            refX="9"
            refY="5"
            viewBox="0 0 10 10"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" />
          </marker>
        </defs>
        <g transform={`translate(${LOCAL_GRAPH_SVG_WIDTH / 2}, ${LOCAL_GRAPH_SVG_HEIGHT / 2}) scale(${zoom}) translate(${-LOCAL_GRAPH_SVG_WIDTH / 2}, ${-LOCAL_GRAPH_SVG_HEIGHT / 2})`}>
          {links.map((link) => {
            const s = link.source as GraphSimNode;
            const tgt = link.target as GraphSimNode;
            const isHighlighted = !hoveredId || s.id === hoveredId || tgt.id === hoveredId;
            const isSelected = selectedLinkId === link.id;
            const x1 = s.x ?? LOCAL_GRAPH_SVG_WIDTH / 2;
            const x2 = tgt.x ?? LOCAL_GRAPH_SVG_WIDTH / 2;
            const y1 = s.y ?? LOCAL_GRAPH_SVG_HEIGHT / 2;
            const y2 = tgt.y ?? LOCAL_GRAPH_SVG_HEIGHT / 2;
            return (
              <g key={link.id}>
                <line
                  data-edge-id={link.id}
                  data-edge-kind={link.kind}
                  markerEnd={link.kind === DOCUMENT_GRAPH_EDGE_KINDS.byKey.Link ? `url(#${arrowMarkerId})` : undefined}
                  pointerEvents="none"
                  stroke={isSelected ? "var(--primary)" : "currentColor"}
                  strokeDasharray={link.kind === DOCUMENT_GRAPH_EDGE_KINDS.byKey.Semantic ? "5 4" : undefined}
                  strokeOpacity={isSelected ? 0.95 : isHighlighted ? 0.35 : 0.1}
                  strokeWidth={isSelected ? 2 : isHighlighted ? 1.5 : 1}
                  x1={x1}
                  x2={x2}
                  y1={y1}
                  y2={y2}
                />
                <line
                  aria-label={onSelectLink ? t("reader.graphEdgeAria", { source: s.title, target: tgt.title }) : undefined}
                  className="cursor-pointer outline-none focus-visible:stroke-[var(--border-focus)] focus-visible:stroke-opacity-100"
                  data-edge-hit={link.id}
                  onClick={(event) => {
                    event.stopPropagation();
                    onSelectLink?.(link.id);
                  }}
                  onKeyDown={(event) => {
                    if (onSelectLink && (event.key === "Enter" || event.key === " ")) {
                      event.preventDefault();
                      event.stopPropagation();
                      onSelectLink(link.id);
                    }
                  }}
                  pointerEvents="stroke"
                  role={onSelectLink ? "button" : undefined}
                  stroke="transparent"
                  strokeWidth={12}
                  tabIndex={onSelectLink ? 0 : undefined}
                  x1={x1}
                  x2={x2}
                  y1={y1}
                  y2={y2}
                />
              </g>
            );
          })}
          {nodes.map((node) => {
            const x = node.x ?? LOCAL_GRAPH_SVG_WIDTH / 2;
            const y = node.y ?? LOCAL_GRAPH_SVG_HEIGHT / 2;
            const radius = node.isCenter ? 9 : Math.min(8, 5 + node.degree * 0.6);
            const dimmed = Boolean(hoveredId && !connectedToHovered.has(node.id));
            return (
              <g
                aria-label={node.title}
                className="group/node cursor-pointer outline-none focus-visible:outline-none"
                key={node.id}
                onBlur={() => onHoverNode(null)}
                onClick={() => {
                  if (!node.isCenter) onSelectDocument?.(node.id);
                }}
                onFocus={() => onHoverNode(node.id)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    if (!node.isCenter) onSelectDocument?.(node.id);
                  }
                }}
                onMouseEnter={() => onHoverNode(node.id)}
                onMouseLeave={() => onHoverNode(null)}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onStartDragNode(node, x, y);
                }}
                opacity={dimmed ? 0.3 : 1}
                role="button"
                tabIndex={0}
                transform={`translate(${x}, ${y})`}
              >
                <circle
                  className="pointer-events-none opacity-0 transition-opacity group-focus-visible/node:opacity-100"
                  fill="none"
                  r={radius + 6}
                  stroke="var(--border-focus)"
                  strokeWidth={2}
                />
                {node.isCenter && (
                  <circle fill="none" r={radius + 4} stroke="var(--primary)" strokeOpacity={0.65} strokeWidth={1.75} />
                )}
                <circle fill={node.colorHex} r={radius} stroke="var(--background)" strokeWidth={1.5} />
                <text
                  className="pointer-events-none fill-foreground text-[11px] font-medium"
                  dx={radius + 4}
                  dy={3}
                  paintOrder="stroke"
                  stroke="var(--background)"
                  strokeLinejoin="round"
                  strokeWidth={3.5}
                >
                  {node.title.length > 18 ? `${node.title.slice(0, 17)}…` : node.title}
                </text>
              </g>
            );
          })}
        </g>
      </svg>
    </div>
  );
}
