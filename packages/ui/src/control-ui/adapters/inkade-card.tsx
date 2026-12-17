"use client";

import {
  Card as CuCard,
  CardAction as CuCardAction,
  CardContent as CuCardContent,
  CardDescription as CuCardDescription,
  CardFooter as CuCardFooter,
  CardHeader as CuCardHeader,
  CardTitle as CuCardTitle,
  type CardProps as CuCardProps,
} from "@ctrl-ui/react/ui/card";
import type React from "react";
import { cn } from "../../lib/utils.ts";

export type CardSurface = "standalone" | "embedded";

export type CardProps = Omit<CuCardProps, "variant"> & {
  elevation?: "flat" | "raised" | undefined;
  surface?: CardSurface | undefined;
  variant?: "default" | undefined;
};

export function Card({
  className,
  elevation = "flat",
  surface = "standalone",
  variant = "default",
  ...props
}: CardProps): React.ReactElement {
  return (
    <CuCard
      {...props}
      className={cn(
        elevation === "raised" && surface !== "embedded" && "shadow-[var(--shadow-card)]",
        surface === "embedded" &&
          "rounded-[var(--nest-radius,var(--radius-control))] border-0 bg-muted/35 shadow-none [--cui-card-gap:calc(var(--spacing)*3)] [--cui-card-padding-block:calc(var(--spacing)*3)] [--cui-card-padding-inline:calc(var(--spacing)*4)]",
        className,
      )}
      data-elevation={elevation}
      data-inkade-surface={surface}
      variant={variant}
    />
  );
}

export const CardHeader = CuCardHeader;
export const CardTitle = CuCardTitle;
export const CardDescription = CuCardDescription;
export const CardFooter = CuCardFooter;
export const CardAction = CuCardAction;

/** Inkade calls this `CardPanel`; Control UI calls it `CardContent`. */
export const CardPanel = CuCardContent;
export const CardContent = CuCardContent;
