"use client";

import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import { PopupArrowShape } from "@ctrl-ui/react/popup-parts";
import { TooltipProvider as CuTooltipProvider } from "@ctrl-ui/react/ui/tooltip";
import React, { createContext, useContext, useEffect, useId, useMemo, useState } from "react";
import {
  DEFAULT_COLLISION_PADDING,
  getStackedTooltipZStyle,
  InkadeOverlayAnchorProvider,
  splitInkadePortalScopeAttrs,
  useRegisterOverlayTriggerRef,
} from "../../lib/overlay-scope-core.tsx";
import { useInkadePortalScope } from "../../lib/overlay-scope.tsx";
import { cn } from "../../lib/utils.ts";

/** Control UI does not re-export Base UI's handle factory; Inkade keeps the name stable. */
export const TooltipCreateHandle: typeof TooltipPrimitive.createHandle =
  TooltipPrimitive.createHandle;

export const TooltipProvider = CuTooltipProvider;

interface TooltipDescriptionContextValue {
  readonly contentId: string | undefined;
  readonly setContentId: (id: string | undefined) => void;
}

const TooltipDescriptionContext = createContext<TooltipDescriptionContextValue | null>(null);

export function Tooltip(props: TooltipPrimitive.Root.Props): React.ReactElement {
  const [contentId, setContentId] = useState<string | undefined>(undefined);
  const description = useMemo(() => ({ contentId, setContentId }), [contentId]);
  return (
    <InkadeOverlayAnchorProvider>
      <TooltipDescriptionContext value={description}>
        <TooltipPrimitive.Root {...props} />
      </TooltipDescriptionContext>
    </InkadeOverlayAnchorProvider>
  );
}

export function TooltipTrigger({
  ref,
  "aria-describedby": describedBy,
  ...props
}: TooltipPrimitive.Trigger.Props & {
  ref?: React.Ref<HTMLElement> | undefined;
}): React.ReactElement {
  const contentId = useContext(TooltipDescriptionContext)?.contentId;
  const triggerRef = useRegisterOverlayTriggerRef(ref);
  return (
    <TooltipPrimitive.Trigger
      {...props}
      aria-describedby={[describedBy, contentId].filter(Boolean).join(" ") || undefined}
      ref={triggerRef}
    />
  );
}

function TooltipDescriptionLink({ id }: { readonly id: string }): null {
  const setContentId = useContext(TooltipDescriptionContext)?.setContentId;
  useEffect(() => {
    if (!setContentId) return undefined;
    setContentId(id);
    return () => setContentId(undefined);
  }, [id, setContentId]);
  return null;
}

export type TooltipContentProps = Omit<TooltipPrimitive.Popup.Props, "children"> &
  Pick<
    TooltipPrimitive.Positioner.Props,
    | "side"
    | "sideOffset"
    | "align"
    | "alignOffset"
    | "arrowPadding"
    | "anchor"
    | "positionMethod"
    | "collisionBoundary"
    | "collisionPadding"
    | "sticky"
    | "disableAnchorTracking"
    | "collisionAvoidance"
  > & {
    readonly arrow?: boolean | undefined;
    readonly children?: React.ReactNode | undefined;
    readonly hidden?: boolean | undefined;
    readonly ref?: React.Ref<HTMLDivElement> | undefined;
  };

export function TooltipContent({
  className,
  children,
  side = "top",
  sideOffset = 8,
  align = "center",
  alignOffset = 0,
  arrowPadding = 10,
  anchor,
  positionMethod,
  collisionBoundary,
  collisionPadding = DEFAULT_COLLISION_PADDING,
  sticky,
  disableAnchorTracking,
  collisionAvoidance,
  arrow = true,
  hidden = false,
  id,
  ref,
  ...props
}: TooltipContentProps): React.ReactElement | null {
  const anchorEl = anchor && typeof anchor === "object" && "current" in anchor ? anchor.current : anchor;
  const { scopeAttrs, modalDepth } = useInkadePortalScope({
    anchor: typeof Element !== "undefined" && anchorEl instanceof Element ? (anchorEl as HTMLElement) : null,
  });
  const generatedId = useId();
  const contentId = id ?? generatedId;

  if (hidden) return null;

  const { sepiaClassName, dataAttrs, portalProps } = splitInkadePortalScopeAttrs(scopeAttrs);
  const tooltipStyle = getStackedTooltipZStyle(modalDepth);

  return (
    <TooltipPrimitive.Portal {...portalProps}>
      <TooltipPrimitive.Positioner
        {...dataAttrs}
        align={align}
        alignOffset={alignOffset}
        anchor={anchor}
        arrowPadding={arrowPadding}
        className="z-(--z-tooltip)"
        collisionAvoidance={collisionAvoidance}
        collisionBoundary={collisionBoundary}
        collisionPadding={collisionPadding}
        data-control-family="popup"
        data-control-ui="tooltip"
        data-popup-kind="tooltip"
        data-slot="positioner"
        disableAnchorTracking={disableAnchorTracking}
        positionMethod={positionMethod}
        side={side}
        sideOffset={sideOffset}
        sticky={sticky}
        style={tooltipStyle}
      >
        <TooltipPrimitive.Popup
          {...dataAttrs}
          className={cn("relative flex w-fit max-w-xs flex-col", sepiaClassName, className)}
          data-arrow={arrow ? "true" : undefined}
          data-control-family="popup"
          data-control-ui="tooltip"
          data-popup-kind="tooltip"
          data-popup-part="surface"
          data-slot="content"
          id={contentId}
          ref={ref}
          role="tooltip"
          {...props}
        >
          <TooltipDescriptionLink id={contentId} />
          {children}
          {arrow ? (
            <TooltipPrimitive.Arrow
              className="flex"
              data-control-family="popup"
              data-control-ui="tooltip"
              data-popup-kind="tooltip"
              data-slot="arrow"
            >
              <PopupArrowShape />
            </TooltipPrimitive.Arrow>
          ) : null}
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  );
}
