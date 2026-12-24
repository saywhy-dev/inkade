/**
 * Curated editorial showcase stage themes for Inkade README composite galleries.
 *
 * Preset color ladders, physical multi-layer contact shadows, and fine grain
 * parameters are adapted from MIT-licensed `btahir/shotcandy` (Paper, Gallery,
 * Quiet Float, Graphite) harmonized with Inkade's own `tokens-surfaces.css`.
 */

export type ShowcaseStageThemeId =
  | "warm-paper"
  | "pure-graphite"
  | "studio-fog"
  | "museum-snow";

export interface ShowcaseStageTheme {
  readonly id: ShowcaseStageThemeId;
  readonly name: string;
  readonly tone: "light" | "dark";
  readonly stageBg: string;
  readonly stageVignette: string;
  readonly grainOpacity: number;
  readonly cardBg: string;
  readonly cardBorder: string;
  readonly cardShadow: string;
  readonly labelPrimary: string;
  readonly labelSecondary: string;
  readonly divider: string;
  readonly phoneBezelBg: string;
  readonly phoneOuterBorder: string;
  readonly phoneInnerHighlight: string;
  readonly phoneShadow: string;
  readonly phoneScreenBg: string;
}

export const SHOWCASE_STAGE_THEMES: Readonly<Record<ShowcaseStageThemeId, ShowcaseStageTheme>> = {
  "warm-paper": {
    id: "warm-paper",
    name: "Warm Paper",
    tone: "light",
    stageBg: "#F3EFE6",
    stageVignette:
      "radial-gradient(ellipse 92% 86% at 50% 44%, transparent 56%, rgba(82, 58, 32, 0.055) 100%)",
    grainOpacity: 0.032,
    cardBg: "#FAF8F4",
    cardBorder: "rgba(54, 40, 24, 0.12)",
    cardShadow:
      "0 1px 2px rgba(48, 32, 16, 0.07), 0 8px 20px -4px rgba(48, 32, 16, 0.09), 0 22px 44px -14px rgba(48, 32, 16, 0.10)",
    labelPrimary: "#24201A",
    labelSecondary: "#5C5449",
    divider: "rgba(54, 40, 24, 0.09)",
    phoneBezelBg: "linear-gradient(155deg, #2B2926 0%, #191816 54%, #10100E 100%)",
    phoneOuterBorder: "rgba(54, 40, 24, 0.22)",
    phoneInnerHighlight: "rgba(255, 250, 242, 0.14)",
    phoneShadow:
      "0 2px 4px rgba(44, 30, 14, 0.10), 0 16px 36px -8px rgba(44, 30, 14, 0.16), 0 38px 64px -22px rgba(44, 30, 14, 0.18)",
    phoneScreenBg: "#111110",
  },
  "pure-graphite": {
    id: "pure-graphite",
    name: "Pure Graphite",
    tone: "dark",
    stageBg: "#121315",
    stageVignette:
      "radial-gradient(ellipse 88% 82% at 50% 42%, rgba(255, 255, 255, 0.024) 0%, transparent 72%)",
    grainOpacity: 0.028,
    cardBg: "#191A1D",
    cardBorder: "rgba(255, 255, 255, 0.14)",
    cardShadow:
      "0 1px 2px rgba(0, 0, 0, 0.36), 0 14px 32px -6px rgba(0, 0, 0, 0.46), 0 32px 64px -16px rgba(0, 0, 0, 0.56)",
    labelPrimary: "#EAEAE8",
    labelSecondary: "#92969E",
    divider: "rgba(255, 255, 255, 0.08)",
    phoneBezelBg: "linear-gradient(155deg, #323438 0%, #1E1F22 52%, #151618 100%)",
    phoneOuterBorder: "rgba(255, 255, 255, 0.14)",
    phoneInnerHighlight: "rgba(255, 255, 255, 0.18)",
    phoneShadow:
      "0 2px 6px rgba(0, 0, 0, 0.40), 0 22px 48px -10px rgba(0, 0, 0, 0.56), 0 44px 72px -20px rgba(0, 0, 0, 0.66)",
    phoneScreenBg: "#0B0C0E",
  },
  "studio-fog": {
    id: "studio-fog",
    name: "Studio Fog",
    tone: "light",
    stageBg: "#F2F2F4",
    stageVignette:
      "radial-gradient(ellipse 92% 86% at 50% 44%, transparent 60%, rgba(20, 20, 24, 0.035) 100%)",
    grainOpacity: 0.018,
    cardBg: "#FFFFFF",
    cardBorder: "rgba(20, 20, 24, 0.09)",
    cardShadow:
      "0 1px 2px rgba(20, 20, 24, 0.06), 0 10px 24px -4px rgba(20, 20, 24, 0.09), 0 24px 48px -16px rgba(20, 20, 24, 0.09)",
    labelPrimary: "#171719",
    labelSecondary: "#666870",
    divider: "rgba(20, 20, 24, 0.08)",
    phoneBezelBg: "linear-gradient(155deg, #2A2B2E 0%, #18191B 55%, #0F1012 100%)",
    phoneOuterBorder: "rgba(20, 20, 24, 0.18)",
    phoneInnerHighlight: "rgba(255, 255, 255, 0.14)",
    phoneShadow:
      "0 2px 5px rgba(20, 20, 24, 0.09), 0 18px 38px -8px rgba(20, 20, 24, 0.14), 0 40px 66px -22px rgba(20, 20, 24, 0.16)",
    phoneScreenBg: "#0E0F11",
  },
  "museum-snow": {
    id: "museum-snow",
    name: "Museum Snow",
    tone: "light",
    stageBg: "#FAFAFA",
    stageVignette: "none",
    grainOpacity: 0.012,
    cardBg: "#FFFFFF",
    cardBorder: "rgba(0, 0, 0, 0.09)",
    cardShadow:
      "0 0 0 1px rgba(0, 0, 0, 0.04), 0 2px 5px rgba(0, 0, 0, 0.07), 0 8px 20px -4px rgba(0, 0, 0, 0.07)",
    labelPrimary: "#171717",
    labelSecondary: "#666A71",
    divider: "rgba(0, 0, 0, 0.07)",
    phoneBezelBg: "linear-gradient(155deg, #272729 0%, #161618 55%, #0E0E10 100%)",
    phoneOuterBorder: "rgba(0, 0, 0, 0.16)",
    phoneInnerHighlight: "rgba(255, 255, 255, 0.14)",
    phoneShadow:
      "0 2px 4px rgba(0, 0, 0, 0.08), 0 14px 30px -8px rgba(0, 0, 0, 0.12), 0 32px 52px -18px rgba(0, 0, 0, 0.13)",
    phoneScreenBg: "#0E0F11",
  },
};

export const DEFAULT_LIGHT_STAGE_THEME: ShowcaseStageThemeId = "warm-paper";
export const DEFAULT_DARK_STAGE_THEME: ShowcaseStageThemeId = "pure-graphite";

export function parseShowcaseStageTheme(
  raw: string | undefined,
  fallback: ShowcaseStageThemeId = DEFAULT_LIGHT_STAGE_THEME,
): ShowcaseStageThemeId {
  if (!raw || raw.trim() === "") return fallback;
  const candidate = raw.trim().toLowerCase();
  if (candidate in SHOWCASE_STAGE_THEMES) {
    return candidate as ShowcaseStageThemeId;
  }
  const valid = Object.keys(SHOWCASE_STAGE_THEMES).join(", ");
  throw new Error(`Unknown showcase stage theme "${raw}". Valid themes: ${valid}`);
}

/**
 * Generates an inline SVG noise data URI for subtle print-grade paper/matte grain.
 */
function buildGrainDataUri(): string {
  const svg =
    "<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'>" +
    "<filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.82' numOctaves='3' stitchTiles='stitch'/></filter>" +
    "<rect width='100%' height='100%' filter='url(#n)' opacity='1'/>" +
    "</svg>";
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

/**
 * Returns shared base CSS for the showcase stage canvas with fine organic grain
 * and zero neon/slate gradients.
 */
export function buildStageSurfaceCss(theme: ShowcaseStageTheme): string {
  const grainUri = buildGrainDataUri();
  const bgLayers =
    theme.stageVignette === "none"
      ? theme.stageBg
      : `${theme.stageVignette}, ${theme.stageBg}`;
  return `
    body {
      position: relative;
      background: ${bgLayers};
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "SF Pro Text", "PingFang SC", "Noto Sans SC", sans-serif;
      color: ${theme.labelPrimary};
      -webkit-font-smoothing: antialiased;
      text-rendering: optimizeLegibility;
      overflow: hidden;
    }
    body::before {
      content: "";
      position: fixed;
      inset: 0;
      pointer-events: none;
      background-image: url("${grainUri}");
      background-repeat: repeat;
      background-size: 160px 160px;
      opacity: ${theme.grainOpacity};
      mix-blend-mode: ${theme.tone === "dark" ? "screen" : "multiply"};
    }
    body > * {
      position: relative;
      z-index: 1;
    }
  `;
}

export function deriveDarkVariantPath(lightPath: string): string {
  return lightPath.endsWith(".png")
    ? `${lightPath.slice(0, -4)}-dark.png`
    : `${lightPath}-dark.png`;
}
