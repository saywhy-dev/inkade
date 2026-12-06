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
import { popupSurfaceClassName } from "../popup-surface.ts";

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
};

/** Inkade calls this `DialogPopup`; Control UI calls it `DialogContent`. */
export function DialogPopup({
  className,
  bottomStickOnMobile = true,
  backdropClassName,
  closeLabel,
  ...props
}: DialogPopupProps): React.ReactElement {
  const labels = useControlUiLabels();
  const hideBackdrop = Boolean(backdropClassName?.includes("bg-transparent"));
  return (
    <CuDialogContent
      {...(props)}
      className={popupSurfaceClassName({ bottomStickOnMobile, className })}
      closeLabel={closeLabel ?? labels.close}
      data-inkade-no-backdrop={hideBackdrop ? "true" : undefined}
    />
  );
}

export type DialogPanelProps = React.ComponentProps<"div">;

/** Inkade calls this `DialogPanel`; Control UI calls it `DialogBody`. */
export function DialogPanel({ className, ...props }: DialogPanelProps): React.ReactElement {
  return (
    <CuDialogBody
      {...(props as React.ComponentProps<typeof CuDialogBody>)}
      className={cn("min-h-0 flex-1", className)}
    />
  );
}

export const DialogContent = DialogPopup;
