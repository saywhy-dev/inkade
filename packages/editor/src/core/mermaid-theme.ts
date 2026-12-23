import type { EffectiveTheme } from "@inkade/core/pure";
import createDOMPurify, { type DOMPurify, type WindowLike } from "dompurify";
import type { MermaidConfig } from "mermaid";
import { BoundedLruCache } from "./editor-formatters.ts";

let renderChain: Promise<void> = Promise.resolve();
let mermaidPromise: Promise<typeof import("mermaid").default> | null = null;
const svgPurifyByWindow = new WeakMap<object, DOMPurify>();
const MAX_MERMAID_SVG_CACHE = 200;
const MAX_MERMAID_SVG_CACHE_CHARS = 2_000_000;
const mermaidSvgCache = new BoundedLruCache<string, string>(MAX_MERMAID_SVG_CACHE, {
  maxTotalWeight: MAX_MERMAID_SVG_CACHE_CHARS,
  measureWeight: (svg) => svg.length,
});

export function buildMermaidCacheKey(chart: string, theme: EffectiveTheme): string {
  return `v4:${theme}\0${chart.trim()}`;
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

const MERMAID_FORBIDDEN_ATTRS = ["srcdoc"];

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

const LIGHT_MERMAID_CONFIG: MermaidConfig = {
  startOnLoad: false,
  securityLevel: "strict",
  htmlLabels: false,
  flowchart: {
    htmlLabels: false,
    useMaxWidth: true,
  },
  theme: "base",
  themeVariables: {
    darkMode: false,
    background: "transparent",
    fontFamily: "var(--font-sans, ui-sans-serif, system-ui, sans-serif)",
    primaryColor: "#f4f4f5",
    primaryTextColor: "#18181b",
    primaryBorderColor: "#a1a1aa",
    secondaryColor: "#fafafa",
    secondaryTextColor: "#27272a",
    secondaryBorderColor: "#d4d4d8",
    tertiaryColor: "#ffffff",
    tertiaryTextColor: "#27272a",
    tertiaryBorderColor: "#d4d4d8",
    lineColor: "#52525b",
    textColor: "#18181b",
    mainBkg: "#f4f4f5",
    nodeBkg: "#f4f4f5",
    nodeBorder: "#a1a1aa",
    clusterBkg: "#fafafa",
    clusterBorder: "#d4d4d8",
    edgeLabelBackground: "#ffffff",
    labelBackground: "#ffffff",
    titleColor: "#18181b",
    nodeTextColor: "#18181b",
    actorBkg: "#f4f4f5",
    actorBorder: "#a1a1aa",
    actorTextColor: "#18181b",
    signalColor: "#52525b",
    signalTextColor: "#18181b",
    labelBoxBkgColor: "#ffffff",
    labelBoxBorderColor: "#d4d4d8",
    labelTextColor: "#18181b",
  },
  themeCSS: [
    ".edgeLabel span, .edgeLabel p, .edgeLabel text, .nodeLabel, .label { color: #18181b !important; fill: #18181b !important; }",
    ".edgeLabel rect, .edgeLabel .labelBkg { fill: #ffffff !important; background-color: #ffffff !important; opacity: 0.96 !important; }",
    ".arrowheadPath, .flowchart-link { stroke: #52525b !important; }",
  ].join(" "),
};

const DARK_MERMAID_CONFIG: MermaidConfig = {
  startOnLoad: false,
  securityLevel: "strict",
  htmlLabels: false,
  flowchart: {
    htmlLabels: false,
    useMaxWidth: true,
  },
  theme: "base",
  themeVariables: {
    darkMode: true,
    background: "transparent",
    fontFamily: "var(--font-sans, ui-sans-serif, system-ui, sans-serif)",
    primaryColor: "#262a34",
    primaryTextColor: "#f4f4f5",
    primaryBorderColor: "#636c7e",
    secondaryColor: "#1f232c",
    secondaryTextColor: "#e4e4e7",
    secondaryBorderColor: "#4b5263",
    tertiaryColor: "#181a20",
    tertiaryTextColor: "#e4e4e7",
    tertiaryBorderColor: "#4b5263",
    lineColor: "#d4d4d8",
    arrowheadColor: "#d4d4d8",
    textColor: "#f4f4f5",
    mainBkg: "#262a34",
    nodeBkg: "#262a34",
    nodeBorder: "#717a8c",
    clusterBkg: "#1a1c22",
    clusterBorder: "#4b5263",
    edgeLabelBackground: "#1e2026",
    labelBackground: "#1e2026",
    titleColor: "#f4f4f5",
    nodeTextColor: "#f4f4f5",
    actorBkg: "#262a34",
    actorBorder: "#717a8c",
    actorTextColor: "#f4f4f5",
    signalColor: "#d4d4d8",
    signalTextColor: "#f4f4f5",
    labelBoxBkgColor: "#262a34",
    labelBoxBorderColor: "#717a8c",
    labelTextColor: "#f4f4f5",
    noteBkgColor: "#2e2a1f",
    noteBorderColor: "#a16207",
    noteTextColor: "#fef3c7",
  },
  themeCSS: [
    ".edgeLabel span, .edgeLabel p, .edgeLabel text, .nodeLabel, .label, text.messageText, .actor tspan { color: #f4f4f5 !important; fill: #f4f4f5 !important; }",
    ".edgeLabel rect, .edgeLabel .labelBkg { fill: #1e2026 !important; background-color: #1e2026 !important; stroke: #52525b !important; opacity: 0.98 !important; }",
    ".arrowheadPath, .flowchart-link, path.path, .edgePath .path, .messageLine0, .messageLine1 { stroke: #d4d4d8 !important; }",
    ".marker, marker path { fill: #d4d4d8 !important; stroke: #d4d4d8 !important; }",
  ].join(" "),
};

export function getMermaidThemeConfig(theme: EffectiveTheme): MermaidConfig {
  return theme === "dark" ? DARK_MERMAID_CONFIG : LIGHT_MERMAID_CONFIG;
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
): Promise<string> {
  const task = renderChain.then(async () => {
    const mermaid = await loadMermaid();
    const baseConfig = theme === "dark" ? DARK_MERMAID_CONFIG : LIGHT_MERMAID_CONFIG;
    mermaid.initialize({ ...baseConfig, securityLevel: "strict", htmlLabels: false });
    const result = await mermaid.render(renderId, chart);
    return normalizeMermaidSvgIntrinsicSize(sanitizeMermaidSvg(result.svg));
  });
  renderChain = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
}
