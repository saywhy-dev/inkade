import type React from "react";
import { cn } from "../lib/utils.ts";

export type FilterChipSize = "xs" | "sm";
export type FilterChipVariant = "primary" | "neutral" | "solid";
export type FilterChipShape = "pill" | "rounded";

const SIZE_CLASSES: Readonly<Record<FilterChipSize, string>> = {
  xs: "h-5 gap-1 px-2 text-[11px]",
  sm: "h-6 gap-1.5 px-2.5 text-xs",
};

const SHAPE_CLASSES: Readonly<Record<FilterChipShape, string>> = {
  pill: "rounded-[var(--nest-radius,var(--pill-radius))]",
  rounded: "rounded-[var(--radius-control)]",
};

const ACTIVE_VARIANT_CLASSES: Readonly<Record<FilterChipVariant, string>> = {
  primary: "border-primary/45 bg-primary/12 font-medium text-primary hover:bg-primary/16",
  neutral: "border-border/80 bg-secondary font-medium text-foreground",
  solid: "border-foreground bg-foreground font-medium text-background",
};

const INACTIVE_VARIANT_CLASSES: Readonly<Record<FilterChipVariant, string>> = {
  primary: "border-border/70 bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground",
  neutral: "border-border/55 bg-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground",
  solid: "border-border bg-background text-muted-foreground hover:border-foreground/25 hover:text-foreground",
};

export interface FilterChipProps extends Omit<React.ComponentProps<"button">, "children"> {
  readonly active?: boolean | undefined;
  readonly size?: FilterChipSize | undefined;
  readonly variant?: FilterChipVariant | undefined;
  readonly shape?: FilterChipShape | undefined;
  readonly leading?: React.ReactNode | undefined;
  readonly trailing?: React.ReactNode | undefined;
  readonly count?: number | undefined;
  readonly countClassName?: string | undefined;
  readonly children: React.ReactNode;
}

/**
 * Unified toggleable filter chip with synchronized `aria-pressed` / `data-active` state,
 * consistent pill/rounded geometry, and touch-hit expansion support.
 */
export function FilterChip({
  active = false,
  size = "xs",
  variant = "primary",
  shape = "pill",
  leading,
  trailing,
  count,
  countClassName,
  className,
  type,
  children,
  ...props
}: FilterChipProps): React.ReactElement {
  return (
    <button
      aria-pressed={props["aria-pressed"] ?? active}
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center whitespace-nowrap border font-medium transition-colors duration-[var(--duration-micro)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--border-focus)] disabled:pointer-events-none disabled:opacity-50",
        SIZE_CLASSES[size],
        SHAPE_CLASSES[shape],
        active ? ACTIVE_VARIANT_CLASSES[variant] : INACTIVE_VARIANT_CLASSES[variant],
        className,
      )}
      data-active={active ? "true" : undefined}
      data-shape={shape}
      data-size={size}
      data-slot="filter-chip"
      data-touch-expand="true"
      data-variant={variant}
      type={type ?? "button"}
      {...props}
    >
      {leading ? <span className="inline-flex shrink-0 items-center">{leading}</span> : null}
      <span className="inline-flex min-w-0 items-center gap-1 truncate">{children}</span>
      {count !== undefined ? (
        <span
          aria-hidden="true"
          className={cn(
            "shrink-0 text-[11px] leading-none tabular-nums",
            active ? "opacity-90" : "opacity-75",
            countClassName,
          )}
        >
          {count}
        </span>
      ) : null}
      {trailing ? <span className="inline-flex shrink-0 items-center">{trailing}</span> : null}
    </button>
  );
}
