import { COMMENT_COLORS, HIGHLIGHT_COLOR_SPEC_MAP, HIGHLIGHT_COLORS } from "@inkade/core/pure";
import type { CommentColor, HighlightColor } from "@inkade/core";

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
  },
  rose: {
    i18nKey: "reader.highlightRose",
    markColor: HIGHLIGHT_COLORS.byKey.Rose,
    dotClass: HIGHLIGHT_COLOR_SPEC_MAP.rose.dotClass,
    swatchClass: HIGHLIGHT_COLOR_SPEC_MAP.rose.swatchClass,
    borderClass: HIGHLIGHT_COLOR_SPEC_MAP.rose.borderClass,
  },
  emerald: {
    i18nKey: "reader.highlightEmerald",
    markColor: HIGHLIGHT_COLORS.byKey.Emerald,
    dotClass: HIGHLIGHT_COLOR_SPEC_MAP.emerald.dotClass,
    swatchClass: HIGHLIGHT_COLOR_SPEC_MAP.emerald.swatchClass,
    borderClass: HIGHLIGHT_COLOR_SPEC_MAP.emerald.borderClass,
  },
  sky: {
    i18nKey: "reader.commentColorSky",
    markColor: HIGHLIGHT_COLORS.byKey.Blue,
    dotClass: "bg-sky-400",
    swatchClass: "bg-sky-400",
    borderClass: "border-border",
  },
  violet: {
    i18nKey: "reader.commentColorViolet",
    markColor: HIGHLIGHT_COLORS.byKey.Rose,
    dotClass: "bg-violet-400",
    swatchClass: "bg-violet-400",
    borderClass: "border-border",
  },
  slate: {
    i18nKey: "reader.commentColorSlate",
    markColor: HIGHLIGHT_COLORS.byKey.Amber,
    dotClass: "bg-slate-400",
    swatchClass: "bg-slate-400",
    borderClass: "border-border",
  },
};

export const COMMENT_COLOR_SPECS: readonly CommentColorSpec[] = COMMENT_COLORS.values.map((color) => ({
  color,
  ...COMMENT_COLOR_DETAILS[color],
}));

export const COMMENT_COLOR_SPEC_MAP: Readonly<Record<CommentColor, CommentColorSpec>> =
  Object.fromEntries(COMMENT_COLOR_SPECS.map((spec) => [spec.color, spec])) as Readonly<
    Record<CommentColor, CommentColorSpec>
  >;

export function normalizeCommentColor(raw: unknown): CommentColor {
  const value = (typeof raw === "string" ? raw : "amber").trim().toLowerCase();
  if (value === "blue") return COMMENT_COLORS.byKey.Sky;
  return Object.hasOwn(COMMENT_COLOR_SPEC_MAP, value) ? (value as CommentColor) : "amber";
}

export function getCommentColorSpec(color: CommentColor | null | undefined): CommentColorSpec {
  return COMMENT_COLOR_SPEC_MAP[normalizeCommentColor(color)];
}
