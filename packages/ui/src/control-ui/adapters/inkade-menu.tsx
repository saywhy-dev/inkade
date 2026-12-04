"use client";

import { Menu as BaseMenu } from "@base-ui/react/menu";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  type DropdownMenuContentProps,
  type DropdownMenuItemProps,
  type DropdownMenuTriggerProps,
} from "@ctrl-ui/react/ui/dropdown-menu";
import type React from "react";
import { isValidElement } from "react";
import { cn } from "../../lib/utils.ts";

/** Suppresses Inkade's glide pill when it overlaps Control UI's own highlight. */
const GLIDE_SUPPRESS = "in-data-[glide-visible=true]:data-highlighted:bg-transparent";

export const Menu = DropdownMenu;

/**
 * Preserves caller-owned intrinsic trigger elements (`render={<button ... />}`)
 * without letting Control UI stamp default surface button styles or `inline-flex`
 * over visibility utilities (e.g. hover-only row actions).
 */
export function MenuTrigger<Payload = unknown>({
  size,
  iconOnly,
  variant,
  className,
  ...props
}: DropdownMenuTriggerProps<Payload>): React.ReactElement {
  if (
    props.render !== undefined &&
    isValidElement(props.render) &&
    typeof props.render.type === "string" &&
    size === undefined &&
    iconOnly === undefined &&
    variant === undefined
  ) {
    return (
      <BaseMenu.Trigger
        {...props}
        {...(className !== undefined ? { className } : {})}
        data-control-ui="dropdown-menu"
        data-slot="trigger"
      />
    );
  }
  return (
    <DropdownMenuTrigger
      {...props}
      {...(className !== undefined ? { className } : {})}
      {...(iconOnly !== undefined ? { iconOnly } : {})}
      {...(size !== undefined ? { size } : {})}
      {...(variant !== undefined ? { variant } : {})}
    />
  );
}
export const MenuGroup = DropdownMenuGroup;
export const MenuSeparator = DropdownMenuSeparator;
export const MenuShortcut = DropdownMenuShortcut;
export const MenuCheckboxItem = DropdownMenuCheckboxItem;
export const MenuRadioGroup = DropdownMenuRadioGroup;
export const MenuRadioItem = DropdownMenuRadioItem;
export const MenuSub = DropdownMenuSub;
export const MenuSubTrigger = DropdownMenuSubTrigger;
export const MenuSubPopup = DropdownMenuSubContent;

export type MenuPopupProps = DropdownMenuContentProps & {
  /** Accepted for Inkade API compatibility; Control UI positions from the trigger. */
  anchor?: unknown;
  portalProps?: unknown;
};

export function MenuPopup({
  className,
  side = "bottom",
  align = "center",
  sideOffset = 4,
  anchor: _anchor,
  portalProps: _portalProps,
  ...props
}: MenuPopupProps): React.ReactElement {
  return (
    <DropdownMenuContent
      {...props}
      align={align}
      className={cn("min-w-32", className)}
      side={side}
      sideOffset={sideOffset}
    />
  );
}

export type MenuItemProps = DropdownMenuItemProps & {
  inset?: boolean | undefined;
  variant?: "default" | "destructive" | undefined;
};

export function MenuItem({
  className,
  inset,
  variant = "default",
  tone,
  ...props
}: MenuItemProps): React.ReactElement {
  return (
    <DropdownMenuItem
      {...props}
      className={cn(GLIDE_SUPPRESS, className)}
      data-inset={inset ? "true" : undefined}
      tone={tone ?? (variant === "destructive" ? "danger" : "neutral")}
    />
  );
}

export function MenuGroupLabel({
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuLabel>): React.ReactElement {
  return <DropdownMenuLabel {...props} className={className} />;
}
