"use client";

import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import {
  Popover as CuPopover,
  PopoverAnchor as CuPopoverAnchor,
  PopoverClose as CuPopoverClose,
  PopoverDescription as CuPopoverDescription,
  PopoverHeader as CuPopoverHeader,
  PopoverTitle as CuPopoverTitle,
  PopoverTrigger as CuPopoverTrigger,
  type PopoverContentProps as CuPopoverContentProps,
} from "@ctrl-ui/react/ui/popover";
import React from "react";
import {
  DEFAULT_COLLISION_PADDING,
  InkadeOverlayAnchorProvider,
  splitInkadePortalScopeAttrs,
  useInkadePortalScope,
  useRegisterOverlayTriggerRef,
} from "../../lib/overlay-scope.tsx";
import { cn } from "../../lib/utils.ts";

export function Popover(props: React.ComponentProps<typeof CuPopover>): React.ReactElement {
  return (
    <InkadeOverlayAnchorProvider>
      <CuPopover {...props} />
    </InkadeOverlayAnchorProvider>
  );
}

export function PopoverTrigger({
  ref,
  ...props
}: React.ComponentProps<typeof CuPopoverTrigger> & {
  ref?: React.Ref<HTMLButtonElement> | undefined;
}): React.ReactElement {
  const triggerRef = useRegisterOverlayTriggerRef(ref);
  return <CuPopoverTrigger {...props} ref={triggerRef} />;
}

export function PopoverAnchor({
  ref,
  ...props
}: React.ComponentProps<typeof CuPopoverAnchor> & {
  ref?: React.Ref<HTMLDivElement> | undefined;
}): React.ReactElement {
  const anchorRef = useRegisterOverlayTriggerRef(ref);
  return <CuPopoverAnchor {...props} ref={anchorRef} />;
}

export const PopoverClose = CuPopoverClose;
export const PopoverTitle = CuPopoverTitle;
export const PopoverDescription = CuPopoverDescription;
export const PopoverHeader = CuPopoverHeader;

export type PopoverPopupPadding = NonNullable<CuPopoverContentProps["padding"]>;
export type PopoverPopupDensity = "default" | "compact" | "flush";

const DENSITY_TO_PADDING: Readonly<Record<PopoverPopupDensity, PopoverPopupPadding>> = {
  default: "default",
  compact: "sm",
  flush: "none",
};

const EXPLICIT_PADDING_UTILITY_RE = /(?:^|\s)(?:[a-z0-9-]+:)*p(?:[xytrblse])?-(?:\d|px|\[)/;

function resolvePopoverPadding(options: {
  readonly density?: PopoverPopupDensity | undefined;
  readonly padding?: PopoverPopupPadding | undefined;
  readonly className?: PopoverPopupProps["className"];
  readonly viewportClassName?: string | undefined;
}): PopoverPopupPadding {
  if (options.density !== undefined) {
    return DENSITY_TO_PADDING[options.density];
  }
  if (options.padding !== undefined) {
    return options.padding;
  }
  if (
    (typeof options.className === "string" && EXPLICIT_PADDING_UTILITY_RE.test(options.className)) ||
    (options.viewportClassName && EXPLICIT_PADDING_UTILITY_RE.test(options.viewportClassName))
  ) {
    return "none";
  }
  return "default";
}

export type PopoverPopupProps = CuPopoverContentProps & {
  /** Single-channel density preset (`default` = 16px, `compact` = 8px, `flush` = 0px). */
  density?: PopoverPopupDensity | undefined;
  /** @deprecated Prefer `className` + `density` / `padding`; kept for caller flex layout compatibility. */
  viewportClassName?: string | undefined;
  tooltipStyle?: boolean | undefined;
  alignOffset?: PopoverPrimitive.Positioner.Props["alignOffset"];
  collisionBoundary?: PopoverPrimitive.Positioner.Props["collisionBoundary"];
  collisionAvoidance?: PopoverPrimitive.Positioner.Props["collisionAvoidance"];
};

/** Inkade calls this `PopoverPopup`; Control UI calls it `PopoverContent`. */
export function PopoverPopup({
  className,
  viewportClassName,
  density,
  padding,
  tooltipStyle = false,
  side = "bottom",
  align = "center",
  sideOffset = 6,
  alignOffset,
  anchor,
  collisionBoundary,
  collisionPadding = DEFAULT_COLLISION_PADDING,
  collisionAvoidance,
  style,
  children,
  ...props
}: PopoverPopupProps): React.ReactElement {
  const resolvedAnchor =
    anchor && typeof anchor === "object" && "current" in anchor ? anchor.current : anchor;
  const { scopeAttrs, popupZStyle } = useInkadePortalScope({
    anchor:
      typeof Element !== "undefined" && resolvedAnchor instanceof Element
        ? (resolvedAnchor as HTMLElement)
        : null,
  });
  const { sepiaClassName, dataAttrs, portalProps } = splitInkadePortalScopeAttrs(scopeAttrs);
  const resolvedPadding = resolvePopoverPadding({ density, padding, className, viewportClassName });
  const usesExplicitDensityChannel = density !== undefined || padding !== undefined;
  const resolvedViewportClassName =
    usesExplicitDensityChannel && viewportClassName
      ? viewportClassName
          .split(/\s+/)
          .filter((token) => token.length > 0 && !EXPLICIT_PADDING_UTILITY_RE.test(token))
          .join(" ")
      : viewportClassName;
  const baseClasses = cn(
    "w-72",
    tooltipStyle && "w-fit text-balance text-xs shadow-[var(--shadow-raised)]",
    sepiaClassName,
    resolvedViewportClassName && "flex flex-col",
    resolvedViewportClassName,
  );
  const resolvedClassName =
    typeof className === "function"
      ? (state: PopoverPrimitive.Popup.State) => cn(baseClasses, className(state))
      : cn(baseClasses, className);

  return (
    <PopoverPrimitive.Portal {...portalProps}>
      <PopoverPrimitive.Positioner
        {...dataAttrs}
        align={align}
        alignOffset={alignOffset}
        anchor={anchor}
        className="z-(--z-popup)"
        collisionAvoidance={collisionAvoidance}
        collisionBoundary={collisionBoundary}
        collisionPadding={collisionPadding}
        side={side}
        sideOffset={sideOffset}
        style={popupZStyle}
      >
        <PopoverPrimitive.Popup
          data-control-family="popup"
          data-control-ui="popover"
          data-inkade-slot="popover-popup"
          data-padding={resolvedPadding}
          data-popup-kind="popover"
          data-popup-part="surface"
          data-slot="content"
          data-surface="floating"
          {...dataAttrs}
          {...props}
          className={resolvedClassName}
          style={style}
        >
          {children}
        </PopoverPrimitive.Popup>
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  );
}

