"use client";

import {
  Dialog as CuDialog,
  DialogBody as CuDialogBody,
  DialogClose as CuDialogClose,
  DialogContent as CuDialogContent,
  DialogDescription as CuDialogDescription,
  DialogFooter as CuDialogFooter,
  DialogHeader as CuDialogHeader,
  DialogTitle as CuDialogTitle,
  DialogTrigger as CuDialogTrigger,
  type DialogContentProps as CuDialogContentProps,
} from "@ctrl-ui/react/ui/dialog";
import type React from "react";
import { cn } from "../../lib/utils.ts";
import { useControlUiLabels } from "../labels.ts";

export const Dialog = CuDialog;
export const DialogTrigger = CuDialogTrigger;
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
      className={cn(variant === "bare" && "border-t-0 bg-transparent", className)}
    />
  );
}
export const DialogTitle = CuDialogTitle;
export const DialogDescription = CuDialogDescription;

export type DialogPopupProps = CuDialogContentProps & {
  bottomStickOnMobile?: boolean | undefined;
  backdropClassName?: string | undefined;
  viewportClassName?: string | undefined;
  closeProps?: Record<string, unknown> | undefined;
  portalProps?: unknown;
};

/** Inkade calls this `DialogPopup`; Control UI calls it `DialogContent`. */
export function DialogPopup({
  className,
  bottomStickOnMobile = true,
  backdropClassName,
  viewportClassName: _viewportClassName,
  closeProps: _closeProps,
  portalProps: _portalProps,
  closeLabel,
  ...props
}: DialogPopupProps): React.ReactElement {
  const labels = useControlUiLabels();
  const hideBackdrop = Boolean(backdropClassName?.includes("bg-transparent"));
  return (
    <CuDialogContent
      {...(props)}
      className={cn(
        "top-1/2 -translate-y-1/2 max-h-[calc(100dvh-3rem)]",
        bottomStickOnMobile &&
          "max-sm:top-auto max-sm:bottom-0 max-sm:translate-y-0 max-sm:w-full max-sm:max-w-none max-sm:max-h-[92dvh] max-sm:rounded-b-none",
        className,
      )}
      closeLabel={closeLabel ?? labels.close}
      data-inkade-no-backdrop={hideBackdrop ? "true" : undefined}
    />
  );
}

export type DialogPanelProps = React.ComponentProps<"div"> & {
  scrollFade?: boolean | undefined;
};

/** Inkade calls this `DialogPanel`; Control UI calls it `DialogBody`. */
export function DialogPanel({ className, scrollFade: _scrollFade, ...props }: DialogPanelProps): React.ReactElement {
  return (
    <CuDialogBody
      {...(props as React.ComponentProps<typeof CuDialogBody>)}
      className={cn("min-h-0 flex-1", className)}
    />
  );
}

export const DialogContent = DialogPopup;
