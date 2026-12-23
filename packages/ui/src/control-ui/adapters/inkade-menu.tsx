"use client";

import { Menu as BaseMenu } from "@base-ui/react/menu";
import { mergeProps } from "@base-ui/react/merge-props";
import { popupItemFocusProps } from "@ctrl-ui/react/lib/popup-item-focus";
import { popupItemStructureClasses } from "@ctrl-ui/react/surface-variants";
import {
  DropdownMenu,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  type DropdownMenuContentProps,
  type DropdownMenuItemProps,
  type DropdownMenuTriggerProps,
} from "@ctrl-ui/react/ui/dropdown-menu";
import { CheckIcon } from "../../icons/index.ts";
import React, { isValidElement } from "react";
import { GLIDE_HIGHLIGHT_SUPPRESS_CLASS } from "../../lib/glide-highlight-constants.ts";
import {
  DEFAULT_COLLISION_PADDING,
  InkadeOverlayAnchorProvider,
  splitInkadePortalScopeAttrs,
  useRegisterOverlayTriggerRef,
} from "../../lib/overlay-scope-core.tsx";
import { useInkadePortalScope } from "../../lib/overlay-scope.tsx";
import { cn } from "../../lib/utils.ts";

export function Menu(props: React.ComponentProps<typeof DropdownMenu>): React.ReactElement {
  return (
    <InkadeOverlayAnchorProvider>
      <DropdownMenu {...props} />
    </InkadeOverlayAnchorProvider>
  );
}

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
  ref,
  ...props
}: DropdownMenuTriggerProps<Payload> & {
  ref?: React.Ref<HTMLButtonElement> | undefined;
}): React.ReactElement {
  const triggerRef = useRegisterOverlayTriggerRef(ref);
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
        ref={triggerRef}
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
      ref={triggerRef}
    />
  );
}
export const MenuGroup = DropdownMenuGroup;
export const MenuSeparator = DropdownMenuSeparator;
export const MenuShortcut = DropdownMenuShortcut;
export const MenuRadioGroup = DropdownMenuRadioGroup;
export const MenuRadioItem = DropdownMenuRadioItem;
export const MenuSub = DropdownMenuSub;
export const MenuSubTrigger = DropdownMenuSubTrigger;

export type MenuCheckboxItemProps = React.ComponentProps<typeof BaseMenu.CheckboxItem>;

/**
 * Renders checked state indicator on the trailing right edge (`data-inkade-checkbox-align="end"`)
 * so leading icons align vertically with sibling `MenuItem` entries.
 */
export function MenuCheckboxItem({
  className,
  children,
  ...props
}: MenuCheckboxItemProps): React.ReactElement {
  return (
    <BaseMenu.CheckboxItem
      data-control-family="popup"
      data-control-ui="dropdown-menu"
      data-inkade-checkbox-align="end"
      data-popup-part="item"
      data-slot="checkbox-item"
      {...mergeProps(
        popupItemFocusProps as BaseMenu.CheckboxItem.Props,
        props,
      )}
      className={cn(
        "relative",
        popupItemStructureClasses,
        GLIDE_HIGHLIGHT_SUPPRESS_CLASS,
        className,
      )}
    >
      {children}
      <BaseMenu.CheckboxItemIndicator
        aria-hidden="true"
        className="pointer-events-none ms-auto flex size-4 shrink-0 items-center justify-center"
      >
        <CheckIcon aria-hidden="true" className="size-3" />
      </BaseMenu.CheckboxItemIndicator>
    </BaseMenu.CheckboxItem>
  );
}

export type MenuPopupProps = DropdownMenuContentProps;

function MenuPopupSurface({
  className,
  side = "bottom",
  align = "start",
  sideOffset = 6,
  alignOffset,
  collisionBoundary,
  collisionPadding = DEFAULT_COLLISION_PADDING,
  collisionAvoidance,
  popupSlot,
  style,
  children,
  ...props
}: MenuPopupProps & { readonly popupSlot: "content" | "sub-content" }): React.ReactElement {
  const { scopeAttrs, popupZStyle } = useInkadePortalScope();
  const { sepiaClassName, dataAttrs, portalProps } = splitInkadePortalScopeAttrs(scopeAttrs);

  return (
    <BaseMenu.Portal {...portalProps}>
      <BaseMenu.Positioner
        {...dataAttrs}
        align={align}
        alignOffset={alignOffset}
        className="z-(--z-popup)"
        collisionAvoidance={collisionAvoidance}
        collisionBoundary={collisionBoundary}
        collisionPadding={collisionPadding}
        side={side}
        sideOffset={sideOffset}
        style={popupZStyle}
      >
        <BaseMenu.Popup
          data-control-family="popup"
          data-control-ui="dropdown-menu"
          data-popup-kind="menu"
          data-popup-part="list-surface"
          data-slot={popupSlot}
          data-surface="floating"
          {...dataAttrs}
          {...props}
          className={cn(
            "min-w-32",
            popupSlot === "content" && "min-w-[max(11rem,var(--anchor-width))]",
            sepiaClassName,
            className,
          )}
          style={style}
        >
          {children}
        </BaseMenu.Popup>
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}

export function MenuPopup({
  side = "bottom",
  align = "start",
  sideOffset = 6,
  ...props
}: MenuPopupProps): React.ReactElement {
  return (
    <MenuPopupSurface
      align={align}
      popupSlot="content"
      side={side}
      sideOffset={sideOffset}
      {...props}
    />
  );
}

export function MenuSubPopup({
  side = "inline-end",
  align = "start",
  sideOffset = 0,
  alignOffset = -3,
  ...props
}: MenuPopupProps): React.ReactElement {
  return (
    <MenuPopupSurface
      align={align}
      alignOffset={alignOffset}
      popupSlot="sub-content"
      side={side}
      sideOffset={sideOffset}
      {...props}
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
      className={cn(GLIDE_HIGHLIGHT_SUPPRESS_CLASS, className)}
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
