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

/** Inkade's pre-Control-UI density ramp, kept so 96 call sites do not resize. */
const SIZE_MAP: Readonly<Record<BadgeSize, { readonly size: CuBadgeSize; readonly className: string }>> = {
  default: { size: "md", className: "h-5 min-w-5 px-1.5 text-[11px]" },
  sm: { size: "sm", className: "h-4.5 min-w-4.5 px-1.5 text-[11px]" },
  lg: { size: "md", className: "h-5.5 min-w-5.5 px-2 text-xs" },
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
  const mapping = VARIANT_MAP[variant ?? "default"];
  const sizing = SIZE_MAP[size ?? "default"];

  return (
    <CuBadge
      {...props}
      className={cn("gap-1", sizing.className, className)}
      color={color ?? mapping.color}
      size={sizing.size}
      variant={mapping.variant}
    />
  );
}
