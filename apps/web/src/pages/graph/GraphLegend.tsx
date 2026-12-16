import type { Space, SpaceId, WorkspaceGraphNode } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn } from "@inkade/ui";
import { ChevronDownIcon, ChevronUpIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import type { GraphThemePalette } from "./graph-theme.ts";

interface SpaceLegendItem {
  readonly id: SpaceId;
  readonly name: string;
  readonly color: string;
}

function resolveSpaceLegendEntries(
  nodes: readonly WorkspaceGraphNode[],
  spaces: readonly Space[],
  spaceColorMap: ReadonlyMap<SpaceId, string>,
  fallbackColor: string,
): readonly SpaceLegendItem[] {
  const activeIds = new Set(nodes.map((n) => n.spaceId));
  const result: SpaceLegendItem[] = [];
  const seen = new Set<SpaceId>();
  for (const space of spaces) {
    if (!activeIds.has(space.id)) continue;
    seen.add(space.id);
    result.push({
      id: space.id,
      name: space.name,
      color: spaceColorMap.get(space.id) ?? fallbackColor,
    });
  }
  for (const spaceId of activeIds) {
    if (seen.has(spaceId)) continue;
    const matched = spaces.find((s) => s.id === spaceId);
    if (!matched) continue;
    seen.add(spaceId);
    result.push({
      id: spaceId,
      name: matched.name,
      color: spaceColorMap.get(spaceId) ?? fallbackColor,
    });
  }
  return result;
}

export function GraphLegend({
  nodes,
  spaces,
  spaceColorMap,
  palette,
  hasSelectedNode,
}: {
  readonly nodes: readonly WorkspaceGraphNode[];
  readonly spaces: readonly Space[];
  readonly spaceColorMap: ReadonlyMap<SpaceId, string>;
  readonly palette: GraphThemePalette;
  readonly hasSelectedNode: boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [spacesExpanded, setSpacesExpanded] = useState(true);
  const spaceEntries = useMemo(
    () => resolveSpaceLegendEntries(nodes, spaces, spaceColorMap, palette.defaultNode),
    [nodes, palette.defaultNode, spaceColorMap, spaces],
  );
  const previewColors = spaceEntries.slice(0, 4).map((entry) => entry.color);

  return (
    <div
      className={cn(
        "pointer-events-auto absolute bottom-3 left-3 z-[var(--z-graph-legend)] flex max-w-[calc(100%-1.5rem)] flex-col gap-1 rounded-lg border border-border/85 bg-background/95 px-2.5 py-1.5 text-[11px] font-medium text-foreground/85 shadow-sm backdrop-blur-sm",
        hasSelectedNode && "hidden sm:flex",
      )}
      data-slot="graph-legend"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {spaceEntries.length > 0 ? (
          <button
            aria-expanded={spacesExpanded}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 text-foreground transition-colors hover:bg-muted/60"
            data-testid="graph-legend-spaces-toggle"
            onClick={() => setSpacesExpanded((prev) => !prev)}
            title={t("graph.legendNodeSpace")}
            type="button"
          >
            <span aria-hidden="true" className="inline-flex items-center -space-x-1">
              {previewColors.map((color, idx) => (
                <span
                  className="inline-block size-2 rounded-full ring-1 ring-background"
                  key={`${color}-${idx}`}
                  style={{ backgroundColor: color }}
                />
              ))}
            </span>
            <span>{t("graph.legendSpacesTitle")}</span>
            <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
              {spaceEntries.length}
            </span>
            {spacesExpanded ? <ChevronDownIcon className="size-3 text-muted-foreground" /> : <ChevronUpIcon className="size-3 text-muted-foreground" />}
          </button>
        ) : (
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="inline-flex items-center -space-x-1">
              <span className="inline-block size-2 rounded-full bg-primary ring-1 ring-background" />
              <span className="inline-block size-2 rounded-full bg-success ring-1 ring-background" />
            </span>
            <span>{t("graph.legendNodeSpace")}</span>
          </span>
        )}
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-4 rounded-full" style={{ backgroundColor: palette.explicitEdge }} />
          <span>{t("graph.legendExplicit")}</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-4 rounded-full" style={{ backgroundColor: palette.mirrorEdge }} />
          <span>{t("graph.legendMirror")}</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block w-4 border-t-2 border-dashed" style={{ borderColor: palette.semanticEdge }} />
          <span>{t("graph.legendSemantic")}</span>
        </span>
      </div>

      {spaceEntries.length > 0 && spacesExpanded ? (
        <div
          aria-label={t("graph.legendSpacesTitle")}
          className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/60 pt-1.5"
          data-testid="graph-legend-spaces-list"
        >
          {spaceEntries.map((space) => (
            <span className="inline-flex items-center gap-1.5 text-[11px] text-foreground/90" key={space.id}>
              <span
                aria-hidden="true"
                className="inline-block size-2.5 shrink-0 rounded-full ring-1 ring-background"
                style={{ backgroundColor: space.color }}
              />
              <span className="max-w-32 truncate">{space.name}</span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
