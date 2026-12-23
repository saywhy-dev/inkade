"use client";

import { ContextMenu as BaseContextMenu } from "@base-ui/react/context-menu";
import { mergeProps } from "@base-ui/react/merge-props";
import { popupItemFocusProps } from "@ctrl-ui/react/lib/popup-item-focus";
import { popupItemStructureClasses } from "@ctrl-ui/react/surface-variants";
import {
  ContextMenu as CuContextMenu,
  ContextMenuGroup as CuContextMenuGroup,
  ContextMenuItem as CuContextMenuItem,
  ContextMenuLabel as CuContextMenuLabel,
  ContextMenuRadioGroup as CuContextMenuRadioGroup,
  ContextMenuRadioItem as CuContextMenuRadioItem,
  ContextMenuSeparator as CuContextMenuSeparator,
  ContextMenuShortcut as CuContextMenuShortcut,
  ContextMenuSub as CuContextMenuSub,
  ContextMenuSubTrigger as CuContextMenuSubTrigger,
  ContextMenuTrigger as CuContextMenuTrigger,
  type ContextMenuContentProps,
  type ContextMenuItemProps as CuContextMenuItemProps,
} from "@ctrl-ui/react/ui/context-menu";
import { CheckIcon } from "../../icons/index.ts";
import type React from "react";
import { GLIDE_HIGHLIGHT_SUPPRESS_CLASS } from "../../lib/glide-highlight-constants.ts";
import {
  DEFAULT_COLLISION_PADDING,
  InkadeOverlayAnchorProvider,
  splitInkadePortalScopeAttrs,
  useRegisterOverlayTriggerRef,
} from "../../lib/overlay-scope-core.tsx";
import { useInkadePortalScope } from "../../lib/overlay-scope.tsx";
import { cn } from "../../lib/utils.ts";

export function ContextMenu(
  props: React.ComponentProps<typeof CuContextMenu>,
): React.ReactElement {
  return (
    <InkadeOverlayAnchorProvider>
      <CuContextMenu {...props} />
    </InkadeOverlayAnchorProvider>
  );
}

export function ContextMenuTrigger({
  ref,
  ...props
}: React.ComponentProps<typeof CuContextMenuTrigger> & {
  ref?: React.Ref<HTMLSpanElement> | undefined;
}): React.ReactElement {
  const triggerRef = useRegisterOverlayTriggerRef(ref);
  return <CuContextMenuTrigger {...props} ref={triggerRef} />;
}

export const ContextMenuGroup = CuContextMenuGroup;
export const ContextMenuSeparator = CuContextMenuSeparator;
export const ContextMenuShortcut = CuContextMenuShortcut;
export const ContextMenuRadioGroup = CuContextMenuRadioGroup;
export const ContextMenuRadioItem = CuContextMenuRadioItem;
export const ContextMenuSub = CuContextMenuSub;
export const ContextMenuSubTrigger = CuContextMenuSubTrigger;

export type ContextMenuCheckboxItemProps = React.ComponentProps<typeof BaseContextMenu.CheckboxItem>;

/**
 * Renders checked state indicator on the trailing right edge (`data-inkade-checkbox-align="end"`)
 * so leading icons align vertically with sibling `ContextMenuItem` entries.
 */
export function ContextMenuCheckboxItem({
  className,
  children,
  ...props
}: ContextMenuCheckboxItemProps): React.ReactElement {
  return (
    <BaseContextMenu.CheckboxItem
      data-control-family="popup"
      data-control-ui="context-menu"
      data-inkade-checkbox-align="end"
      data-popup-kind="context-menu"
      data-popup-part="item"
      data-slot="checkbox-item"
      {...mergeProps(
        popupItemFocusProps as BaseContextMenu.CheckboxItem.Props,
        props,
      )}
      className={cn(
        "group/cmi relative",
        popupItemStructureClasses,
        GLIDE_HIGHLIGHT_SUPPRESS_CLASS,
        className,
      )}
    >
      {children}
      <span
        aria-hidden="true"
        className="pointer-events-none ms-auto flex size-4 shrink-0 items-center justify-center"
      >
        <BaseContextMenu.CheckboxItemIndicator>
          <CheckIcon aria-hidden="true" className="size-3" />
        </BaseContextMenu.CheckboxItemIndicator>
      </span>
    </BaseContextMenu.CheckboxItem>
  );
}

function ContextMenuPopupSurface({
  className,
  side,
  sideOffset,
  align,
  alignOffset,
  collisionBoundary,
  collisionPadding = DEFAULT_COLLISION_PADDING,
  collisionAvoidance,
  popupSlot,
  style,
  children,
  ...props
}: ContextMenuContentProps & { readonly popupSlot: "content" | "sub-content" }): React.ReactElement {
  const { scopeAttrs, popupZStyle } = useInkadePortalScope();
  const { sepiaClassName, dataAttrs, portalProps } = splitInkadePortalScopeAttrs(scopeAttrs);

  return (
    <BaseContextMenu.Portal {...portalProps}>
      <BaseContextMenu.Positioner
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
        <BaseContextMenu.Popup
          data-control-family="popup"
          data-control-ui="context-menu"
          data-popup-kind="context-menu"
          data-popup-part="list-surface"
          data-slot={popupSlot}
          data-surface="floating"
          {...dataAttrs}
          {...props}
          className={cn(
            "min-w-[10rem]",
            popupSlot === "content" && "min-w-32",
            sepiaClassName,
            className,
          )}
          style={style}
        >
          {children}
        </BaseContextMenu.Popup>
      </BaseContextMenu.Positioner>
    </BaseContextMenu.Portal>
  );
}

export function ContextMenuPopup(props: ContextMenuContentProps): React.ReactElement {
  return <ContextMenuPopupSurface popupSlot="content" {...props} />;
}

export function ContextMenuSubPopup({
  side = "inline-end",
  align = "start",
  sideOffset = -4,
  alignOffset = -5,
  ...props
}: ContextMenuContentProps): React.ReactElement {
  return (
    <ContextMenuPopupSurface
      align={align}
      alignOffset={alignOffset}
      popupSlot="sub-content"
      side={side}
      sideOffset={sideOffset}
      {...props}
    />
  );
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
