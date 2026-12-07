import { HIGHLIGHT_COLORS, type HighlightColor } from "../types/index.ts";

export type GfmCalloutKind = "note" | "tip" | "important" | "warning" | "caution";
export type CalloutIconId =
  | "info"
  | "lightbulb"
  | "danger-circle"
  | "danger-triangle"
  | "shield-warning";

export interface GfmCalloutSpec {
  readonly kind: GfmCalloutKind;
  readonly i18nKey:
    | "reader.calloutNote"
    | "reader.calloutTip"
    | "reader.calloutImportant"
    | "reader.calloutWarning"
    | "reader.calloutCaution";
  readonly titleClass: string;
  readonly iconId: CalloutIconId;
}

/**
 * Single source of truth for GFM callout variants across remark AST transforms,
 * TipTap callout extensions/node views, slash commands, diff grouping, mobile renderers, and HTML export.
 */
export const GFM_CALLOUT_SPECS: readonly GfmCalloutSpec[] = [
  {
    kind: "note",
    i18nKey: "reader.calloutNote",
    titleClass: "text-info-text",
    iconId: "info",
  },
  {
    kind: "tip",
    i18nKey: "reader.calloutTip",
    titleClass: "text-success-text",
    iconId: "lightbulb",
  },
  {
    kind: "important",
    i18nKey: "reader.calloutImportant",
    titleClass: "text-violet-600 dark:text-violet-400",
    iconId: "danger-circle",
  },
  {
    kind: "warning",
    i18nKey: "reader.calloutWarning",
    titleClass: "text-warning-text",
    iconId: "danger-triangle",
  },
  {
    kind: "caution",
    i18nKey: "reader.calloutCaution",
    titleClass: "text-destructive-text",
    iconId: "shield-warning",
  },
] as const;

export const GFM_CALLOUT_SPEC_MAP: Readonly<Record<GfmCalloutKind, GfmCalloutSpec>> = {
  note: GFM_CALLOUT_SPECS[0]!,
  tip: GFM_CALLOUT_SPECS[1]!,
  important: GFM_CALLOUT_SPECS[2]!,
  warning: GFM_CALLOUT_SPECS[3]!,
  caution: GFM_CALLOUT_SPECS[4]!,
};

export const CALLOUT_KINDS: readonly GfmCalloutKind[] = GFM_CALLOUT_SPECS.map((spec) => spec.kind);

const CALLOUT_KIND_PATTERN = GFM_CALLOUT_SPECS.map((spec) => spec.kind.toUpperCase()).join("|");

/** Matches `[!KIND] Optional Title` inside remark blockquote paragraphs. */
export const GFM_CALLOUT_HEADER_REGEX: RegExp = new RegExp(
  `^\\[!(${CALLOUT_KIND_PATTERN})\\](?:[ \\t]+([^\\n]+))?(?:\\r?\\n|$)`,
  "i",
);

/** Matches start of a `> [!KIND]` blockquote line for TipTap block tokenizers. */
export const GFM_CALLOUT_LINE_START_REGEX: RegExp = new RegExp(
  `^>\\s*\\[!(?:${CALLOUT_KIND_PATTERN})\\]`,
  "im",
);

/** Matches standalone `> [!KIND]` header lines for line diff block boundary detection. */
export const GFM_CALLOUT_HEADER_ONLY_LINE_REGEX: RegExp = new RegExp(
  `^>\\s*\\[!(?:${CALLOUT_KIND_PATTERN})\\]\\s*$`,
  "i",
);

/** Matches an entire contiguous `> [!KIND]` blockquote block and trailing blank lines. */
export const GFM_CALLOUT_BLOCK_REGEX: RegExp = new RegExp(
  `^(>\\s*\\[!(${CALLOUT_KIND_PATTERN})\\]([^\\n]*)(?:\\n>[ \\t]?[^\\n]*)*)(?:\\n+|$)`,
  "i",
);

export function normalizeCalloutKind(raw: unknown): GfmCalloutKind {
  const value = (typeof raw === "string" ? raw : "note").trim().toLowerCase();
  return value in GFM_CALLOUT_SPEC_MAP ? (value as GfmCalloutKind) : "note";
}

export interface HighlightColorSpec {
  readonly color: HighlightColor;
  readonly i18nKey:
    | "reader.highlightAmber"
    | "reader.highlightEmerald"
    | "reader.highlightBlue"
    | "reader.highlightRose";
  readonly swatchClass: string;
  readonly dotClass: string;
  readonly borderClass: string;
}

const HIGHLIGHT_SPEC_DETAILS: Readonly<
  Record<HighlightColor, Omit<HighlightColorSpec, "color">>
> = {
  amber: {
    i18nKey: "reader.highlightAmber",
    swatchClass: "bg-amber-400",
    dotClass: "bg-amber-400",
    borderClass: "border-border",
  },
  emerald: {
    i18nKey: "reader.highlightEmerald",
    swatchClass: "bg-emerald-400",
    dotClass: "bg-emerald-400",
    borderClass: "border-border",
  },
  blue: {
    i18nKey: "reader.highlightBlue",
    swatchClass: "bg-blue-400",
    dotClass: "bg-blue-400",
    borderClass: "border-border",
  },
  rose: {
    i18nKey: "reader.highlightRose",
    swatchClass: "bg-rose-400",
    dotClass: "bg-rose-400",
    borderClass: "border-border",
  },
};

/**
 * Single source of truth for highlight colors derived dynamically from `HIGHLIGHT_COLORS`.
 */
export const HIGHLIGHT_COLOR_SPECS: readonly HighlightColorSpec[] = HIGHLIGHT_COLORS.map(
  (color) => ({
    color,
    ...HIGHLIGHT_SPEC_DETAILS[color],
  }),
);

export const HIGHLIGHT_COLOR_SPEC_MAP: Readonly<Record<HighlightColor, HighlightColorSpec>> =
  Object.fromEntries(
    HIGHLIGHT_COLOR_SPECS.map((spec) => [spec.color, spec]),
  ) as Readonly<Record<HighlightColor, HighlightColorSpec>>;

export const HIGHLIGHT_COLOR_PATTERN = HIGHLIGHT_COLORS.join("|");

export function normalizeHighlightColor(raw: unknown): HighlightColor {
  const value = (typeof raw === "string" ? raw : "amber").trim().toLowerCase();
  return value in HIGHLIGHT_COLOR_SPEC_MAP ? (value as HighlightColor) : "amber";
}
