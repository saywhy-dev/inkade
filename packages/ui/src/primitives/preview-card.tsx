"use client";

import { PreviewCard as PreviewCardPrimitive } from "@base-ui/react/preview-card";
import type React from "react";
import {
  DEFAULT_COLLISION_PADDING,
  InkadeOverlayAnchorProvider,
  splitInkadePortalScopeAttrs,
  useRegisterOverlayTriggerRef,
} from "../lib/overlay-scope-core.tsx";
import { useInkadePortalScope } from "../lib/overlay-scope.tsx";
import { cn } from "../lib/utils.ts";

export function PreviewCard(
  props: PreviewCardPrimitive.Root.Props,
): React.ReactElement {
  return (
    <InkadeOverlayAnchorProvider>
      <PreviewCardPrimitive.Root {...props} />
    </InkadeOverlayAnchorProvider>
  );
}

export function PreviewCardTrigger({
  ref,
  ...props
}: PreviewCardPrimitive.Trigger.Props & {
  ref?: React.Ref<HTMLAnchorElement> | undefined;
}): React.ReactElement {
  const triggerRef = useRegisterOverlayTriggerRef(ref);
  return (
    <PreviewCardPrimitive.Trigger
      data-slot="preview-card-trigger"
      ref={triggerRef}
      {...props}
    />
  );
}

export function PreviewCardPopup({
  className,
  children,
  side = "bottom",
  align = "center",
  sideOffset = 4,
  alignOffset,
  collisionPadding = DEFAULT_COLLISION_PADDING,
  collisionBoundary,
  collisionAvoidance,
  anchor,
  portalProps,
  style,
  ...props
}: PreviewCardPrimitive.Popup.Props & {
  side?: PreviewCardPrimitive.Positioner.Props["side"];
  align?: PreviewCardPrimitive.Positioner.Props["align"];
  sideOffset?: PreviewCardPrimitive.Positioner.Props["sideOffset"];
  alignOffset?: PreviewCardPrimitive.Positioner.Props["alignOffset"];
  collisionPadding?: PreviewCardPrimitive.Positioner.Props["collisionPadding"];
  collisionBoundary?: PreviewCardPrimitive.Positioner.Props["collisionBoundary"];
  collisionAvoidance?: PreviewCardPrimitive.Positioner.Props["collisionAvoidance"];
  anchor?: PreviewCardPrimitive.Positioner.Props["anchor"];
  portalProps?: PreviewCardPrimitive.Portal.Props;
}): React.ReactElement {
  const anchorEl = anchor && typeof anchor === "object" && "current" in anchor ? anchor.current : anchor;
  const { scopeAttrs, popupZStyle } = useInkadePortalScope({
    anchor: typeof Element !== "undefined" && anchorEl instanceof Element ? (anchorEl as HTMLElement) : null,
  });
  const { sepiaClassName, dataAttrs, portalProps: scopePortalProps } = splitInkadePortalScopeAttrs(scopeAttrs);
  const mergedPortalClassName = cn(scopePortalProps.className, portalProps?.className) || undefined;

  return (
    <PreviewCardPrimitive.Portal
      {...scopePortalProps}
      {...portalProps}
      {...(mergedPortalClassName ? { className: mergedPortalClassName } : {})}
    >
      <PreviewCardPrimitive.Positioner
        {...dataAttrs}
        align={align}
        alignOffset={alignOffset}
        anchor={anchor}
        className="z-[var(--z-popup)]"
        collisionAvoidance={collisionAvoidance}
        collisionBoundary={collisionBoundary}
        collisionPadding={collisionPadding}
        data-control-family="popup"
        data-popup-kind="preview-card"
        data-slot="preview-card-positioner"
        side={side}
        sideOffset={sideOffset}
        style={popupZStyle}
      >
        <PreviewCardPrimitive.Popup
          data-control-family="popup"
          data-popup-kind="preview-card"
          data-slot="preview-card-content"
          data-surface="floating"
          {...dataAttrs}
          className={cn(
            "relative flex w-64 flex-col origin-(--transform-origin) text-balance rounded-[var(--radius-popover)] border border-[var(--border-overlay)] bg-popover p-4 text-popover-foreground text-sm shadow-[var(--shadow-raised)] transition-[scale,opacity] duration-[var(--duration-fast)] ease-[var(--ease-out-strong)] data-ending-style:scale-98 data-starting-style:scale-98 data-ending-style:opacity-0 data-starting-style:opacity-96",
            sepiaClassName,
            className,
          )}
          style={style}
          {...props}
        >
          {children}
        </PreviewCardPrimitive.Popup>
      </PreviewCardPrimitive.Positioner>
    </PreviewCardPrimitive.Portal>
  );
}

export {
  PreviewCardPrimitive,
  PreviewCard as HoverCard,
  PreviewCardTrigger as HoverCardTrigger,
  PreviewCardPopup as HoverCardContent,
};
