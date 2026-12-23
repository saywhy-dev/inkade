"use client";

import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { PopupCloseButton, popupBackdropStyle } from "@ctrl-ui/react/popup-parts";
import { skinAdornment } from "@ctrl-ui/react/skin";
import { useSkin } from "@ctrl-ui/react/skin-provider";
import {
  Dialog as CuDialog,
  DialogBody as CuDialogBody,
  DialogClose as CuDialogClose,
  DialogDescription as CuDialogDescription,
  DialogFooter as CuDialogFooter,
  DialogHeader as CuDialogHeader,
  DialogTitle as CuDialogTitle,
  DialogTrigger as CuDialogTrigger,
  type DialogContentProps as CuDialogContentProps,
} from "@ctrl-ui/react/ui/dialog";
import React, { createContext, useContext } from "react";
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
import { useControlUiLabels } from "../labels.ts";
import { popupSurfaceClassName } from "../popup-surface.ts";

const DialogModalContext = createContext<boolean>(true);

export function Dialog(props: React.ComponentProps<typeof CuDialog>): React.ReactElement {
  return (
    <InkadeOverlayAnchorProvider>
      <DialogModalContext value={(props.modal ?? true) === true}>
        <CuDialog {...props} />
      </DialogModalContext>
    </InkadeOverlayAnchorProvider>
  );
}

export function DialogTrigger({
  ref,
  ...props
}: React.ComponentProps<typeof CuDialogTrigger> & {
  ref?: React.Ref<HTMLButtonElement> | undefined;
}): React.ReactElement {
  const triggerRef = useRegisterOverlayTriggerRef(ref);
  return <CuDialogTrigger {...props} ref={triggerRef} />;
}

export const DialogClose = CuDialogClose;
export const DialogHeader = CuDialogHeader;

export function DialogFooter({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<typeof CuDialogFooter> & {
  variant?: "default" | "bare" | undefined;
}): React.ReactElement {
  return (
    <CuDialogFooter
      {...props}
      className={cn(
        variant === "bare"
          ? "border-t-0 bg-transparent pt-0"
          : "border-t border-[var(--inkade-divider)] py-3",
        className,
      )}
      data-variant={variant}
    />
  );
}
export const DialogTitle = CuDialogTitle;
export const DialogDescription = CuDialogDescription;

export type DialogPopupProps = CuDialogContentProps & {
  bottomStickOnMobile?: boolean | undefined;
  backdropClassName?: string | undefined;
  anchor?: InkadeElementRefOrTarget;
  paperSepia?: boolean | undefined;
};

/** Inkade calls this `DialogPopup`; Control UI calls it `DialogContent`. */
export function DialogPopup({
  className,
  bottomStickOnMobile = true,
  backdropClassName,
  anchor,
  paperSepia,
  closeLabel,
  showCloseButton = true,
  style,
  children,
  ...props
}: DialogPopupProps): React.ReactElement {
  const skin = useSkin();
  const labels = useControlUiLabels();
  const modal = useContext(DialogModalContext);
  const { scopeAttrs, modalDepth } = useInkadePortalScope({ anchor, paperSepia });
  const hideBackdrop = Boolean(backdropClassName?.includes("bg-transparent"));
  const { backdropStyle, popupStyle } = resolveStackedModalStyles(
    modalDepth,
    style,
    popupBackdropStyle(style),
  );
  const { sepiaClassName, dataAttrs, portalProps } = splitInkadePortalScopeAttrs(scopeAttrs);

  return (
    <DialogPrimitive.Portal {...portalProps}>
      <DialogPrimitive.Backdrop
        className={cn("fixed inset-0 z-(--z-overlay)", backdropClassName)}
        data-control-family="popup"
        data-control-ui="dialog"
        data-popup-kind="dialog"
        data-popup-part="backdrop"
        data-slot="backdrop"
        style={backdropStyle}
      />
      <DialogPrimitive.Popup
        aria-modal={modal || undefined}
        data-control-family="popup"
        data-control-ui="dialog"
        data-has-close-button={showCloseButton ? "true" : undefined}
        data-inkade-no-backdrop={hideBackdrop ? "true" : undefined}
        data-popup-kind="dialog"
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
        {skinAdornment(skin, "dialog", "titlebar", {})}
        <InkadeModalDepthContext value={modalDepth + 1}>{children}</InkadeModalDepthContext>
        {showCloseButton ? (
          <DialogPrimitive.Close
            render={<PopupCloseButton label={closeLabel ?? labels.close} />}
          />
        ) : null}
      </DialogPrimitive.Popup>
    </DialogPrimitive.Portal>
  );
}

export type DialogPanelProps = React.ComponentProps<"div"> & {
  padding?: "default" | "compact" | "none" | undefined;
};

/** Inkade calls this `DialogPanel`; Control UI calls it `DialogBody`. */
export function DialogPanel({
  className,
  padding = "default",
  ...props
}: DialogPanelProps): React.ReactElement {
  return (
    <CuDialogBody
      {...(props as React.ComponentProps<typeof CuDialogBody>)}
      className={cn("min-h-0 flex-1", className)}
      data-padding={padding}
    />
  );
}

