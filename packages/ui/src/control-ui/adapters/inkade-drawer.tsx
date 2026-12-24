"use client";

import { Drawer as DrawerPrimitive } from "@base-ui/react/drawer";
import { popupBackdropStyle } from "@ctrl-ui/react/popup-parts";
import {
  Drawer as CuDrawer,
  DrawerBody as CuDrawerBody,
  DrawerClose as CuDrawerClose,
  DrawerDescription as CuDrawerDescription,
  DrawerFooter as CuDrawerFooter,
  DrawerHeader as CuDrawerHeader,
  DrawerTitle as CuDrawerTitle,
  DrawerTrigger as CuDrawerTrigger,
  type DrawerContentProps as CuDrawerContentProps,
  type DrawerSide as CuDrawerSide,
} from "@ctrl-ui/react/ui/drawer";
import { CloseIcon } from "../../icons/index.ts";
import React, { createContext, useContext } from "react";
import {
  getStackedModalZIndices,
  InkadeModalDepthContext,
  InkadeOverlayAnchorProvider,
  splitInkadePortalScopeAttrs,
  useRegisterOverlayTriggerRef,
} from "../../lib/overlay-scope-core.tsx";
import { useInkadePortalScope } from "../../lib/overlay-scope.tsx";
import { cn } from "../../lib/utils.ts";
import { useControlUiLabels } from "../labels.ts";
import { Button } from "./inkade-button.tsx";

export type DrawerSide = CuDrawerSide;
export type DrawerPosition = DrawerSide;
export type DrawerSurface = "popover" | "card" | "background" | "sidebar";
export type DrawerVariant = "default" | "straight" | "inset";
export type DrawerPanelScroll = "body" | "none" | "visible";

const InkadeDrawerContext = createContext<{
  readonly side: DrawerSide;
  readonly modal: boolean;
}>({
  side: "bottom",
  modal: true,
});

const DRAWER_PLACEMENT = {
  edge: {
    bottom: { viewport: "items-end justify-center", popup: "w-full max-h-[85dvh]" },
    top: { viewport: "items-start justify-center", popup: "w-full max-h-[85dvh]" },
    right: { viewport: "items-stretch justify-end", popup: "h-full w-3/4 max-w-sm" },
    left: { viewport: "items-stretch justify-start", popup: "h-full w-3/4 max-w-sm" },
  },
  floating: {
    bottom: {
      viewport:
        "items-end justify-center pb-[var(--_drawer-float-gap)] [--_drawer-float-gap:max(--spacing(2),env(safe-area-inset-bottom))]",
      popup: "w-full max-h-[85dvh]",
    },
    top: {
      viewport:
        "items-start justify-center pt-[var(--_drawer-float-gap)] [--_drawer-float-gap:max(--spacing(2),env(safe-area-inset-top))]",
      popup: "w-full max-h-[85dvh]",
    },
    right: {
      viewport:
        "items-stretch justify-end pr-[var(--_drawer-float-gap)] [--_drawer-float-gap:max(--spacing(2),env(safe-area-inset-right))]",
      popup: "w-3/4 max-w-sm",
    },
    left: {
      viewport:
        "items-stretch justify-start pl-[var(--_drawer-float-gap)] [--_drawer-float-gap:max(--spacing(2),env(safe-area-inset-left))]",
      popup: "w-3/4 max-w-sm",
    },
  },
} as const;

export function Drawer({
  position,
  side,
  modal = true,
  ...props
}: React.ComponentProps<typeof CuDrawer> & {
  position?: DrawerPosition | undefined;
  side?: DrawerSide | undefined;
}): React.ReactElement {
  const resolvedSide = side ?? position ?? "bottom";
  return (
    <InkadeOverlayAnchorProvider>
      <InkadeDrawerContext value={{ side: resolvedSide, modal: modal === true }}>
        <CuDrawer {...props} modal={modal} side={resolvedSide} />
      </InkadeDrawerContext>
    </InkadeOverlayAnchorProvider>
  );
}

export function DrawerTrigger({
  ref,
  ...props
}: React.ComponentProps<typeof CuDrawerTrigger> & {
  ref?: React.Ref<HTMLButtonElement> | undefined;
}): React.ReactElement {
  const triggerRef = useRegisterOverlayTriggerRef(ref);
  return <CuDrawerTrigger {...props} ref={triggerRef} />;
}

export const DrawerClose = CuDrawerClose;

export type DrawerHeaderProps = React.ComponentProps<typeof CuDrawerHeader> & {
  bordered?: boolean | undefined;
};

export function DrawerHeader({
  className,
  bordered = false,
  ...props
}: DrawerHeaderProps): React.ReactElement {
  return (
    <CuDrawerHeader
      {...props}
      className={cn(bordered && "border-b border-[var(--inkade-divider)] py-3", className)}
      data-bordered={bordered ? "true" : undefined}
    />
  );
}

export const DrawerFooter = CuDrawerFooter;
export const DrawerTitle = CuDrawerTitle;
export const DrawerDescription = CuDrawerDescription;

export type DrawerPopupProps = Omit<CuDrawerContentProps, "side" | "surface" | "variant" | "style"> & {
  style?: React.CSSProperties | undefined;
  side?: DrawerSide | undefined;
  position?: DrawerPosition | undefined;
  surface?: DrawerSurface | undefined;
  variant?: DrawerVariant | undefined;
  paperSepia?: boolean | undefined;
  showCloseButton?: boolean | undefined;
  showBar?: boolean | undefined;
};

/** Inkade calls this `DrawerPopup`; Control UI calls it `DrawerContent`. */
export function DrawerPopup({
  className,
  side,
  position,
  surface = "popover",
  variant = "default",
  paperSepia,
  showCloseButton = false,
  showBar = false,
  style,
  children,
  ...props
}: DrawerPopupProps): React.ReactElement {
  const labels = useControlUiLabels();
  const drawerCtx = useContext(InkadeDrawerContext);
  const resolvedSide = side ?? position ?? drawerCtx.side;
  const resolvedVariant = variant === "inset" ? "floating" : "edge";
  const resolvedSurface: DrawerSurface = surface;
  const place = DRAWER_PLACEMENT[resolvedVariant][resolvedSide];
  const grabbable = resolvedSide === "bottom" || resolvedSide === "top";
  const { scopeAttrs, modalDepth } = useInkadePortalScope({ paperSepia });
  const backdropBaseStyle = popupBackdropStyle(style);
  const stackedZ = getStackedModalZIndices(modalDepth);
  const backdropStyle = stackedZ
    ? { ...backdropBaseStyle, zIndex: stackedZ.backdropZIndex }
    : backdropBaseStyle;
  const viewportStyle = stackedZ ? { zIndex: stackedZ.modalZIndex } : undefined;
  const { sepiaClassName, dataAttrs, portalProps } = splitInkadePortalScopeAttrs(scopeAttrs);

  return (
    <DrawerPrimitive.Portal {...portalProps}>
      {drawerCtx.modal ? (
        <DrawerPrimitive.Backdrop
          className="fixed inset-0 z-(--z-overlay)"
          data-control-family="popup"
          data-control-ui="drawer"
          data-popup-kind="drawer"
          data-popup-part="backdrop"
          data-slot="backdrop"
          style={backdropStyle}
        />
      ) : null}
      <DrawerPrimitive.Viewport
        className={cn(
          "fixed inset-0 z-(--z-modal) flex",
          place.viewport,
          !drawerCtx.modal && "pointer-events-none",
        )}
        data-control-family="popup"
        data-control-ui="drawer"
        data-popup-kind="drawer"
        data-side={resolvedSide}
        data-slot="viewport"
        data-variant={resolvedVariant}
        style={viewportStyle}
      >
        <DrawerPrimitive.Popup
          aria-modal={drawerCtx.modal || undefined}
          data-control-family="popup"
          data-control-ui="drawer"
          data-has-close-button={showCloseButton ? "true" : undefined}
          data-inkade-hide-handle={showBar ? undefined : "true"}
          data-popup-kind="drawer"
          data-popup-part="surface"
          data-side={resolvedSide}
          data-slot="content"
          data-surface="modal"
          data-surface-variant={resolvedSurface}
          data-variant={resolvedVariant}
          {...dataAttrs}
          {...props}
          className={cn(
            "flex flex-col",
            place.popup,
            !drawerCtx.modal && "pointer-events-auto",
            sepiaClassName,
            className,
          )}
          style={style}
        >
          {grabbable && showBar ? (
            <div
              className="shrink-0"
              data-control-family="popup"
              data-control-ui="drawer"
              data-popup-kind="drawer"
              data-slot="handle"
            />
          ) : null}
          {showCloseButton ? (
            <CuDrawerClose
              render={
                <Button
                  aria-label={labels.close}
                  className="absolute top-3 right-3 z-10"
                  data-popup-part="close"
                  size="icon-sm"
                  variant="ghost"
                />
              }
            >
              <CloseIcon />
            </CuDrawerClose>
          ) : null}
          <InkadeModalDepthContext value={modalDepth + 1}>{children}</InkadeModalDepthContext>
        </DrawerPrimitive.Popup>
      </DrawerPrimitive.Viewport>
    </DrawerPrimitive.Portal>
  );
}

export type DrawerPanelProps = React.ComponentProps<"div"> & {
  scroll?: DrawerPanelScroll | undefined;
  padding?: "default" | "compact" | "none" | undefined;
};

const DRAWER_SCROLL_CLASS: Readonly<Record<DrawerPanelScroll, string>> = {
  body: "overflow-y-auto",
  none: "overflow-hidden",
  visible: "overflow-visible overflow-x-visible overflow-y-visible",
};

/** Inkade calls this `DrawerPanel`; Control UI calls it `DrawerBody`. */
export function DrawerPanel({
  className,
  scroll = "body",
  padding = "default",
  ...props
}: DrawerPanelProps): React.ReactElement {
  const cuPadding = padding === "compact" ? "none" : padding;
  return (
    <CuDrawerBody
      {...(props as React.ComponentProps<typeof CuDrawerBody>)}
      className={cn("min-h-0 flex-1", DRAWER_SCROLL_CLASS[scroll], className)}
      data-padding={padding}
      data-scroll={scroll}
      padding={cuPadding}
    />
  );
}

export function DrawerBar({ className, ...props }: React.ComponentProps<"div">): React.ReactElement {
  return <div aria-hidden="true" className={cn("mx-auto my-2 h-1 w-10 rounded-full bg-muted", className)} {...props} />;
}

