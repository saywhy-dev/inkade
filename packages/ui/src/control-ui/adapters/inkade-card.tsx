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

export type CardProps = Omit<CuCardProps, "variant"> & {
  elevation?: "flat" | "raised" | undefined;
  variant?: "default" | undefined;
};

export function Card({
  className,
  elevation = "flat",
  variant = "default",
  ...props
}: CardProps): React.ReactElement {
  return (
    <CuCard
      {...props}
      className={cn(elevation === "raised" && "shadow-[var(--shadow-card)]", className)}
      data-elevation={elevation}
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
