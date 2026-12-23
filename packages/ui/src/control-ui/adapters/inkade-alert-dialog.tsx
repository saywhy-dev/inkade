"use client";

import { AlertDialog as AlertDialogPrimitive } from "@base-ui/react/alert-dialog";
import { popupBackdropStyle } from "@ctrl-ui/react/popup-parts";
import {
  AlertDialog as CuAlertDialog,
  AlertDialogBody as CuAlertDialogBody,
  AlertDialogDescription as CuAlertDialogDescription,
  AlertDialogFooter as CuAlertDialogFooter,
  AlertDialogHeader as CuAlertDialogHeader,
  AlertDialogTitle as CuAlertDialogTitle,
  AlertDialogTrigger as CuAlertDialogTrigger,
  type AlertDialogContentProps as CuAlertDialogContentProps,
} from "@ctrl-ui/react/ui/alert-dialog";
import type React from "react";
import {
  type InkadeElementRefOrTarget,
  InkadeModalDepthContext,
  InkadeOverlayAnchorProvider,
  resolveStackedModalStyles,
  splitInkadePortalScopeAttrs,
  useRegisterOverlayTriggerRef,
} from "../../lib/overlay-scope-core.tsx";
import { useInkadePortalScope } from "../../lib/overlay-scope.tsx";
import { cn } from "../../lib/utils.ts";
import { popupSurfaceClassName } from "../popup-surface.ts";

export function AlertDialog(
  props: React.ComponentProps<typeof CuAlertDialog>,
): React.ReactElement {
  return (
    <InkadeOverlayAnchorProvider>
      <CuAlertDialog {...props} />
    </InkadeOverlayAnchorProvider>
  );
}

export function AlertDialogTrigger({
  ref,
  ...props
}: React.ComponentProps<typeof CuAlertDialogTrigger> & {
  ref?: React.Ref<HTMLButtonElement> | undefined;
}): React.ReactElement {
  const triggerRef = useRegisterOverlayTriggerRef(ref);
  return <CuAlertDialogTrigger {...props} ref={triggerRef} />;
}

export const AlertDialogHeader = CuAlertDialogHeader;
export const AlertDialogFooter = CuAlertDialogFooter;
export const AlertDialogTitle = CuAlertDialogTitle;
export const AlertDialogDescription = CuAlertDialogDescription;

export type AlertDialogPopupProps = CuAlertDialogContentProps & {
  bottomStickOnMobile?: boolean | undefined;
  anchor?: InkadeElementRefOrTarget;
  paperSepia?: boolean | undefined;
};

/** Inkade calls this `AlertDialogPopup`; Control UI calls it `AlertDialogContent`. */
export function AlertDialogPopup({
  className,
  bottomStickOnMobile = true,
  anchor,
  paperSepia,
  style,
  children,
  ...props
}: AlertDialogPopupProps): React.ReactElement {
  const { scopeAttrs, modalDepth } = useInkadePortalScope({ anchor, paperSepia });
  const { backdropStyle, popupStyle } = resolveStackedModalStyles(
    modalDepth,
    style,
    popupBackdropStyle(style),
  );
  const { sepiaClassName, dataAttrs, portalProps } = splitInkadePortalScopeAttrs(scopeAttrs);

  return (
    <AlertDialogPrimitive.Portal {...portalProps}>
      <AlertDialogPrimitive.Backdrop
        className="fixed inset-0 z-(--z-overlay)"
        data-control-family="popup"
        data-control-ui="alert-dialog"
        data-popup-kind="alert-dialog"
        data-popup-part="backdrop"
        data-slot="backdrop"
        style={backdropStyle}
      />
      <AlertDialogPrimitive.Popup
        aria-modal
        data-control-family="popup"
        data-control-ui="alert-dialog"
        data-popup-kind="alert-dialog"
        data-popup-part="surface"
        data-slot="content"
        data-surface="modal"
        {...dataAttrs}
        {...props}
        className={cn(
          "fixed left-1/2 z-(--z-modal) flex w-[calc(100%-2rem)] -translate-x-1/2 flex-col",
          sepiaClassName,
          popupSurfaceClassName({ bottomStickOnMobile, className }),
        )}
        style={popupStyle}
      >
        <InkadeModalDepthContext value={modalDepth + 1}>{children}</InkadeModalDepthContext>
      </AlertDialogPrimitive.Popup>
    </AlertDialogPrimitive.Portal>
  );
}

/** Preserves Inkade's `render={<Button/>}` close pattern. */
export function AlertDialogClose(
  props: AlertDialogPrimitive.Close.Props,
): React.ReactElement {
  return <AlertDialogPrimitive.Close {...props} />;
}

export function AlertDialogPanel({
  className,
  ...props
}: React.ComponentProps<"div">): React.ReactElement {
  return (
    <CuAlertDialogBody
      {...(props as React.ComponentProps<typeof CuAlertDialogBody>)}
      className={cn("min-h-0 flex-1", className)}
    />
  );
}

