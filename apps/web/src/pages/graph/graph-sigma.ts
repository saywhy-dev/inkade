import type React from "react";
import { DEFAULT_DEPTH_LAYERS } from "sigma";
import { layerDashed, layerPlain, pathLine, pathLoop } from "sigma/rendering";
import { DEFAULT_NODE_PRIMITIVES, DEFAULT_STYLES } from "sigma/types";
import { isNarrowGraphViewport } from "./graph-layout.ts";
import type { GraphThemePalette } from "./graph-theme.ts";

export function buildGraphSigmaSettings(isNarrow: boolean) {
  return {
    itemSizesReference: "screen" as const,
    autoRescaleContent: isNarrow ? ("nodes" as const) : ("labels" as const),
    renderLabels: true,
    labelDensity: isNarrow ? 0.6 : 4,
    labelGridCellSize: isNarrow ? 135 : 42,
    labelRenderedSizeThreshold: 0,
    enableEdgeEvents: false,
    stagePadding: isNarrow ? 76 : 112,
  };
}

export function buildGraphSigmaOptions(
  paletteRef: React.RefObject<GraphThemePalette>,
  isNarrow: boolean = isNarrowGraphViewport(),
) {
  return {
    primitives: {
      nodes: DEFAULT_NODE_PRIMITIVES,
      edges: {
        paths: [pathLine(), pathLoop()],
        extremities: [],
        variables: {
          plainColor: { type: "color" as const, default: "rgba(0,0,0,0)" },
          dashSize: { type: "number" as const, default: 7 },
          gapSize: { type: "number" as const, default: 0 },
        },
        layers: [
          layerPlain({ color: { attribute: "plainColor", default: "rgba(0,0,0,0)" } }),
          layerDashed({
            dashSize: { attribute: "dashSize", default: 7, mode: "pixels" },
            gapSize: { attribute: "gapSize", default: 0, mode: "pixels" },
            cap: "round",
          }),
        ],
        defaultHead: "none",
        defaultTail: "none",
        label: {},
      },
      depthLayers: DEFAULT_DEPTH_LAYERS,
    },
    styles: {
      nodes: {
        ...DEFAULT_STYLES.nodes,
        labelPosition: "below" as const,
        labelSize: isNarrow ? 11 : 12,
        labelColor: () => paletteRef.current.labelColor,
        labelBackgroundColor: () => paletteRef.current.labelBg,
        labelBackgroundPadding: isNarrow ? 2 : 3,
        backdropColor: () => paletteRef.current.backdropBg,
        backdropShadowColor: () => paletteRef.current.backdropShadow,
      },
      edges: {
        ...DEFAULT_STYLES.edges,
        plainColor: (attrs: Record<string, unknown>) => {
          if (attrs["edgeKind"] === "semantic") return "rgba(0,0,0,0)";
          return typeof attrs["color"] === "string"
            ? attrs["color"]
            : paletteRef.current.explicitEdge;
        },
        dashSize: (attrs: Record<string, unknown>) =>
          typeof attrs["dashSize"] === "number" ? attrs["dashSize"] : 7,
        gapSize: (attrs: Record<string, unknown>) =>
          typeof attrs["gapSize"] === "number" ? attrs["gapSize"] : 0,
      },
    },
    settings: buildGraphSigmaSettings(isNarrow),
  };
}
