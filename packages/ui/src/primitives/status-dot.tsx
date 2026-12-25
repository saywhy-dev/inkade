import type React from "react";
import { cn } from "../lib/utils.ts";
import { getSemanticHueEntry, type SemanticHue } from "../theme/semantic-palette.ts";

export type StatusDotSize = "xs" | "sm" | "md";
export type StatusDotTone = "neutral" | "primary" | "info" | "success" | "warning" | "danger";

const SIZE_CLASSES: Readonly<Record<StatusDotSize, string>> = {
  xs: "size-1.5",
  sm: "size-2",
  md: "size-2.5",
};

const TONE_CLASSES: Readonly<Record<StatusDotTone, string>> = {
  neutral: "bg-muted-foreground/50",
  primary: "bg-primary",
  info: "bg-info",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-destructive",
};

export interface StatusDotProps extends Omit<React.ComponentProps<"span">, "children"> {
  readonly size?: StatusDotSize | undefined;
  readonly tone?: StatusDotTone | undefined;
  readonly color?: SemanticHue | undefined;
  readonly pulse?: boolean | undefined;
}

/**
 * Standardized status indicator dot with fixed `xs` (`size-1.5`), `sm` (`size-2`),
 * and `md` (`size-2.5`) geometry tiers across lists, badges, pickers, and ledgers.
 */
export function StatusDot({
  size = "sm",
  tone = "neutral",
  color,
  pulse = false,
  className,
  role,
  "aria-label": ariaLabel,
  ...props
}: StatusDotProps): React.ReactElement {
  const colorClass = color ? getSemanticHueEntry(color).dotBg : TONE_CLASSES[tone];
  return (
    <span
      aria-hidden={ariaLabel ? undefined : "true"}
      aria-label={ariaLabel}
      className={cn(
        "inline-block shrink-0 rounded-full",
        SIZE_CLASSES[size],
        colorClass,
        pulse && "inkade-ade-pulse",
        className,
      )}
      data-motion-essential={pulse ? "pulse" : undefined}
      data-size={size}
      data-slot="status-dot"
      data-tone={color ?? tone}
      role={role ?? (ariaLabel ? "img" : undefined)}
      {...props}
    />
  );
}
