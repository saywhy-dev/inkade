import { THEME_PREFERENCES, type EffectiveTheme } from "@inkade/core";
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
  dimEdge: "--border",
  dimNode: "--input",
  highlightNode: "--primary",
  defaultNode: "--secondary-foreground",
} as const;

const NODE_SERIES_TOKENS = [
  "--info",
  "--success",
  "--warning",
  "--destructive",
  "--brand-subtle-foreground",
  "--ring",
  "--muted-foreground",
  "--secondary-foreground",
] as const;

/**
 * Non-DOM fallback only (SSR / jsdom); browsers resolve semantic token values at runtime. The
 * light/dark pairs keep the canvas readable in either scheme, separate dimmed/active roles, and
 * align semantic edges with `--warning` amber.
 */
const GRAPH_FALLBACK_PALETTES: Readonly<Record<EffectiveTheme, GraphThemePalette>> = {
  light: {
    canvasBg: "#ffffff",
    labelColor: "#111111",
    labelBg: "rgba(255, 255, 255, 0.86)",
    backdropBg: "#ffffff",
    backdropShadow: "rgba(0, 0, 0, 0.3)",
    explicitEdge: "#64748b",
    mirrorEdge: "#059669",
    semanticEdge: "#d97706",
    dimEdge: "rgba(100, 116, 139, 0.22)",
    dimNode: "rgba(100, 116, 139, 0.32)",
    highlightNode: "#2563eb",
    defaultNode: "#52525b",
    series: [
      "#0891b2",
      "#059669",
      "#d97706",
      "#dc2626",
      "#7c3aed",
      "#4f46e5",
      "#64748b",
      "#52525b",
    ],
  },
  dark: {
    canvasBg: "#0b0b0c",
    labelColor: "#ededed",
    labelBg: "rgba(11, 11, 12, 0.86)",
    backdropBg: "#17171a",
    backdropShadow: "rgba(0, 0, 0, 0.55)",
    explicitEdge: "#94a3b8",
    mirrorEdge: "#34d399",
    semanticEdge: "#fbbf24",
    dimEdge: "rgba(148, 163, 184, 0.2)",
    dimNode: "rgba(148, 163, 184, 0.3)",
    highlightNode: "#60a5fa",
    defaultNode: "#a1a1aa",
    series: [
      "#38bdf8",
      "#34d399",
      "#fbbf24",
      "#f87171",
      "#c084fc",
      "#818cf8",
      "#94a3b8",
      "#a1a1aa",
    ],
  },
};

let cachedColorProbeCtx: CanvasRenderingContext2D | null | undefined;

function getColorProbeContext(): CanvasRenderingContext2D | null {
  if (typeof document === "undefined") return null;
  if (cachedColorProbeCtx !== undefined) return cachedColorProbeCtx;
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx || typeof ctx.getImageData !== "function") {
    return null;
  }
  cachedColorProbeCtx = ctx;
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
  if (!context) {
    if (
      /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(trimmed) ||
      /^rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+(?:\s*,\s*[\d.]+)?\s*\)$/i.test(trimmed)
    ) {
      return trimmed;
    }
    return null;
  }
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

function extractColorAlpha(color: string): number {
  const rgbaMatch = /^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([\d.]+)\s*\)$/i.exec(color.trim());
  if (rgbaMatch?.[1]) {
    const parsed = Number.parseFloat(rgbaMatch[1]);
    return Number.isFinite(parsed) ? parsed : 1;
  }
  return 1;
}

function resolveDimRoleColor(
  tokenColor: string | null,
  explicitEdge: string,
  minAlpha: number,
  targetAlpha: number,
  fallbackColor: string,
): string {
  if (!tokenColor) return fallbackColor;
  if (tokenColor.toLowerCase() === explicitEdge.toLowerCase()) {
    return withAlphaColor(explicitEdge, targetAlpha);
  }
  if (extractColorAlpha(tokenColor) < minAlpha) {
    return withAlphaColor(explicitEdge, targetAlpha);
  }
  return tokenColor;
}

export function resolveGraphThemePalette(
  surfaceTheme: string,
  paperMode: string,
  effectiveTheme: EffectiveTheme,
  probe: HTMLElement | null = null,
): GraphThemePalette {
  void surfaceTheme;
  void paperMode;
  const fallback = GRAPH_FALLBACK_PALETTES[effectiveTheme];

  const resolved = Object.fromEntries(
    Object.entries(GRAPH_PALETTE_TOKENS).map(([key, token]) => [
      key,
      readThemeTokenColor(probe, token),
    ]),
  ) as Record<keyof typeof GRAPH_PALETTE_TOKENS, string | null>;

  const canvasBg = resolved.canvasBg ?? fallback.canvasBg;
  const explicitEdge = resolved.explicitEdge ?? fallback.explicitEdge;
  const isDark = effectiveTheme === THEME_PREFERENCES.byKey.Dark;
  const palette: GraphThemePalette = {
    canvasBg,
    labelColor: resolved.labelColor ?? fallback.labelColor,
    labelBg: withAlphaColor(canvasBg, 0.86),
    backdropBg: resolved.backdropBg ?? fallback.backdropBg,
    backdropShadow: fallback.backdropShadow,
    explicitEdge,
    mirrorEdge: resolved.mirrorEdge ?? fallback.mirrorEdge,
    semanticEdge: resolved.semanticEdge ?? fallback.semanticEdge,
    dimEdge: resolveDimRoleColor(
      resolved.dimEdge,
      explicitEdge,
      0.14,
      isDark ? 0.2 : 0.24,
      fallback.dimEdge,
    ),
    dimNode: resolveDimRoleColor(
      resolved.dimNode,
      explicitEdge,
      0.24,
      isDark ? 0.3 : 0.32,
      fallback.dimNode,
    ),
    highlightNode: resolved.highlightNode ?? fallback.highlightNode,
    defaultNode: resolved.defaultNode ?? fallback.defaultNode,
    series: [],
  };

  const series = NODE_SERIES_TOKENS.map((token) => readThemeTokenColor(probe, token)).filter(
    (color): color is string => Boolean(color),
  );
  return {
    ...palette,
    series: series.length > 0 ? series : fallback.series,
  };
}
