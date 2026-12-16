import type React from "react";
import { cn } from "../lib/utils.ts";
import {
  getSemanticHueEntry,
  SEMANTIC_HUES,
  SEMANTIC_PALETTE,
  type SemanticHue,
} from "../theme/semantic-palette.ts";
import { StatusDot } from "./status-dot.tsx";

export type OptionPillColor = SemanticHue;

export interface PropertyOptionColorStyle {
  readonly badgeClass: string;
  readonly dotClass: string;
  readonly laneTintClass: string;
}

export const PROPERTY_OPTION_COLOR_STYLES: Readonly<
  Record<OptionPillColor, PropertyOptionColorStyle>
> = Object.fromEntries(
  SEMANTIC_HUES.map((hue) => [
    hue,
    {
      badgeClass: SEMANTIC_PALETTE[hue].optionBadgeClass,
      dotClass: SEMANTIC_PALETTE[hue].optionDotClass,
      laneTintClass: SEMANTIC_PALETTE[hue].laneTintClass,
    },
  ]),
) as Readonly<Record<OptionPillColor, PropertyOptionColorStyle>>;

export function getPropertyOptionColorStyle(
  color?: OptionPillColor | null,
): PropertyOptionColorStyle {
  const entry = getSemanticHueEntry(color);
  // `entry` is always a real palette row now, but a future hue without a matching style must not crash.
  return PROPERTY_OPTION_COLOR_STYLES[entry.id] ?? PROPERTY_OPTION_COLOR_STYLES.slate;
}

export interface PropertyOptionPillProps {
  readonly label: string;
  readonly color?: OptionPillColor | null | undefined;
  readonly className?: string | undefined;
}

export function PropertyOptionPill({
  label,
  color,
  className,
}: PropertyOptionPillProps): React.ReactElement {
  const style = getPropertyOptionColorStyle(color);
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] leading-tight font-medium whitespace-nowrap",
        style.badgeClass,
        className,
      )}
    >
      <StatusDot className={style.dotClass} size="xs" />
      <span className="truncate">{label}</span>
    </span>
  );
}
