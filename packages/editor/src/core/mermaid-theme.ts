import { READER_PAPER_MODES, THEME_PREFERENCES, type EffectiveTheme } from "@inkade/core/pure";
import createDOMPurify, { type DOMPurify, type WindowLike } from "dompurify";
import type { MermaidConfig } from "mermaid";
import { BoundedLruCache } from "./editor-formatters.ts";
import { sanitizeMermaidChart } from "./html-sanitize.ts";

let renderChain: Promise<void> = Promise.resolve();
let mermaidPromise: Promise<typeof import("mermaid").default> | null = null;
const svgPurifyByWindow = new WeakMap<object, DOMPurify>();
const MAX_MERMAID_SVG_CACHE = 200;
const MAX_MERMAID_SVG_CACHE_CHARS = 2_000_000;
const mermaidSvgCache = new BoundedLruCache<string, string>(MAX_MERMAID_SVG_CACHE, {
  maxTotalWeight: MAX_MERMAID_SVG_CACHE_CHARS,
  measureWeight: (svg) => svg.length,
});

export interface MermaidSurfaceContext {
  readonly surface: string;
  readonly paper: string;
  readonly skin?: string | undefined;
  readonly accent?: string | undefined;
  readonly primaryToken?: string | undefined;
}

export interface MermaidThemeOptions {
  readonly probe?: HTMLElement | null | undefined;
  readonly surface?: string | undefined;
  readonly paper?: string | undefined;
  readonly skin?: string | undefined;
  readonly accent?: string | undefined;
  readonly primaryToken?: string | undefined;
}

/**
 * Resolves the active DOM element for Mermaid token probing: prefers an explicit host `probe`,
 * then the app's `[data-inkade-skin-boundary="true"]` subtree (where `data-skin` lives), and
 * finally `document.documentElement`.
 */
export function resolveMermaidHostProbe(probe?: HTMLElement | null): HTMLElement | null {
  if (probe) return probe;
  if (typeof document === "undefined") return null;
  const skinBoundary = document.querySelector<HTMLElement>('[data-inkade-skin-boundary="true"]');
  return skinBoundary ?? document.documentElement;
}

interface RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

interface MermaidTokenPalette {
  readonly bg: string;
  readonly card: string;
  readonly muted: string;
  readonly fg: string;
  readonly mutedFg: string;
  readonly border: string;
  readonly primary: string;
}

const MERMAID_FALLBACK_PALETTES = {
  light: {
    bg: "#ffffff",
    card: "#faf9f6",
    muted: "#f4f3ef",
    fg: "#171717",
    mutedFg: "#666a71",
    border: "#e6e6e6",
    primary: "#171717",
  },
  "light-dimmed": {
    bg: "#fbfaf7",
    card: "#f7f5f0",
    muted: "#f0ede6",
    fg: "#1c1b18",
    mutedFg: "#635f56",
    border: "#e3dfd6",
    primary: "#1c1b18",
  },
  "light:sepia": {
    bg: "#fbf8f1",
    card: "#fdfaf3",
    muted: "#efe7d6",
    fg: "#2b251e",
    mutedFg: "#625648",
    border: "#e0d5c3",
    primary: "#2b251e",
  },
  dark: {
    bg: "#141517",
    card: "#18191c",
    muted: "#22242a",
    fg: "#eeeeef",
    mutedFg: "#9297a0",
    border: "#353840",
    primary: "#eeeeef",
  },
  "dark-dimmed": {
    bg: "#191b1f",
    card: "#1f2126",
    muted: "#272a31",
    fg: "#eeeeef",
    mutedFg: "#969ca6",
    border: "#3a3e48",
    primary: "#eeeeef",
  },
  "dark:sepia": {
    bg: "#161411",
    card: "#1e1b16",
    muted: "#28241d",
    fg: "#e6dec8",
    mutedFg: "#a99e86",
    border: "#423a2e",
    primary: "#e6dec8",
  },
} satisfies Record<string, MermaidTokenPalette>;

const MERMAID_FALLBACK_BY_KEY: Readonly<Record<string, MermaidTokenPalette>> =
  MERMAID_FALLBACK_PALETTES;

let cachedColorProbeCtx: CanvasRenderingContext2D | null | undefined;

function getColorProbeContext(): CanvasRenderingContext2D | null {
  if (typeof document === "undefined") return null;
  if (cachedColorProbeCtx !== undefined) return cachedColorProbeCtx;
  const canvas = document.createElement("canvas");
  if (typeof canvas.getContext !== "function") {
    cachedColorProbeCtx = null;
    return null;
  }
  canvas.width = 1;
  canvas.height = 1;
  cachedColorProbeCtx = canvas.getContext("2d", { willReadFrequently: true });
  return cachedColorProbeCtx;
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function formatRgbHex(rgb: RgbColor): string {
  const toHex = (n: number) => clampByte(n).toString(16).padStart(2, "0");
  return `#${toHex(rgb.r)}${toHex(rgb.g)}${toHex(rgb.b)}`;
}

function parseDirectRgb(raw: string): RgbColor | null {
  const value = raw.trim();
  const hex3 = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(value);
  if (hex3?.[1] && hex3[2] && hex3[3]) {
    return {
      r: Number.parseInt(hex3[1] + hex3[1], 16),
      g: Number.parseInt(hex3[2] + hex3[2], 16),
      b: Number.parseInt(hex3[3] + hex3[3], 16),
      a: 1,
    };
  }
  const hex6 = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})?$/i.exec(value);
  if (hex6?.[1] && hex6[2] && hex6[3]) {
    return {
      r: Number.parseInt(hex6[1], 16),
      g: Number.parseInt(hex6[2], 16),
      b: Number.parseInt(hex6[3], 16),
      a: hex6[4] ? Number.parseInt(hex6[4], 16) / 255 : 1,
    };
  }
  const rgbMatch = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/i.exec(value);
  if (rgbMatch?.[1] && rgbMatch[2] && rgbMatch[3]) {
    const alpha = rgbMatch[4] !== undefined ? Number.parseFloat(rgbMatch[4]) : 1;
    if (!Number.isFinite(alpha)) return null;
    return {
      r: clampByte(Number.parseFloat(rgbMatch[1])),
      g: clampByte(Number.parseFloat(rgbMatch[2])),
      b: clampByte(Number.parseFloat(rgbMatch[3])),
      a: Math.max(0, Math.min(1, alpha)),
    };
  }
  return null;
}

function parseCssColorToRgb(raw: string): RgbColor | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "transparent") return null;
  const direct = parseDirectRgb(trimmed);
  if (direct) return direct.a > 0 ? direct : null;
  const ctx = getColorProbeContext();
  if (!ctx) return null;
  const sentinel = "#010203";
  ctx.fillStyle = sentinel;
  ctx.fillStyle = trimmed;
  if (String(ctx.fillStyle) === sentinel && trimmed.toLowerCase() !== sentinel) {
    return null;
  }
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillRect(0, 0, 1, 1);
  const pixel = ctx.getImageData(0, 0, 1, 1).data;
  const a = (pixel[3] ?? 0) / 255;
  if (a <= 0) return null;
  return { r: pixel[0] ?? 0, g: pixel[1] ?? 0, b: pixel[2] ?? 0, a };
}

function compositeOver(fg: RgbColor, bg: RgbColor): RgbColor {
  if (fg.a >= 0.999) return { r: fg.r, g: fg.g, b: fg.b, a: 1 };
  const inv = 1 - fg.a;
  return {
    r: clampByte(fg.r * fg.a + bg.r * inv),
    g: clampByte(fg.g * fg.a + bg.g * inv),
    b: clampByte(fg.b * fg.a + bg.b * inv),
    a: 1,
  };
}

function mixRgb(base: RgbColor, accent: RgbColor, ratio: number): RgbColor {
  const t = Math.max(0, Math.min(1, ratio));
  const inv = 1 - t;
  return {
    r: clampByte(base.r * inv + accent.r * t),
    g: clampByte(base.g * inv + accent.g * t),
    b: clampByte(base.b * inv + accent.b * t),
    a: 1,
  };
}

function resolveFallbackPalette(theme: EffectiveTheme, ctx: MermaidSurfaceContext): MermaidTokenPalette {
  const baseFallback =
    theme === THEME_PREFERENCES.byKey.Dark
      ? MERMAID_FALLBACK_PALETTES.dark
      : MERMAID_FALLBACK_PALETTES.light;
  if (ctx.paper === READER_PAPER_MODES.byKey.Sepia) {
    return MERMAID_FALLBACK_BY_KEY[`${theme}:sepia`] ?? baseFallback;
  }
  return MERMAID_FALLBACK_BY_KEY[ctx.surface] ?? baseFallback;
}

/**
 * Reads the active host `surface`, `paper`, `skin`, `accent`, and computed `--primary` token
 * from explicit options, the closest DOM ancestor of `probe` (or the skin boundary), or `<html>`.
 */
export function resolveMermaidSurfaceContext(
  probe: HTMLElement | null | undefined,
  theme: EffectiveTheme,
  options?: Pick<MermaidThemeOptions, "surface" | "paper" | "skin" | "accent" | "primaryToken">,
): MermaidSurfaceContext {
  const root = typeof document !== "undefined" ? document.documentElement : null;
  const host = resolveMermaidHostProbe(probe);
  const surface =
    options?.surface?.trim() ||
    host?.closest?.("[data-surface]")?.getAttribute("data-surface")?.trim() ||
    root?.dataset?.surface?.trim() ||
    theme;
  const paper =
    options?.paper?.trim() ||
    host?.closest?.("[data-paper]")?.getAttribute("data-paper")?.trim() ||
    (host?.closest?.(".inkade-paper-sepia") ? "sepia" : "") ||
    root?.dataset?.paper?.trim() ||
    "default";
  const skin =
    options?.skin?.trim() ||
    host?.closest?.("[data-skin]")?.getAttribute("data-skin")?.trim() ||
    root?.dataset?.skin?.trim() ||
    "";
  const accent =
    options?.accent?.trim() ||
    host?.closest?.("[data-accent]")?.getAttribute("data-accent")?.trim() ||
    root?.dataset?.accent?.trim() ||
    "";
  const primaryToken =
    options?.primaryToken?.trim() ||
    (host && typeof getComputedStyle === "function"
      ? getComputedStyle(host).getPropertyValue("--primary").trim()
      : "");
  return {
    surface,
    paper,
    ...(skin ? { skin } : {}),
    ...(accent ? { accent } : {}),
    ...(primaryToken ? { primaryToken } : {}),
  };
}

function resolveCssVarRgb(style: CSSStyleDeclaration | null, token: string, fallbackHex: string): RgbColor {
  const raw = style?.getPropertyValue(token) ?? "";
  return parseCssColorToRgb(raw) ?? parseDirectRgb(fallbackHex) ?? { r: 255, g: 255, b: 255, a: 1 };
}

function resolveHostMermaidPalette(
  theme: EffectiveTheme,
  options?: MermaidThemeOptions,
): {
  readonly bg: string;
  readonly card: string;
  readonly muted: string;
  readonly fg: string;
  readonly nodeBorder: string;
  readonly clusterBorder: string;
  readonly lineColor: string;
  readonly noteBkg: string;
  readonly noteBorder: string;
} {
  const ctx = resolveMermaidSurfaceContext(options?.probe, theme, options);
  const fallback = resolveFallbackPalette(theme, ctx);
  const target = resolveMermaidHostProbe(options?.probe);
  const style =
    target && typeof getComputedStyle === "function" ? getComputedStyle(target) : null;

  const bgRgb = resolveCssVarRgb(style, "--background", fallback.bg);
  const cardRgb = compositeOver(resolveCssVarRgb(style, "--card", fallback.card), bgRgb);
  const mutedRgb = compositeOver(resolveCssVarRgb(style, "--muted", fallback.muted), cardRgb);
  const fgRgb = compositeOver(resolveCssVarRgb(style, "--foreground", fallback.fg), bgRgb);
  const mutedFgRgb = compositeOver(
    resolveCssVarRgb(style, "--muted-foreground", fallback.mutedFg),
    cardRgb,
  );
  const borderRgb = compositeOver(resolveCssVarRgb(style, "--border", fallback.border), cardRgb);
  const primaryRgb = compositeOver(resolveCssVarRgb(style, "--primary", fallback.primary), bgRgb);

  const isDark = theme === "dark";
  return {
    bg: formatRgbHex(bgRgb),
    card: formatRgbHex(cardRgb),
    muted: formatRgbHex(mutedRgb),
    fg: formatRgbHex(fgRgb),
    nodeBorder: formatRgbHex(mixRgb(borderRgb, mutedFgRgb, isDark ? 0.55 : 0.48)),
    clusterBorder: formatRgbHex(mixRgb(borderRgb, mutedFgRgb, 0.3)),
    lineColor: formatRgbHex(mixRgb(mutedFgRgb, fgRgb, isDark ? 0.45 : 0.35)),
    noteBkg: formatRgbHex(mixRgb(cardRgb, primaryRgb, isDark ? 0.14 : 0.08)),
    noteBorder: formatRgbHex(mixRgb(borderRgb, primaryRgb, 0.45)),
  };
}

/**
 * Resolves the opaque background color for PNG diagram exports from the rendered canvas/host
 * computed styles instead of hardcoded light/dark literals.
 */
export function resolveMermaidExportBackground(
  theme: EffectiveTheme,
  probe?: HTMLElement | null,
): string {
  const resolvedProbe = resolveMermaidHostProbe(probe);
  if (typeof getComputedStyle === "function") {
    const candidates: Array<Element | null> = [
      resolvedProbe,
      typeof document !== "undefined" ? document.body : null,
      typeof document !== "undefined" ? document.documentElement : null,
    ];
    for (const el of candidates) {
      if (!el) continue;
      const computed = getComputedStyle(el);
      const tokenBg = parseCssColorToRgb(computed.getPropertyValue("--background"));
      if (tokenBg) return formatRgbHex(tokenBg);
      const elBg = parseCssColorToRgb(computed.backgroundColor);
      if (elBg) return formatRgbHex(elBg);
    }
  }
  const ctx = resolveMermaidSurfaceContext(resolvedProbe, theme);
  return resolveFallbackPalette(theme, ctx).bg;
}

export function buildMermaidCacheKey(
  chart: string,
  theme: EffectiveTheme,
  options?: Pick<MermaidThemeOptions, "probe" | "surface" | "paper" | "skin" | "accent" | "primaryToken">,
): string {
  const ctx = resolveMermaidSurfaceContext(options?.probe, theme, options);
  const skinSegment = ctx.skin ? `:${ctx.skin}` : "";
  const accentSegment = ctx.accent ? `@${ctx.accent}` : "";
  const primarySegment = ctx.primaryToken ? `#${ctx.primaryToken}` : "";
  return `v5:${theme}:${ctx.surface}:${ctx.paper}${skinSegment}${accentSegment}${primarySegment}\0${chart.trim()}`;
}

export function getCachedMermaidSvg(key: string): string | undefined {
  return mermaidSvgCache.get(key);
}

export function setCachedMermaidSvg(key: string, svg: string): string {
  if (!svg) return "";
  const sanitized = sanitizeMermaidSvg(svg);
  if (!sanitized) return "";
  mermaidSvgCache.set(key, sanitized);
  return sanitized;
}

const MERMAID_FORBIDDEN_TAGS = [
  "script",
  "iframe",
  "object",
  "embed",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "option",
  "meta",
  "link",
  "base",
  "audio",
  "video",
  "canvas",
];

const MERMAID_FORBIDDEN_ATTRS = ["srcdoc", "formaction"];

/**
 * Sanitizes Mermaid-generated SVG markup with DOMPurify's SVG profile while preserving
 * HTML integration `<foreignObject>` label nodes used by Mermaid diagrams.
 * Fails closed (`""`) when no supported DOM window is available.
 */
export function sanitizeMermaidSvg(rawSvg: string, win?: WindowLike): string {
  if (!rawSvg.trim()) return "";
  const targetWin: WindowLike | undefined = win ?? (typeof window !== "undefined" ? window : undefined);
  if (!targetWin) return "";

  let purify = svgPurifyByWindow.get(targetWin);
  if (!purify) {
    purify = createDOMPurify(targetWin);
    if (!purify.isSupported) return "";
    svgPurifyByWindow.set(targetWin, purify);
  }

  return purify.sanitize(rawSvg, {
    USE_PROFILES: { svg: true, svgFilters: true, html: true },
    ALLOW_UNKNOWN_PROTOCOLS: false,
    ADD_TAGS: ["foreignObject"],
    HTML_INTEGRATION_POINTS: { foreignobject: true },
    FORBID_TAGS: MERMAID_FORBIDDEN_TAGS,
    FORBID_ATTR: MERMAID_FORBIDDEN_ATTRS,
  });
}

/**
 * Loads Mermaid on first diagram render only. Failed chunks clear the cache so the next render
 * retries instead of being stuck with a rejected promise.
 */
function loadMermaid(): Promise<typeof import("mermaid").default> {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid").then(
      (module) => module.default,
      (error: unknown) => {
        mermaidPromise = null;
        throw error;
      },
    );
  }
  return mermaidPromise;
}

export function getMermaidThemeConfig(
  theme: EffectiveTheme,
  options?: MermaidThemeOptions,
): MermaidConfig {
  const p = resolveHostMermaidPalette(theme, options);
  const isDark = theme === "dark";
  return {
    startOnLoad: false,
    securityLevel: "strict",
    htmlLabels: false,
    flowchart: {
      htmlLabels: false,
      useMaxWidth: true,
    },
    theme: "base",
    themeVariables: {
      darkMode: isDark,
      background: "transparent",
      fontFamily: "var(--font-sans, ui-sans-serif, system-ui, sans-serif)",
      primaryColor: p.muted,
      primaryTextColor: p.fg,
      primaryBorderColor: p.nodeBorder,
      secondaryColor: p.card,
      secondaryTextColor: p.fg,
      secondaryBorderColor: p.clusterBorder,
      tertiaryColor: p.bg,
      tertiaryTextColor: p.fg,
      tertiaryBorderColor: p.clusterBorder,
      lineColor: p.lineColor,
      arrowheadColor: p.lineColor,
      textColor: p.fg,
      mainBkg: p.muted,
      nodeBkg: p.muted,
      nodeBorder: p.nodeBorder,
      clusterBkg: p.card,
      clusterBorder: p.clusterBorder,
      edgeLabelBackground: p.bg,
      labelBackground: p.bg,
      titleColor: p.fg,
      nodeTextColor: p.fg,
      actorBkg: p.muted,
      actorBorder: p.nodeBorder,
      actorTextColor: p.fg,
      signalColor: p.lineColor,
      signalTextColor: p.fg,
      labelBoxBkgColor: p.bg,
      labelBoxBorderColor: p.clusterBorder,
      labelTextColor: p.fg,
      noteBkgColor: p.noteBkg,
      noteBorderColor: p.noteBorder,
      noteTextColor: p.fg,
    },
    themeCSS: [
      `.edgeLabel span, .edgeLabel p, .edgeLabel text, .nodeLabel, .label, text.messageText, .actor tspan { color: var(--foreground, ${p.fg}); fill: var(--foreground, ${p.fg}); }`,
      `.edgeLabel rect, .edgeLabel .labelBkg { fill: var(--background, ${p.bg}); background-color: var(--background, ${p.bg}); stroke: var(--border, ${p.clusterBorder}); opacity: 0.96; }`,
      `.arrowheadPath, .flowchart-link, path.path, .edgePath .path, .messageLine0, .messageLine1 { stroke: var(--muted-foreground, ${p.lineColor}); }`,
      `.marker, marker path { fill: var(--muted-foreground, ${p.lineColor}); stroke: var(--muted-foreground, ${p.lineColor}); }`,
    ].join(" "),
  };
}

function parseSvgViewBoxParts(svgEl: Element): number[] {
  return (svgEl.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
}

function readPositiveIntrinsicSize(
  parts: readonly number[],
): { readonly width: number; readonly height: number } | null {
  if (parts.length !== 4) return null;
  const width = parts[2];
  const height = parts[3];
  if (width === undefined || height === undefined) return null;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }
  return { width: Math.ceil(width), height: Math.ceil(height) };
}

function normalizeMermaidSvgIntrinsicSize(svgMarkup: string): string {
  if (!svgMarkup || typeof DOMParser === "undefined") return svgMarkup;
  try {
    const parsed = new DOMParser().parseFromString(svgMarkup, "image/svg+xml");
    const svgEl = parsed.documentElement;
    if (!svgEl || svgEl.tagName.toLowerCase() !== "svg") return svgMarkup;
    const size = readPositiveIntrinsicSize(parseSvgViewBoxParts(svgEl));
    if (size) {
      svgEl.setAttribute("width", String(size.width));
      svgEl.setAttribute("height", String(size.height));
      svgEl.setAttribute("style", `max-width: min(100%, ${size.width}px); height: auto;`);
      return svgEl.outerHTML;
    }
  } catch (err) {
    console.warn("[mermaid-theme] failed to normalize SVG intrinsic size", err);
  }
  return svgMarkup;
}

const MERMAID_VISUAL_SELECTOR =
  "path, rect, circle, ellipse, line, polyline, polygon, text, foreignObject, image";
const MERMAID_NON_VISUAL_ANCESTORS = "defs, marker, clipPath, mask, pattern, symbol";
const MERMAID_AUTOFIT_PADDING = 12;

interface MermaidVisualBounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

interface SvgViewBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

function readSvgViewBox(svg: SVGSVGElement): SvgViewBox | null {
  const parts = parseSvgViewBoxParts(svg);
  if (parts.length !== 4 || !parts.every((n) => Number.isFinite(n))) return null;
  const [x, y, width, height] = parts;
  if (x === undefined || y === undefined || width === undefined || height === undefined) {
    return null;
  }
  if (width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

function measureMermaidVisualBounds(
  svg: SVGSVGElement,
  inv: DOMMatrix,
): MermaidVisualBounds | null {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let measuredCount = 0;

  for (const el of svg.querySelectorAll(MERMAID_VISUAL_SELECTOR)) {
    if (el.closest(MERMAID_NON_VISUAL_ANCESTORS)) continue;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.getPropertyValue("visibility") === "hidden" || style.opacity === "0") {
      continue;
    }
    const r = el.getBoundingClientRect();
    if (r.width <= 0 && r.height <= 0) continue;
    const tl = new DOMPoint(r.left, r.top).matrixTransform(inv);
    const br = new DOMPoint(r.right, r.bottom).matrixTransform(inv);
    if (
      !Number.isFinite(tl.x) ||
      !Number.isFinite(tl.y) ||
      !Number.isFinite(br.x) ||
      !Number.isFinite(br.y)
    ) {
      continue;
    }
    minX = Math.min(minX, tl.x, br.x);
    minY = Math.min(minY, tl.y, br.y);
    maxX = Math.max(maxX, tl.x, br.x);
    maxY = Math.max(maxY, tl.y, br.y);
    measuredCount += 1;
  }

  if (measuredCount === 0 || maxX <= minX || maxY <= minY) return null;
  return { minX, minY, maxX, maxY };
}

function isSvgViewBoxWithinBounds(vb: SvgViewBox, bounds: MermaidVisualBounds): boolean {
  const clipped =
    bounds.minX < vb.x - 2 ||
    bounds.minY < vb.y - 2 ||
    bounds.maxX > vb.x + vb.width + 2 ||
    bounds.maxY > vb.y + vb.height + 2;
  const shifted =
    bounds.minX - vb.x > 24 ||
    bounds.minY - vb.y > 24 ||
    vb.x + vb.width - bounds.maxX > 32 ||
    vb.y + vb.height - bounds.maxY > 32;
  return !clipped && !shifted;
}

function applyAutoFitSvgViewBox(svg: SVGSVGElement, bounds: MermaidVisualBounds): void {
  const nx = Number((bounds.minX - MERMAID_AUTOFIT_PADDING).toFixed(2));
  const ny = Number((bounds.minY - MERMAID_AUTOFIT_PADDING).toFixed(2));
  const nw = Math.ceil(bounds.maxX - bounds.minX + MERMAID_AUTOFIT_PADDING * 2);
  const nh = Math.ceil(bounds.maxY - bounds.minY + MERMAID_AUTOFIT_PADDING * 2);
  if (nw <= 0 || nh <= 0) return;

  svg.setAttribute("viewBox", `${nx} ${ny} ${nw} ${nh}`);
  svg.setAttribute("width", String(nw));
  svg.setAttribute("height", String(nh));
  svg.setAttribute("style", `max-width: min(100%, ${nw}px); height: auto;`);
}

/**
 * Self-heals Mermaid SVG `viewBox` and intrinsic dimensions directly from mounted
 * screen geometry (`getBoundingClientRect()` mapped through `getScreenCTM().inverse()`).
 * Guards against Chromium/Android WebView `svg.getBBox()` bugs that ignore ancestor
 * `<g transform="...">` during off-DOM/initial render and shift or clip nodes.
 */
export function fitMountedMermaidSvgViewBox(container: HTMLElement | null): void {
  if (!container || typeof DOMPoint === "undefined" || typeof getComputedStyle === "undefined") {
    return;
  }
  const svg = container.querySelector("svg");
  if (!svg || typeof svg.getScreenCTM !== "function") return;
  const svgRect = svg.getBoundingClientRect();
  if (svgRect.width <= 0 || svgRect.height <= 0) return;

  const ctm = svg.getScreenCTM();
  if (!ctm) return;
  let inv: DOMMatrix;
  try {
    inv = ctm.inverse();
  } catch {
    // intentional-fallback: best-effort lookup failed; undefined is a valid fallback
    return;
  }

  const bounds = measureMermaidVisualBounds(svg, inv);
  if (!bounds) return;

  const vb = readSvgViewBox(svg);
  if (vb && isSvgViewBoxWithinBounds(vb, bounds)) return;
  applyAutoFitSvgViewBox(svg, bounds);
}

/**
 * Serializes Mermaid initialization and SVG rendering through a FIFO queue so
 * concurrent light/dark diagram renders never race on Mermaid's global config.
 */
export function renderMermaidDiagram(
  renderId: string,
  chart: string,
  theme: EffectiveTheme,
  options?: MermaidThemeOptions,
): Promise<string> {
  const task = renderChain.then(async () => {
    const mermaid = await loadMermaid();
    const baseConfig = getMermaidThemeConfig(theme, options);
    mermaid.initialize({ ...baseConfig, securityLevel: "strict", htmlLabels: false });
    const sanitizedChart = sanitizeMermaidChart(chart);
    const result = await mermaid.render(renderId, sanitizedChart);
    return normalizeMermaidSvgIntrinsicSize(sanitizeMermaidSvg(result.svg));
  });
  renderChain = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
}
