"use client";

import {
  Badge as CuBadge,
  type BadgeColor as CuBadgeColor,
  type BadgeProps as CuBadgeProps,
  type BadgeSize as CuBadgeSize,
  type BadgeVariant as CuBadgeVariant,
} from "@ctrl-ui/react/ui/badge";
import type React from "react";
import { cn } from "../../lib/utils.ts";

/**
 * Semantic badge variants.
 * @remarks `error` is `@deprecated Use variant="destructive"`.
 */
export type BadgeVariant =
  | "default"
  | "secondary"
  | "outline"
  | "info"
  | "success"
  | "warning"
  | "error"
  | "destructive"
  | "ghost";

/**
 * Unified micro-pill tiers live in `control-ui-base.css` via `data-inkade-size`:
 * - `xs` (and legacy `sm`) -> `18px` (`--inkade-pill-h-compact`)
 * - `default` -> `20px` (`--inkade-pill-h`)
 * - `md` (and legacy `lg`) -> `24px` (`--inkade-pill-h-chip`)
 */
export type BadgeSize = "xs" | "sm" | "md" | "default" | "lg";

type ColorMapping = { readonly variant: CuBadgeVariant; readonly color: CuBadgeColor };

const VARIANT_MAP: Readonly<Record<BadgeVariant, ColorMapping>> = {
  default: { variant: "default", color: "primary" },
  secondary: { variant: "default", color: "neutral" },
  outline: { variant: "outline", color: "neutral" },
  info: { variant: "default", color: "blue" },
  success: { variant: "default", color: "green" },
  warning: { variant: "default", color: "yellow" },
  error: { variant: "default", color: "red" },
  destructive: { variant: "default", color: "red" },
  ghost: { variant: "ghost", color: "neutral" },
};

type InkadeBadgeDataSize = "sm" | "default" | "lg";

/** Maps Inkade badge sizes onto Control UI sizes; heights and font sizes live in control-ui-base.css via data-inkade-size. */
const SIZE_MAP: Readonly<Record<BadgeSize, { readonly cuSize: CuBadgeSize; readonly dataSize: InkadeBadgeDataSize }>> = {
  xs: { cuSize: "sm", dataSize: "sm" },
  default: { cuSize: "md", dataSize: "default" },
  sm: { cuSize: "sm", dataSize: "sm" },
  md: { cuSize: "md", dataSize: "lg" },
  lg: { cuSize: "md", dataSize: "lg" },
};

export type BadgeProps = Omit<CuBadgeProps, "variant" | "size" | "color"> & {
  variant?: BadgeVariant | undefined;
  size?: BadgeSize | undefined;
  color?: CuBadgeColor | undefined;
};

export function Badge({
  className,
  variant,
  size,
  color,
  ...props
}: BadgeProps): React.ReactElement {
  const resolvedSize = size ?? "default";
  const mapping = VARIANT_MAP[variant ?? "default"];
  const sizeSpec = SIZE_MAP[resolvedSize];

  return (
    <CuBadge
      {...props}
      className={cn("gap-1", className)}
      color={color ?? mapping.color}
      data-inkade-size={sizeSpec.dataSize}
      size={sizeSpec.cuSize}
      variant={mapping.variant}
    />
  );
}
