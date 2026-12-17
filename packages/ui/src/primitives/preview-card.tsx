"use client";

import { PreviewCard as PreviewCardPrimitive } from "@base-ui/react/preview-card";
import type React from "react";
import {
  InkadeOverlayAnchorProvider,
  useInkadePortalScope,
  useRegisterOverlayTriggerRef,
} from "../lib/overlay-scope.tsx";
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
  align = "center",
  sideOffset = 4,
  anchor,
  portalProps,
  style,
  ...props
}: PreviewCardPrimitive.Popup.Props & {
  align?: PreviewCardPrimitive.Positioner.Props["align"];
  sideOffset?: PreviewCardPrimitive.Positioner.Props["sideOffset"];
  anchor?: PreviewCardPrimitive.Positioner.Props["anchor"];
  portalProps?: PreviewCardPrimitive.Portal.Props;
}): React.ReactElement {
  const anchorEl = anchor && typeof anchor === "object" && "current" in anchor ? anchor.current : anchor;
  const { scopeAttrs, popupZStyle } = useInkadePortalScope({
    anchor: typeof Element !== "undefined" && anchorEl instanceof Element ? (anchorEl as HTMLElement) : null,
  });
  const { className: sepiaClassName, ...dataAttrs } = scopeAttrs;
  const { "data-inkade-ui-overlay": _overlayAttr, ...portalDataAttrs } = dataAttrs;

  return (
    <PreviewCardPrimitive.Portal
      {...portalDataAttrs}
      {...(sepiaClassName ? { className: sepiaClassName } : {})}
      {...portalProps}
    >
      <PreviewCardPrimitive.Positioner
        {...dataAttrs}
        align={align}
        anchor={anchor}
        className="z-[var(--z-popup)]"
        data-control-family="popup"
        data-popup-kind="preview-card"
        data-slot="preview-card-positioner"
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
