"use client";

import {
  Empty as CuEmpty,
  EmptyContent as CuEmptyContent,
  EmptyDescription as CuEmptyDescription,
  EmptyHeader as CuEmptyHeader,
  EmptyMedia as CuEmptyMedia,
  EmptyTitle as CuEmptyTitle,
  type EmptyProps as CuEmptyProps,
} from "@ctrl-ui/react/ui/empty";
import type React from "react";
import { cn } from "../../lib/utils.ts";

export type EmptyDensity = "default" | "compact";
export type EmptySurface = "default" | "dashed";

export type EmptyProps = React.ComponentProps<"div"> & {
  readonly density?: EmptyDensity | undefined;
  readonly surface?: EmptySurface | undefined;
};

/** Inkade's density ramp rides on Control UI's Empty shell. */
export function Empty({
  className,
  density = "default",
  surface = "default",
  ...props
}: EmptyProps): React.ReactElement {
  return (
    <CuEmpty
      {...(props as CuEmptyProps)}
      className={cn(
        surface === "dashed"
          ? cn(
              "rounded-xl border border-dashed border-border/80 bg-card/30",
              density === "compact" ? "gap-2 px-4 py-6" : "gap-6 px-6 py-10 md:py-16",
            )
          : density === "compact"
            ? "gap-2 px-4 py-6"
            : "gap-6 px-6 py-12 md:py-20",
        className,
      )}
      data-density={density}
      data-surface={surface}
    />
  );
}

export function EmptyMedia({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<"div"> & { variant?: "default" | "icon" | undefined }): React.ReactElement {
  return (
    <CuEmptyMedia
      {...(props as React.ComponentProps<typeof CuEmptyMedia>)}
      className={cn(
        variant === "icon" &&
          "size-9 rounded-[var(--radius-control)] border bg-card text-foreground shadow-[var(--shadow-control)] [&_svg:not([class*='size-'])]:size-4.5",
        className,
      )}
      data-variant={variant}
    />
  );
}

export const EmptyHeader = CuEmptyHeader;
export const EmptyTitle = CuEmptyTitle;
export const EmptyDescription = CuEmptyDescription;
export const EmptyContent = CuEmptyContent;
