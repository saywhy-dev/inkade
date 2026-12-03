"use client";

import {
  Drawer as CuDrawer,
  DrawerBody as CuDrawerBody,
  DrawerClose as CuDrawerClose,
  DrawerContent as CuDrawerContent,
  DrawerDescription as CuDrawerDescription,
  DrawerFooter as CuDrawerFooter,
  DrawerHeader as CuDrawerHeader,
  DrawerTitle as CuDrawerTitle,
  DrawerTrigger as CuDrawerTrigger,
  type DrawerContentProps as CuDrawerContentProps,
  type DrawerSide as CuDrawerSide,
} from "@ctrl-ui/react/ui/drawer";
import type React from "react";
import { cn } from "../../lib/utils.ts";

export type DrawerSide = CuDrawerSide;
export type DrawerPosition = DrawerSide;
export type DrawerSurface = "popover" | "card" | "background" | "sidebar";
export type DrawerVariant = "default" | "straight" | "inset";

export function Drawer({
  position,
  side,
  ...props
}: React.ComponentProps<typeof CuDrawer> & {
  position?: DrawerPosition | undefined;
  side?: DrawerSide | undefined;
}): React.ReactElement {
  const resolvedSide = side ?? position;
  return <CuDrawer {...props} {...(resolvedSide ? { side: resolvedSide } : {})} />;
}
export const DrawerTrigger = CuDrawerTrigger;
export const DrawerClose = CuDrawerClose;
export const DrawerHeader = CuDrawerHeader;
export const DrawerFooter = CuDrawerFooter;
export const DrawerTitle = CuDrawerTitle;
export const DrawerDescription = CuDrawerDescription;

export type DrawerPopupProps = Omit<CuDrawerContentProps, "side" | "surface" | "variant" | "style"> & {
  style?: React.CSSProperties | undefined;
  side?: DrawerSide | undefined;
  position?: DrawerPosition | undefined;
  surface?: DrawerSurface | undefined;
  variant?: DrawerVariant | undefined;
  showCloseButton?: boolean | undefined;
  showBar?: boolean | undefined;
  closeProps?: Record<string, unknown> | undefined;
  portalProps?: unknown;
};

/** Inkade calls this `DrawerPopup`; Control UI calls it `DrawerContent`. */
export function DrawerPopup({
  className,
  side,
  position,
  surface = "popover",
  variant = "default",
  showCloseButton: _showCloseButton,
  showBar: _showBar,
  closeProps: _closeProps,
  portalProps: _portalProps,
  ...props
}: DrawerPopupProps): React.ReactElement {
  return (
    <CuDrawerContent
      {...(props as CuDrawerContentProps)}
      className={className}
      side={side ?? position ?? "bottom"}
      surface={surface === "card" ? "card" : "background"}
      variant={variant === "inset" ? "floating" : "edge"}
    />
  );
}

export type DrawerPanelProps = React.ComponentProps<"div"> & {
  scrollable?: boolean | undefined;
  scrollFade?: boolean | undefined;
  allowSelection?: boolean | undefined;
  render?: unknown;
};

/** Inkade calls this `DrawerPanel`; Control UI calls it `DrawerBody`. */
export function DrawerPanel({
  className,
  scrollable: _scrollable,
  scrollFade: _scrollFade,
  allowSelection: _allowSelection,
  render: _render,
  ...props
}: DrawerPanelProps): React.ReactElement {
  return (
    <CuDrawerBody
      {...(props as React.ComponentProps<typeof CuDrawerBody>)}
      className={cn("min-h-0 flex-1", className)}
    />
  );
}

export function DrawerBar({ className, ...props }: React.ComponentProps<"div">): React.ReactElement {
  return <div aria-hidden="true" className={cn("mx-auto my-2 h-1 w-10 rounded-full bg-muted", className)} {...props} />;
}

export const DrawerContent = DrawerPopup;
