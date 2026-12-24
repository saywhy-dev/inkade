import {
  COMMENT_COLORS,
  HIGHLIGHT_COLORS,
  type CommentColor,
  type HighlightColor,
} from "./domain-constants-pure.ts";
import { HIGHLIGHT_COLOR_SPEC_MAP } from "./markdown/block-specs.ts";

export interface CommentColorSpec {
  readonly color: CommentColor;
  readonly i18nKey:
    | "reader.highlightAmber"
    | "reader.highlightRose"
    | "reader.highlightEmerald"
    | "reader.commentColorSky"
    | "reader.commentColorViolet"
    | "reader.commentColorSlate";
  readonly markColor: HighlightColor;
  readonly dotClass: string;
  readonly swatchClass: string;
  readonly borderClass: string;
  /** Tailwind 400-tier swatch hex shared by UI swatches and Shadow DOM dot buttons. */
  readonly swatchHex: string;
  /** 600-tier pin hex that keeps pins legible on both light and dark page surfaces. */
  readonly pinHex: string;
  readonly overlayFillRgba: string;
  readonly overlayHoverRgba: string;
  readonly overlayBorderRgba: string;
}

const COMMENT_COLOR_DETAILS: Readonly<
  Record<CommentColor, Omit<CommentColorSpec, "color">>
> = {
  amber: {
    i18nKey: "reader.highlightAmber",
    markColor: HIGHLIGHT_COLORS.byKey.Amber,
    dotClass: HIGHLIGHT_COLOR_SPEC_MAP.amber.dotClass,
    swatchClass: HIGHLIGHT_COLOR_SPEC_MAP.amber.swatchClass,
    borderClass: HIGHLIGHT_COLOR_SPEC_MAP.amber.borderClass,
    swatchHex: "#fbbf24",
    pinHex: "#d97706",
    overlayFillRgba: "rgba(251, 191, 36, 0.24)",
    overlayHoverRgba: "rgba(251, 191, 36, 0.34)",
    overlayBorderRgba: "rgba(217, 119, 6, 0.72)",
  },
  rose: {
    i18nKey: "reader.highlightRose",
    markColor: HIGHLIGHT_COLORS.byKey.Rose,
    dotClass: HIGHLIGHT_COLOR_SPEC_MAP.rose.dotClass,
    swatchClass: HIGHLIGHT_COLOR_SPEC_MAP.rose.swatchClass,
    borderClass: HIGHLIGHT_COLOR_SPEC_MAP.rose.borderClass,
    swatchHex: "#fb7185",
    pinHex: "#e11d48",
    overlayFillRgba: "rgba(251, 113, 133, 0.22)",
    overlayHoverRgba: "rgba(251, 113, 133, 0.32)",
    overlayBorderRgba: "rgba(225, 29, 72, 0.72)",
  },
  emerald: {
    i18nKey: "reader.highlightEmerald",
    markColor: HIGHLIGHT_COLORS.byKey.Emerald,
    dotClass: HIGHLIGHT_COLOR_SPEC_MAP.emerald.dotClass,
    swatchClass: HIGHLIGHT_COLOR_SPEC_MAP.emerald.swatchClass,
    borderClass: HIGHLIGHT_COLOR_SPEC_MAP.emerald.borderClass,
    swatchHex: "#34d399",
    pinHex: "#059669",
    overlayFillRgba: "rgba(52, 211, 153, 0.22)",
    overlayHoverRgba: "rgba(52, 211, 153, 0.32)",
    overlayBorderRgba: "rgba(5, 150, 105, 0.72)",
  },
  sky: {
    i18nKey: "reader.commentColorSky",
    markColor: HIGHLIGHT_COLORS.byKey.Blue,
    dotClass: "bg-sky-400",
    swatchClass: "bg-sky-400",
    borderClass: "border-border",
    swatchHex: "#38bdf8",
    pinHex: "#0284c7",
    overlayFillRgba: "rgba(56, 189, 248, 0.22)",
    overlayHoverRgba: "rgba(56, 189, 248, 0.32)",
    overlayBorderRgba: "rgba(2, 132, 199, 0.72)",
  },
  violet: {
    i18nKey: "reader.commentColorViolet",
    markColor: HIGHLIGHT_COLORS.byKey.Rose,
    dotClass: "bg-violet-400",
    swatchClass: "bg-violet-400",
    borderClass: "border-border",
    swatchHex: "#a78bfa",
    pinHex: "#7c3aed",
    overlayFillRgba: "rgba(167, 139, 250, 0.22)",
    overlayHoverRgba: "rgba(167, 139, 250, 0.32)",
    overlayBorderRgba: "rgba(124, 58, 237, 0.72)",
  },
  slate: {
    i18nKey: "reader.commentColorSlate",
    markColor: HIGHLIGHT_COLORS.byKey.Amber,
    dotClass: "bg-slate-400",
    swatchClass: "bg-slate-400",
    borderClass: "border-border",
    swatchHex: "#94a3b8",
    pinHex: "#475569",
    overlayFillRgba: "rgba(148, 163, 184, 0.24)",
    overlayHoverRgba: "rgba(148, 163, 184, 0.34)",
    overlayBorderRgba: "rgba(71, 85, 105, 0.72)",
  },
};

export const COMMENT_COLOR_SPECS: readonly CommentColorSpec[] = COMMENT_COLORS.values.map(
  (color) => ({
    color,
    ...COMMENT_COLOR_DETAILS[color],
  }),
);

export const COMMENT_COLOR_SPEC_MAP: Readonly<Record<CommentColor, CommentColorSpec>> =
  Object.fromEntries(
    COMMENT_COLOR_SPECS.map((spec) => [spec.color, spec]),
  ) as Readonly<Record<CommentColor, CommentColorSpec>>;

export function normalizeCommentColor(raw: unknown): CommentColor {
  const value = (typeof raw === "string" ? raw : "amber").trim().toLowerCase();
  if (value === "blue") return COMMENT_COLORS.byKey.Sky;
  return Object.hasOwn(COMMENT_COLOR_SPEC_MAP, value)
    ? (value as CommentColor)
    : COMMENT_COLORS.byKey.Amber;
}

export function getCommentColorSpec(
  color: CommentColor | null | undefined,
): CommentColorSpec {
  return COMMENT_COLOR_SPEC_MAP[normalizeCommentColor(color)];
}
