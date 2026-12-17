"use client";

import {
  ScrollArea as CuScrollArea,
  type ScrollAreaProps as CuScrollAreaProps,
} from "@ctrl-ui/react/ui/scroll-area";
import type React from "react";
import { cn } from "../../lib/utils.ts";

const SCROLL_AREA_VIEWPORT_SELECTOR =
  '[data-control-ui="scroll-area"][data-slot="viewport"]';

/** True for a Control UI ScrollArea viewport node. */
export function isScrollAreaViewport(el: Element | null): boolean {
  return Boolean(
    el &&
      el.getAttribute("data-control-ui") === "scroll-area" &&
      el.getAttribute("data-slot") === "viewport",
  );
}

export function findClosestScrollAreaViewport(el: Element | null): HTMLElement | null {
  const viewport = el?.closest(SCROLL_AREA_VIEWPORT_SELECTOR) ?? null;
  return viewport instanceof HTMLElement ? viewport : null;
}

export type ScrollAreaProps = Omit<
  CuScrollAreaProps,
  "mask" | "viewportRef" | "viewportClassName" | "contentClassName" | "scrollbarGutter" | "lockAxis"
> & {
  lockAxis?: CuScrollAreaProps["lockAxis"] | undefined;
  scrollFade?: boolean | undefined;
  opticalFade?: boolean | undefined;
  fill?: boolean | undefined;
  overscrollContain?: boolean | undefined;
  onViewportScroll?: React.UIEventHandler<HTMLDivElement> | undefined;
  viewportClassName?: string | undefined;
  contentClassName?: string | undefined;
  viewportRef?: React.Ref<HTMLDivElement> | undefined;
  scrollbarGutter?: boolean | "auto" | "stable" | undefined;
};

export function ScrollArea({
  className,
  children,
  lockAxis,
  scrollFade = false,
  opticalFade = false,
  fill = false,
  overscrollContain = false,
  onViewportScroll,
  viewportClassName,
  contentClassName,
  viewportRef,
  scrollbarGutter,
  ...props
}: ScrollAreaProps): React.ReactElement {
  const resolvedScrollbarGutter =
    typeof scrollbarGutter === "boolean"
      ? scrollbarGutter
        ? ("stable" as const)
        : ("auto" as const)
      : scrollbarGutter ?? (lockAxis === "x" ? ("stable" as const) : undefined);

  return (
    <CuScrollArea
      {...(props)}
      {...(lockAxis ? { lockAxis } : {})}
      blur={false}
      className={cn("relative size-full min-h-0", className)}
      contentClassName={cn(fill && "size-full", contentClassName)}
      mask={scrollFade || opticalFade}
      {...(resolvedScrollbarGutter ? { scrollbarGutter: resolvedScrollbarGutter } : {})}
      viewportClassName={cn(
        overscrollContain && "overscroll-contain",
        viewportClassName,
      )}
      {...(onViewportScroll ? { viewportProps: { onScroll: onViewportScroll } } : {})}
      {...(viewportRef ? { viewportRef } : {})}
    >
      {children}
    </CuScrollArea>
  );
}
