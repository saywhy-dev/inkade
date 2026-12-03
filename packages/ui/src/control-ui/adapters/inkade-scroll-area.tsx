"use client";

import {
  ScrollArea as CuScrollArea,
  type ScrollAreaProps as CuScrollAreaProps,
} from "@ctrl-ui/react/ui/scroll-area";
import type React from "react";
import { cn } from "../../lib/utils.ts";

export type OpticalFadeTone = "background" | "sidebar" | "card" | "popover";

const OPTICAL_FADE_RANGE_PX = 24;

/** Kept for API stability; Control UI's edge blur replaces the custom fade overlays. */
export function computeOpticalFadeOpacities(metrics: {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}): { readonly top: number; readonly bottom: number } {
  const maxScroll = Math.max(0, metrics.scrollHeight - metrics.clientHeight);
  if (maxScroll <= 1) {
    return { top: 0, bottom: 0 };
  }
  const top = Math.min(1, Math.max(0, metrics.scrollTop / OPTICAL_FADE_RANGE_PX));
  const bottomRemaining = maxScroll - metrics.scrollTop;
  const bottom = Math.min(1, Math.max(0, bottomRemaining / OPTICAL_FADE_RANGE_PX));
  return { top, bottom };
}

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
  "mask" | "viewportRef" | "viewportClassName" | "contentClassName" | "scrollbarGutter"
> & {
  scrollFade?: boolean | undefined;
  opticalFade?: boolean | undefined;
  opticalFadeTone?: OpticalFadeTone | undefined;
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
  return (
    <CuScrollArea
      {...(props)}
      blur={opticalFade}
      className={cn("relative size-full min-h-0", className)}
      contentClassName={cn(fill && "size-full", contentClassName)}
      mask={scrollFade || opticalFade}
      {...(typeof scrollbarGutter === "boolean"
        ? { scrollbarGutter: scrollbarGutter ? ("stable" as const) : ("auto" as const) }
        : scrollbarGutter
          ? { scrollbarGutter }
          : {})}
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
