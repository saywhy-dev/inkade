"use client";

import { Drawer as DrawerPrimitive } from "@base-ui/react/drawer";
import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { CloseIcon } from "@solar-icons/react/linear/close";
import type React from "react";
import { createContext, useContext } from "react";
import { cn } from "../lib/utils.ts";
import { Button } from "../control-ui/adapters/inkade-button.tsx";
import { ScrollArea } from "./scroll-area.tsx";

export type DrawerSide = "right" | "left" | "top" | "bottom";
export type DrawerPosition = DrawerSide;
export type DrawerSurface = "popover" | "card" | "background" | "sidebar";
export type DrawerVariant = "default" | "straight" | "inset";

const SURFACE_CLASS_MAP: Record<DrawerSurface, string> = {
  popover:
    "bg-popover text-popover-foreground after:bg-popover data-nested-drawer-open:bg-[color-mix(in_srgb,var(--popover),var(--color-black)_calc(2%*(var(--nested-drawers)-var(--stack-progress))))] dark:data-nested-drawer-open:bg-[color-mix(in_srgb,var(--popover),var(--color-black)_calc(6%*(var(--nested-drawers)-var(--stack-progress))))]",
  card:
    "bg-card text-card-foreground after:bg-card data-nested-drawer-open:bg-[color-mix(in_srgb,var(--card),var(--color-black)_calc(2%*(var(--nested-drawers)-var(--stack-progress))))] dark:data-nested-drawer-open:bg-[color-mix(in_srgb,var(--card),var(--color-black)_calc(6%*(var(--nested-drawers)-var(--stack-progress))))]",
  background:
    "bg-background text-foreground after:bg-background data-nested-drawer-open:bg-[color-mix(in_srgb,var(--background),var(--color-black)_calc(2%*(var(--nested-drawers)-var(--stack-progress))))] dark:data-nested-drawer-open:bg-[color-mix(in_srgb,var(--background),var(--color-black)_calc(6%*(var(--nested-drawers)-var(--stack-progress))))]",
  sidebar:
    "bg-sidebar text-sidebar-foreground after:bg-sidebar data-nested-drawer-open:bg-[color-mix(in_srgb,var(--sidebar),var(--color-black)_calc(2%*(var(--nested-drawers)-var(--stack-progress))))] dark:data-nested-drawer-open:bg-[color-mix(in_srgb,var(--sidebar),var(--color-black)_calc(6%*(var(--nested-drawers)-var(--stack-progress))))]",
};

const DrawerContext: React.Context<{ side: DrawerSide; surface: DrawerSurface }> =
  createContext<{ side: DrawerSide; surface: DrawerSurface }>({
    side: "bottom",
    surface: "popover",
  });

const directionMap: Record<
  DrawerSide,
  DrawerPrimitive.Root.Props["swipeDirection"]
> = {
  bottom: "down",
  left: "left",
  right: "right",
  top: "up",
};

export const DrawerCreateHandle: typeof DrawerPrimitive.createHandle =
  DrawerPrimitive.createHandle;

export function Drawer({
  swipeDirection,
  side,
  position = "bottom",
  surface = "popover",
  ...props
}: DrawerPrimitive.Root.Props & {
  side?: DrawerSide;
  position?: DrawerPosition;
  surface?: DrawerSurface;
}): React.ReactElement {
  const resolvedSide = side ?? position;
  return (
    <DrawerContext.Provider value={{ side: resolvedSide, surface }}>
      <DrawerPrimitive.Root
        swipeDirection={swipeDirection ?? directionMap[resolvedSide]}
        {...props}
      />
    </DrawerContext.Provider>
  );
}

export const DrawerPortal: typeof DrawerPrimitive.Portal =
  DrawerPrimitive.Portal;

export function DrawerSwipeArea({
  className,
  side: sideProp,
  position: positionProp,
  ...props
}: DrawerPrimitive.SwipeArea.Props & {
  side?: DrawerSide;
  position?: DrawerPosition;
}): React.ReactElement {
  const { side: contextSide } = useContext(DrawerContext);
  const resolvedSide = sideProp ?? positionProp ?? contextSide;

  return (
    <DrawerPrimitive.SwipeArea
      className={cn(
        "fixed z-50 touch-none",
        resolvedSide === "bottom" && "inset-x-0 bottom-0 h-8",
        resolvedSide === "top" && "inset-x-0 top-0 h-8",
        resolvedSide === "left" && "inset-y-0 left-0 w-8",
        resolvedSide === "right" && "inset-y-0 right-0 w-8",
        className,
      )}
      data-side={resolvedSide}
      data-slot="drawer-swipe-area"
      {...props}
    />
  );
}

export function DrawerBackdrop({
  className,
  ...props
}: DrawerPrimitive.Backdrop.Props): React.ReactElement {
  return (
    <DrawerPrimitive.Backdrop
      className={cn(
        "fixed inset-0 z-50 bg-black/48 opacity-[calc(1-var(--drawer-swipe-progress,0))] backdrop-blur-sm transition-opacity duration-[var(--duration-fast)] ease-[var(--ease-out-strong)] data-ending-style:pointer-events-none data-ending-style:opacity-0 data-ending-style:backdrop-blur-none data-starting-style:opacity-0 data-ending-style:duration-[var(--duration-quick)] data-swiping:duration-0 supports-[-webkit-touch-callout:none]:absolute",
        className,
      )}
      data-slot="drawer-backdrop"
      {...props}
    />
  );
}

export function DrawerViewport({
  className,
  side: sideProp,
  position: positionProp,
  variant = "default",
  ...props
}: DrawerPrimitive.Viewport.Props & {
  side?: DrawerSide;
  position?: DrawerPosition;
  variant?: DrawerVariant;
}): React.ReactElement {
  const { side: contextSide } = useContext(DrawerContext);
  const resolvedSide = sideProp ?? positionProp ?? contextSide;

  return (
    <DrawerPrimitive.Viewport
      className={cn(
        "fixed inset-0 z-50 [--bleed:--spacing(12)] [--inset:0px]",
        "touch-none",
        resolvedSide === "bottom" &&
          "grid grid-rows-[1fr_auto] pt-[max(--spacing(2),env(safe-area-inset-top,0px))]",
        resolvedSide === "top" && "grid grid-rows-[auto_1fr] pb-12",
        resolvedSide === "left" && "flex justify-start",
        resolvedSide === "right" && "flex justify-end",
        variant === "inset" && "px-(--inset) sm:[--inset:--spacing(4)]",
        variant === "inset" && resolvedSide !== "bottom" && "pt-(--inset)",
        variant === "inset" && resolvedSide !== "top" && "pb-(--inset)",
        className,
      )}
      data-side={resolvedSide}
      data-slot="drawer-viewport"
      data-variant={variant}
      {...props}
    />
  );
}

export function DrawerPopup({
  className,
  children,
  showCloseButton = false,
  side: sideProp,
  position: positionProp,
  surface: surfaceProp,
  variant = "default",
  showBar = false,
  closeProps,
  portalProps,
  ...props
}: DrawerPrimitive.Popup.Props & {
  showCloseButton?: boolean;
  side?: DrawerSide;
  position?: DrawerPosition;
  surface?: DrawerSurface;
  variant?: DrawerVariant;
  showBar?: boolean;
  closeProps?: DrawerPrimitive.Close.Props;
  portalProps?: DrawerPrimitive.Portal.Props;
}): React.ReactElement {
  const { side: contextSide, surface: contextSurface } = useContext(DrawerContext);
  const resolvedSide = sideProp ?? positionProp ?? contextSide;
  const resolvedSurface = surfaceProp ?? contextSurface;

  const popup = (
    <DrawerPortal {...portalProps}>
      <DrawerBackdrop />
      <DrawerViewport side={resolvedSide} variant={variant}>
        <DrawerPrimitive.Popup
          className={cn(
            "relative flex max-h-full min-h-0 w-full min-w-0 flex-col shadow-[var(--inkade-shadow-overlay)] outline-none transition-[transform,box-shadow,height,background-color] duration-450 ease-[cubic-bezier(0.32,0.72,0,1)] will-change-transform [--peek:calc(--spacing(6)-1px)] [--scale-base:calc(max(0,1-(var(--nested-drawers)*var(--stack-step))))] [--scale:clamp(0,calc(var(--scale-base)+(var(--stack-step)*var(--stack-progress))),1)] [--shrink:calc(1-var(--scale))] [--stack-peek-offset:max(0px,calc((var(--nested-drawers)-var(--stack-progress))*var(--peek)))] [--stack-progress:clamp(0,var(--drawer-swipe-progress),1)] [--stack-step:0.05] after:pointer-events-none after:absolute data-swiping:select-none data-nested-drawer-open:overflow-hidden data-ending-style:shadow-transparent data-starting-style:shadow-transparent data-ending-style:duration-[calc(var(--drawer-swipe-strength)*var(--duration-slow))] [&>form]:flex [&>form]:min-h-0 [&>form]:flex-1 [&>form]:flex-col",
            SURFACE_CLASS_MAP[resolvedSurface],
            "touch-none",
            resolvedSide === "bottom" &&
              "z-1 transform-[translateY(calc(var(--keyboard-snap-offset)+var(--drawer-swipe-movement-y)))] data-ending-style:transform-[translateY(calc(100%+env(safe-area-inset-bottom,0px)+var(--inset)))] data-starting-style:transform-[translateY(calc(100%+env(safe-area-inset-bottom,0px)+var(--inset)))] row-start-2 -mb-[max(0px,calc(var(--keyboard-snap-offset)+clamp(0,1,var(--keyboard-snap-offset)/1px)*var(--drawer-swipe-movement-y,0px)))] border-t pb-[max(0px,calc(max(env(safe-area-inset-bottom,0px),var(--drawer-keyboard-inset,0px))+var(--keyboard-snap-offset)+clamp(0,1,var(--keyboard-snap-offset)/1px)*var(--drawer-swipe-movement-y,0px)))] not-data-starting-style:not-data-ending-style:transition-[transform,box-shadow,height,background-color,margin,padding] [--keyboard-snap-offset:max(0px,calc(var(--drawer-snap-point-offset,0px)-var(--drawer-keyboard-inset,0px)))] after:inset-x-0 after:top-full after:h-(--bleed) has-data-[slot=drawer-bar]:pt-2 data-ending-style:mb-0 data-starting-style:mb-0 data-ending-style:pb-0 data-starting-style:pb-0",
            resolvedSide === "top" &&
              "data-starting-style:transform-[translateY(calc(-100%-var(--inset)))] data-ending-style:transform-[translateY(calc(-100%-var(--inset)))] transform-[translateY(var(--drawer-swipe-movement-y))] border-b after:inset-x-0 after:bottom-full after:h-(--bleed) has-data-[slot=drawer-bar]:pb-2",
            resolvedSide === "left" &&
              "data-starting-style:transform-[translateX(calc(-100%-var(--inset)))] data-ending-style:transform-[translateX(calc(-100%-var(--inset)))] transform-[translateX(var(--drawer-swipe-movement-x))] w-[calc(100%-(--spacing(12)))] max-w-md border-e after:inset-y-0 after:end-full after:w-(--bleed) has-data-[slot=drawer-bar]:pe-2",
            resolvedSide === "right" &&
              "transform-[translateX(var(--drawer-swipe-movement-x))] data-ending-style:transform-[translateX(calc(100%+var(--inset)))] data-starting-style:transform-[translateX(calc(100%+var(--inset)))] col-start-2 w-[calc(100%-(--spacing(12)))] max-w-md border-s after:inset-y-0 after:start-full after:w-(--bleed) has-data-[slot=drawer-bar]:ps-2",
            variant !== "straight" &&
              cn(
                resolvedSide === "bottom" && "rounded-t-xl",
                resolvedSide === "top" &&
                  "rounded-b-xl **:data-[slot=drawer-footer]:rounded-b-[calc(var(--radius-xl)-1px)]",
                resolvedSide === "left" &&
                  "rounded-e-xl **:data-[slot=drawer-footer]:rounded-ee-[calc(var(--radius-xl)-1px)]",
                resolvedSide === "right" &&
                  "rounded-s-xl **:data-[slot=drawer-footer]:rounded-es-[calc(var(--radius-xl)-1px)]",
              ),
            variant === "inset" &&
              "sm:rounded-xl sm:border sm:border-[var(--border-overlay)] sm:after:bg-transparent sm:**:data-[slot=drawer-footer]:rounded-b-[calc(var(--radius-xl)-1px)]",
            variant === "straight" && "[--stack-step:0]",
            (resolvedSide === "bottom" || resolvedSide === "top") &&
              "h-(--drawer-height,auto) [--height:max(0px,calc(var(--drawer-frontmost-height,var(--drawer-height))))] data-nested-drawer-open:h-(--height)",
            resolvedSide === "bottom" &&
              "data-nested-drawer-open:transform-[translateY(calc(var(--drawer-swipe-movement-y)-var(--stack-peek-offset)-(var(--shrink)*var(--height))))_scale(var(--scale))] origin-[50%_calc(100%-var(--inset))]",
            resolvedSide === "top" &&
              "data-nested-drawer-open:transform-[translateY(calc(var(--drawer-swipe-movement-y)+var(--stack-peek-offset)+(var(--shrink)*var(--height))))_scale(var(--scale))] origin-[50%_var(--inset)]",
            resolvedSide === "left" &&
              "data-nested-drawer-open:transform-[translateX(calc(var(--drawer-swipe-movement-x)+var(--stack-peek-offset)))_scale(var(--scale))] origin-right",
            resolvedSide === "right" &&
              "data-nested-drawer-open:transform-[translateX(calc(var(--drawer-swipe-movement-x)-var(--stack-peek-offset)))_scale(var(--scale))] origin-left",
            className,
          )}
          data-side={resolvedSide}
          data-slot="drawer-popup"
          data-surface={resolvedSurface}
          data-variant={variant}
          {...props}
        >
          {children}
          {showCloseButton && (
            <DrawerPrimitive.Close
              aria-label="Close"
              className="absolute end-3.5 top-3.5 z-1"
              render={<Button size="icon-sm" variant="ghost" />}
              {...closeProps}
            >
              <CloseIcon />
            </DrawerPrimitive.Close>
          )}
          {showBar && <DrawerBar />}
        </DrawerPrimitive.Popup>
      </DrawerViewport>
    </DrawerPortal>
  );

  return resolvedSide === "bottom" ? (
    <DrawerPrimitive.VirtualKeyboardProvider>
      {popup}
    </DrawerPrimitive.VirtualKeyboardProvider>
  ) : (
    popup
  );
}

export function DrawerHeader({
  className,
  allowSelection = false,
  render,
  ...props
}: useRender.ComponentProps<"div"> & {
  allowSelection?: boolean;
}): React.ReactElement {
  const defaultProps = {
    className: cn(
      "flex flex-col gap-2 p-6 in-[[data-slot=drawer-popup]:has([data-slot=drawer-panel])]:pb-3 max-sm:pb-4",
      !allowSelection && "cursor-default",
      className,
    ),
    "data-slot": "drawer-header",
  };

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render: allowSelection ? <DrawerContent render={render} /> : render,
  });
}

export function DrawerFooter({
  className,
  variant = "default",
  allowSelection = true,
  render,
  ...props
}: useRender.ComponentProps<"div"> & {
  variant?: "default" | "bare";
  allowSelection?: boolean;
}): React.ReactElement {
  const defaultProps = {
    className: cn(
      "flex flex-col-reverse gap-2 px-6 pb-(--safe-area-inset-bottom,0px) sm:flex-row sm:justify-end",
      !allowSelection && "cursor-default",
      variant === "default" &&
        "border-t bg-muted/72 pt-4 pb-[calc(env(safe-area-inset-bottom,0px)+--spacing(4))]",
      variant === "bare" &&
        "in-[[data-slot=drawer-popup]:has([data-slot=drawer-panel])]:pt-3 pt-4 pb-[calc(env(safe-area-inset-bottom,0px)+--spacing(6))]",
      className,
    ),
    "data-slot": "drawer-footer",
  };

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render: allowSelection ? <DrawerContent render={render} /> : render,
  });
}

export function DrawerTitle({
  className,
  ...props
}: DrawerPrimitive.Title.Props): React.ReactElement {
  return (
    <DrawerPrimitive.Title
      className={cn("font-bold font-heading text-xl leading-none", className)}
      data-slot="drawer-title"
      {...props}
    />
  );
}

export function DrawerDescription({
  className,
  ...props
}: DrawerPrimitive.Description.Props): React.ReactElement {
  return (
    <DrawerPrimitive.Description
      className={cn("text-muted-foreground text-sm", className)}
      data-slot="drawer-description"
      {...props}
    />
  );
}

export function DrawerPanel({
  className,
  scrollFade = true,
  scrollable = true,
  allowSelection = true,
  render,
  ...props
}: useRender.ComponentProps<"div"> & {
  scrollFade?: boolean;
  scrollable?: boolean;
  allowSelection?: boolean;
}): React.ReactElement {
  const defaultProps = {
    className: cn(
      "p-6 in-[[data-slot=drawer-popup]:has([data-slot=drawer-header]:not(.sr-only))]:pt-1 in-[[data-slot=drawer-popup]:has([data-slot=drawer-footer]:not(.border-t))]:pb-1",
      !allowSelection && "cursor-default",
      className,
    ),
    "data-slot": "drawer-panel",
  };

  const content = useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render: allowSelection ? <DrawerContent render={render} /> : render,
  });

  if (scrollable) {
    // The popup reserves keyboard space; extra viewport padding would overflow the panel.
    return (
      <ScrollArea
        className="min-h-0 flex-1 touch-auto *:data-[slot=scroll-area-viewport]:pb-0!"
        overscrollContain
        scrollFade={scrollFade}
      >
        {content}
      </ScrollArea>
    );
  }

  return content;
}

export function DrawerBar({
  className,
  side: sideProp,
  position: positionProp,
  render,
  ...props
}: useRender.ComponentProps<"div"> & {
  side?: DrawerSide;
  position?: DrawerPosition;
}): React.ReactElement {
  const { side: contextSide } = useContext(DrawerContext);
  const resolvedSide = sideProp ?? positionProp ?? contextSide;
  const horizontal = resolvedSide === "left" || resolvedSide === "right";
  const defaultProps = {
    "aria-hidden": true as const,
    className: cn(
      "absolute flex touch-none items-center justify-center p-3 before:rounded-full before:bg-input",
      horizontal
        ? "inset-y-0 before:h-12 before:w-1"
        : "inset-x-0 before:h-1 before:w-12",
      resolvedSide === "top" && "bottom-0",
      resolvedSide === "bottom" && "top-0",
      resolvedSide === "left" && "right-0",
      resolvedSide === "right" && "left-0",
      className,
    ),
    "data-side": resolvedSide,
    "data-slot": "drawer-bar",
  };

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render,
  });
}

export const DrawerContent: typeof DrawerPrimitive.Content =
  DrawerPrimitive.Content;

export { DrawerPrimitive };
