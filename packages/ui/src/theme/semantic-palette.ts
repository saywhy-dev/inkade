export const SEMANTIC_HUES = [
  "indigo",
  "blue",
  "teal",
  "emerald",
  "amber",
  "orange",
  "rose",
  "pink",
  "violet",
  "slate",
] as const;

export type SemanticHue = (typeof SEMANTIC_HUES)[number];

export interface SemanticPaletteEntry {
  readonly id: SemanticHue;
  readonly oklchBase: string;
  readonly iconText: string;
  readonly chipBg: string;
  readonly chipBorder: string;
  readonly chipText: string;
  readonly dotBg: string;
  readonly optionBadgeClass: string;
  readonly optionDotClass: string;
  readonly laneTintClass: string;
  readonly hostBadgeClass: string;
  readonly hostPillClass: string;
}

/**
 * Single Source of Truth for Inkade's 10-hue semantic palette across Space icons,
 * tag pills, property option pills, board lanes, and host badges.
 * All Tailwind class strings are static literals so Tailwind v4 scanning indexes every token.
 */
export const SEMANTIC_PALETTE: Readonly<Record<SemanticHue, SemanticPaletteEntry>> = {
  indigo: {
    id: "indigo",
    oklchBase: "oklch(0.60 0.17 272)",
    iconText: "text-indigo-600 dark:text-indigo-400",
    chipBg: "bg-indigo-500/10 dark:bg-indigo-400/14",
    chipBorder: "border-indigo-500/20 dark:border-indigo-400/25",
    chipText: "text-indigo-700 dark:text-indigo-300",
    dotBg: "bg-indigo-500 dark:bg-indigo-400",
    optionBadgeClass: "border-indigo-500/25 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300",
    optionDotClass: "bg-indigo-500",
    laneTintClass: "border-indigo-500/25 bg-indigo-500/[0.04]",
    hostBadgeClass:
      "border-indigo-500/20 bg-indigo-500/10 text-indigo-700 dark:border-indigo-400/25 dark:bg-indigo-400/14 dark:text-indigo-300",
    hostPillClass: "bg-indigo-500/12 text-indigo-700 dark:bg-indigo-400/20 dark:text-indigo-300",
  },
  blue: {
    id: "blue",
    oklchBase: "oklch(0.62 0.16 250)",
    iconText: "text-blue-600 dark:text-blue-400",
    chipBg: "bg-blue-500/10 dark:bg-blue-400/14",
    chipBorder: "border-blue-500/20 dark:border-blue-400/25",
    chipText: "text-blue-700 dark:text-blue-300",
    dotBg: "bg-blue-500 dark:bg-blue-400",
    optionBadgeClass: "border-blue-500/25 bg-blue-500/10 text-blue-700 dark:text-blue-300",
    optionDotClass: "bg-blue-500",
    laneTintClass: "border-blue-500/25 bg-blue-500/[0.04]",
    hostBadgeClass:
      "border-blue-500/20 bg-blue-500/10 text-blue-700 dark:border-blue-400/25 dark:bg-blue-400/14 dark:text-blue-300",
    hostPillClass: "bg-blue-500/12 text-blue-700 dark:bg-blue-400/20 dark:text-blue-300",
  },
  teal: {
    id: "teal",
    oklchBase: "oklch(0.66 0.12 185)",
    iconText: "text-teal-600 dark:text-teal-400",
    chipBg: "bg-teal-500/10 dark:bg-teal-400/14",
    chipBorder: "border-teal-500/20 dark:border-teal-400/25",
    chipText: "text-teal-700 dark:text-teal-300",
    dotBg: "bg-teal-500 dark:bg-teal-400",
    optionBadgeClass: "border-teal-500/25 bg-teal-500/10 text-teal-700 dark:text-teal-300",
    optionDotClass: "bg-teal-500",
    laneTintClass: "border-teal-500/25 bg-teal-500/[0.04]",
    hostBadgeClass:
      "border-teal-500/20 bg-teal-500/10 text-teal-700 dark:border-teal-400/25 dark:bg-teal-400/14 dark:text-teal-300",
    hostPillClass: "bg-teal-500/12 text-teal-700 dark:bg-teal-400/20 dark:text-teal-300",
  },
  emerald: {
    id: "emerald",
    oklchBase: "oklch(0.67 0.15 156)",
    iconText: "text-emerald-600 dark:text-emerald-400",
    chipBg: "bg-emerald-500/10 dark:bg-emerald-400/14",
    chipBorder: "border-emerald-500/20 dark:border-emerald-400/25",
    chipText: "text-emerald-700 dark:text-emerald-300",
    dotBg: "bg-emerald-500 dark:bg-emerald-400",
    optionBadgeClass: "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
    optionDotClass: "bg-emerald-500",
    laneTintClass: "border-emerald-500/25 bg-emerald-500/[0.04]",
    hostBadgeClass:
      "border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/25 dark:bg-emerald-400/14 dark:text-emerald-300",
    hostPillClass: "bg-emerald-500/12 text-emerald-700 dark:bg-emerald-400/20 dark:text-emerald-300",
  },
  amber: {
    id: "amber",
    oklchBase: "oklch(0.75 0.15 74)",
    iconText: "text-amber-600 dark:text-amber-400",
    chipBg: "bg-amber-500/10 dark:bg-amber-400/14",
    chipBorder: "border-amber-500/20 dark:border-amber-400/25",
    chipText: "text-amber-800 dark:text-amber-300",
    dotBg: "bg-amber-500 dark:bg-amber-400",
    optionBadgeClass: "border-amber-500/25 bg-amber-500/10 text-amber-800 dark:text-amber-300",
    optionDotClass: "bg-amber-500",
    laneTintClass: "border-amber-500/25 bg-amber-500/[0.04]",
    hostBadgeClass:
      "border-amber-500/20 bg-amber-500/10 text-amber-700 dark:border-amber-400/25 dark:bg-amber-400/14 dark:text-amber-300",
    hostPillClass: "bg-amber-500/12 text-amber-700 dark:bg-amber-400/20 dark:text-amber-300",
  },
  orange: {
    id: "orange",
    oklchBase: "oklch(0.70 0.16 48)",
    iconText: "text-orange-600 dark:text-orange-400",
    chipBg: "bg-orange-500/10 dark:bg-orange-400/14",
    chipBorder: "border-orange-500/20 dark:border-orange-400/25",
    chipText: "text-orange-700 dark:text-orange-300",
    dotBg: "bg-orange-500 dark:bg-orange-400",
    optionBadgeClass: "border-orange-500/25 bg-orange-500/10 text-orange-700 dark:text-orange-300",
    optionDotClass: "bg-orange-500",
    laneTintClass: "border-orange-500/25 bg-orange-500/[0.04]",
    hostBadgeClass:
      "border-orange-500/20 bg-orange-500/10 text-orange-700 dark:border-orange-400/25 dark:bg-orange-400/14 dark:text-orange-300",
    hostPillClass: "bg-orange-500/12 text-orange-700 dark:bg-orange-400/20 dark:text-orange-300",
  },
  rose: {
    id: "rose",
    oklchBase: "oklch(0.64 0.19 14)",
    iconText: "text-rose-600 dark:text-rose-400",
    chipBg: "bg-rose-500/10 dark:bg-rose-400/14",
    chipBorder: "border-rose-500/20 dark:border-rose-400/25",
    chipText: "text-rose-700 dark:text-rose-300",
    dotBg: "bg-rose-500 dark:bg-rose-400",
    optionBadgeClass: "border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-300",
    optionDotClass: "bg-rose-500",
    laneTintClass: "border-rose-500/25 bg-rose-500/[0.04]",
    hostBadgeClass:
      "border-rose-500/20 bg-rose-500/10 text-rose-700 dark:border-rose-400/25 dark:bg-rose-400/14 dark:text-rose-300",
    hostPillClass: "bg-rose-500/12 text-rose-700 dark:bg-rose-400/20 dark:text-rose-300",
  },
  pink: {
    id: "pink",
    oklchBase: "oklch(0.66 0.18 350)",
    iconText: "text-pink-600 dark:text-pink-400",
    chipBg: "bg-pink-500/10 dark:bg-pink-400/14",
    chipBorder: "border-pink-500/20 dark:border-pink-400/25",
    chipText: "text-pink-700 dark:text-pink-300",
    dotBg: "bg-pink-500 dark:bg-pink-400",
    optionBadgeClass: "border-pink-500/25 bg-pink-500/10 text-pink-700 dark:text-pink-300",
    optionDotClass: "bg-pink-500",
    laneTintClass: "border-pink-500/25 bg-pink-500/[0.04]",
    hostBadgeClass:
      "border-pink-500/20 bg-pink-500/10 text-pink-700 dark:border-pink-400/25 dark:bg-pink-400/14 dark:text-pink-300",
    hostPillClass: "bg-pink-500/12 text-pink-700 dark:bg-pink-400/20 dark:text-pink-300",
  },
  violet: {
    id: "violet",
    oklchBase: "oklch(0.62 0.18 295)",
    iconText: "text-violet-600 dark:text-violet-400",
    chipBg: "bg-violet-500/10 dark:bg-violet-400/14",
    chipBorder: "border-violet-500/20 dark:border-violet-400/25",
    chipText: "text-violet-700 dark:text-violet-300",
    dotBg: "bg-violet-500 dark:bg-violet-400",
    optionBadgeClass: "border-violet-500/25 bg-violet-500/10 text-violet-700 dark:text-violet-300",
    optionDotClass: "bg-violet-500",
    laneTintClass: "border-violet-500/25 bg-violet-500/[0.04]",
    hostBadgeClass:
      "border-violet-500/20 bg-violet-500/10 text-violet-700 dark:border-violet-400/25 dark:bg-violet-400/14 dark:text-violet-300",
    hostPillClass: "bg-violet-500/12 text-violet-700 dark:bg-violet-400/20 dark:text-violet-300",
  },
  slate: {
    id: "slate",
    oklchBase: "oklch(0.60 0.02 255)",
    iconText: "text-slate-600 dark:text-slate-400",
    chipBg: "bg-slate-500/10 dark:bg-slate-400/14",
    chipBorder: "border-slate-500/20 dark:border-slate-400/25",
    chipText: "text-slate-700 dark:text-slate-300",
    dotBg: "bg-slate-500 dark:bg-slate-400",
    optionBadgeClass: "border-slate-500/25 bg-slate-500/10 text-slate-700 dark:text-slate-300",
    optionDotClass: "bg-slate-500",
    laneTintClass: "border-border bg-muted/35",
    hostBadgeClass:
      "border-slate-500/20 bg-slate-500/10 text-slate-700 dark:border-slate-400/25 dark:bg-slate-400/14 dark:text-slate-300",
    hostPillClass: "bg-muted text-slate-700 dark:bg-slate-400/18 dark:text-slate-300",
  },
};

export function isSemanticHue(hue: unknown): hue is SemanticHue {
  return typeof hue === "string" && Object.hasOwn(SEMANTIC_PALETTE, hue);
}

export function getSemanticHueEntry(hue?: string | null): SemanticPaletteEntry {
  // `in` would walk Object.prototype, so `hue: "constructor"` (persisted workspace data) returned
  // the Object constructor and crashed every consumer that read `.id` off it.
  if (isSemanticHue(hue)) {
    return SEMANTIC_PALETTE[hue];
  }
  return SEMANTIC_PALETTE.slate;
}
