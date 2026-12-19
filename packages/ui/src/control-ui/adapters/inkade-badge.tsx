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

export type BadgeSize = "default" | "sm" | "lg";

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

/** Maps Inkade badge sizes onto Control UI sizes; heights and font sizes live in control-ui-base.css via data-inkade-size. */
const SIZE_MAP: Readonly<Record<BadgeSize, CuBadgeSize>> = {
  default: "md",
  sm: "sm",
  lg: "md",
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

  return (
    <CuBadge
      {...props}
      className={cn("gap-1", className)}
      color={color ?? mapping.color}
      data-inkade-size={resolvedSize}
      size={SIZE_MAP[resolvedSize]}
      variant={mapping.variant}
    />
  );
}
