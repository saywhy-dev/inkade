"use client";

import {
  ContextMenu as CuContextMenu,
  ContextMenuCheckboxItem as CuContextMenuCheckboxItem,
  ContextMenuContent as CuContextMenuContent,
  ContextMenuGroup as CuContextMenuGroup,
  ContextMenuItem as CuContextMenuItem,
  ContextMenuLabel as CuContextMenuLabel,
  ContextMenuRadioGroup as CuContextMenuRadioGroup,
  ContextMenuRadioItem as CuContextMenuRadioItem,
  ContextMenuSeparator as CuContextMenuSeparator,
  ContextMenuShortcut as CuContextMenuShortcut,
  ContextMenuSub as CuContextMenuSub,
  ContextMenuSubContent as CuContextMenuSubContent,
  ContextMenuSubTrigger as CuContextMenuSubTrigger,
  ContextMenuTrigger as CuContextMenuTrigger,
  type ContextMenuContentProps,
  type ContextMenuItemProps as CuContextMenuItemProps,
} from "@ctrl-ui/react/ui/context-menu";
import type React from "react";
import { cn } from "../../lib/utils.ts";
import { GLIDE_HIGHLIGHT_SUPPRESS_CLASS } from "../../primitives/glide-highlight.tsx";

export const ContextMenu = CuContextMenu;
export const ContextMenuTrigger = CuContextMenuTrigger;
export const ContextMenuGroup = CuContextMenuGroup;
export const ContextMenuSeparator = CuContextMenuSeparator;
export const ContextMenuShortcut = CuContextMenuShortcut;
export const ContextMenuCheckboxItem = CuContextMenuCheckboxItem;
export const ContextMenuRadioGroup = CuContextMenuRadioGroup;
export const ContextMenuRadioItem = CuContextMenuRadioItem;
export const ContextMenuSub = CuContextMenuSub;
export const ContextMenuSubTrigger = CuContextMenuSubTrigger;
export const ContextMenuSubPopup = CuContextMenuSubContent;

export function ContextMenuPopup({
  className,
  ...props
}: ContextMenuContentProps): React.ReactElement {
  return <CuContextMenuContent {...props} className={cn("min-w-32", className)} />;
}

export type ContextMenuItemProps = CuContextMenuItemProps & {
  variant?: "default" | "destructive" | undefined;
};

export function ContextMenuItem({
  className,
  variant = "default",
  tone,
  ...props
}: ContextMenuItemProps): React.ReactElement {
  return (
    <CuContextMenuItem
      {...props}
      className={cn(GLIDE_HIGHLIGHT_SUPPRESS_CLASS, className)}
      tone={tone ?? (variant === "destructive" ? "danger" : "neutral")}
    />
  );
}

export function ContextMenuGroupLabel({
  className,
  ...props
}: React.ComponentProps<typeof CuContextMenuLabel>): React.ReactElement {
  return <CuContextMenuLabel {...props} className={className} />;
}
