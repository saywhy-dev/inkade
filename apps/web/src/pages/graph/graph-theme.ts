export interface GraphThemePalette {
  readonly canvasBg: string;
  readonly labelColor: string;
  readonly labelBg: string;
  readonly backdropBg: string;
  readonly backdropShadow: string;
  readonly explicitEdge: string;
  readonly mirrorEdge: string;
  readonly semanticEdge: string;
  readonly dimEdge: string;
  readonly dimNode: string;
  readonly highlightNode: string;
  readonly defaultNode: string;
  readonly series: readonly string[];
}

const GRAPH_PALETTE_TOKENS = {
  canvasBg: "--background",
  labelColor: "--foreground",
  backdropBg: "--card",
  explicitEdge: "--muted-foreground",
  mirrorEdge: "--success",
  semanticEdge: "--warning",
  dimEdge: "--muted-foreground",
  dimNode: "--muted-foreground",
  highlightNode: "--primary",
  defaultNode: "--primary",
} as const;

const NODE_SERIES_TOKENS = [
  "--primary",
  "--info",
  "--success",
  "--warning",
  "--destructive",
  "--ring",
  "--muted-foreground",
  "--brand-subtle-foreground",
] as const;

/** Non-DOM fallback only (SSR / jsdom); browsers resolve tokens at runtime. */
const GRAPH_FALLBACK_PALETTE: GraphThemePalette = {
  canvasBg: "#ffffff",
  labelColor: "#111111",
  labelBg: "rgba(255, 255, 255, 0.86)",
  backdropBg: "#ffffff",
  backdropShadow: "rgba(0, 0, 0, 0.3)",
  explicitEdge: "#94a3b8",
  mirrorEdge: "#059669",
  semanticEdge: "#7c3aed",
  dimEdge: "#e5e7eb",
  dimNode: "#d4d4d8",
  highlightNode: "#2563eb",
  defaultNode: "#52525b",
  series: [],
};

let cachedColorProbeCtx: CanvasRenderingContext2D | null | undefined;

function getColorProbeContext(): CanvasRenderingContext2D | null {
  if (typeof document === "undefined") return null;
  if (cachedColorProbeCtx !== undefined) return cachedColorProbeCtx;
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  cachedColorProbeCtx = canvas.getContext("2d", { willReadFrequently: true });
  return cachedColorProbeCtx;
}

/**
 * Rasterizes CSS Color 4 expressions through a 1x1 sRGB canvas into #rrggbb / rgba(...)
 * so Sigma.js WebGL floatColor never falls back to black.
 */
function normalizeCssColor(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const context = getColorProbeContext();
  if (!context) return null;
  const sentinel = "#010203";
  context.fillStyle = sentinel;
  context.fillStyle = trimmed;
  if (String(context.fillStyle) === sentinel && trimmed.toLowerCase() !== sentinel) {
    return null;
  }
  context.clearRect(0, 0, 1, 1);
  context.fillRect(0, 0, 1, 1);
  const pixel = context.getImageData(0, 0, 1, 1).data;
  const r = pixel[0] ?? 0;
  const g = pixel[1] ?? 0;
  const b = pixel[2] ?? 0;
  const a = pixel[3] ?? 0;
  if (a === 0 && trimmed !== "transparent") return null;
  if (a === 255) {
    return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
  }
  return `rgba(${r}, ${g}, ${b}, ${Number((a / 255).toFixed(3))})`;
}

function readThemeTokenColor(probe: HTMLElement | null, token: string): string | null {
  if (!probe || typeof window === "undefined") return null;
  const raw = window.getComputedStyle(probe).getPropertyValue(token);
  return normalizeCssColor(raw);
}

function withAlphaColor(color: string, alpha: number): string {
  const safeAlpha = Math.max(0, Math.min(1, Number(alpha.toFixed(2))));
  const hexMatch = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (hexMatch?.[1]) {
    const num = Number.parseInt(hexMatch[1], 16);
    const r = (num >> 16) & 255;
    const g = (num >> 8) & 255;
    const b = num & 255;
    return `rgba(${r}, ${g}, ${b}, ${safeAlpha})`;
  }
  const rgbMatch = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(color.trim());
  if (rgbMatch) {
    return `rgba(${rgbMatch[1]}, ${rgbMatch[2]}, ${rgbMatch[3]}, ${safeAlpha})`;
  }
  return `rgba(255, 255, 255, ${safeAlpha})`;
}

export function resolveGraphThemePalette(
  surfaceTheme: string,
  paperMode: string,
  effectiveTheme: "light" | "dark",
  probe: HTMLElement | null = null,
): GraphThemePalette {
  void surfaceTheme;
  void paperMode;
  void effectiveTheme;

  const resolved = Object.fromEntries(
    Object.entries(GRAPH_PALETTE_TOKENS).map(([key, token]) => [
      key,
      readThemeTokenColor(probe, token),
    ]),
  ) as Record<keyof typeof GRAPH_PALETTE_TOKENS, string | null>;

  const canvasBg = resolved.canvasBg ?? GRAPH_FALLBACK_PALETTE.canvasBg;
  const palette: GraphThemePalette = {
    canvasBg,
    labelColor: resolved.labelColor ?? GRAPH_FALLBACK_PALETTE.labelColor,
    labelBg: withAlphaColor(canvasBg, 0.86),
    backdropBg: resolved.backdropBg ?? GRAPH_FALLBACK_PALETTE.backdropBg,
    backdropShadow: GRAPH_FALLBACK_PALETTE.backdropShadow,
    explicitEdge: resolved.explicitEdge ?? GRAPH_FALLBACK_PALETTE.explicitEdge,
    mirrorEdge: resolved.mirrorEdge ?? GRAPH_FALLBACK_PALETTE.mirrorEdge,
    semanticEdge: resolved.semanticEdge ?? GRAPH_FALLBACK_PALETTE.semanticEdge,
    dimEdge: resolved.dimEdge ?? GRAPH_FALLBACK_PALETTE.dimEdge,
    dimNode: resolved.dimNode ?? GRAPH_FALLBACK_PALETTE.dimNode,
    highlightNode: resolved.highlightNode ?? GRAPH_FALLBACK_PALETTE.highlightNode,
    defaultNode: resolved.defaultNode ?? GRAPH_FALLBACK_PALETTE.defaultNode,
    series: [],
  };

  const series = NODE_SERIES_TOKENS.map((token) => readThemeTokenColor(probe, token)).filter(
    (color): color is string => Boolean(color),
  );
  return {
    ...palette,
    series:
      series.length > 0
        ? series
        : [
            palette.highlightNode,
            palette.mirrorEdge,
            palette.semanticEdge,
            palette.explicitEdge,
            palette.defaultNode,
            palette.labelColor,
            palette.dimNode,
            palette.dimEdge,
          ],
  };
}
