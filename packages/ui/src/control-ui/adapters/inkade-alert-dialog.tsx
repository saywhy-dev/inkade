"use client";

import { AlertDialog as AlertDialogPrimitive } from "@base-ui/react/alert-dialog";
import {
  AlertDialog as CuAlertDialog,
  AlertDialogBody as CuAlertDialogBody,
  AlertDialogContent as CuAlertDialogContent,
  AlertDialogDescription as CuAlertDialogDescription,
  AlertDialogFooter as CuAlertDialogFooter,
  AlertDialogHeader as CuAlertDialogHeader,
  AlertDialogTitle as CuAlertDialogTitle,
  AlertDialogTrigger as CuAlertDialogTrigger,
  type AlertDialogContentProps as CuAlertDialogContentProps,
} from "@ctrl-ui/react/ui/alert-dialog";
import type React from "react";
import { cn } from "../../lib/utils.ts";

export const AlertDialog = CuAlertDialog;
export const AlertDialogTrigger = CuAlertDialogTrigger;
export const AlertDialogHeader = CuAlertDialogHeader;
export const AlertDialogFooter = CuAlertDialogFooter;
export const AlertDialogTitle = CuAlertDialogTitle;
export const AlertDialogDescription = CuAlertDialogDescription;

export type AlertDialogPopupProps = CuAlertDialogContentProps & {
  bottomStickOnMobile?: boolean | undefined;
  portalProps?: unknown;
};

/** Inkade calls this `AlertDialogPopup`; Control UI calls it `AlertDialogContent`. */
export function AlertDialogPopup({
  className,
  bottomStickOnMobile = true,
  portalProps: _portalProps,
  ...props
}: AlertDialogPopupProps): React.ReactElement {
  return (
    <CuAlertDialogContent
      {...(props)}
      className={cn(
        "top-1/2 -translate-y-1/2 max-h-[calc(100dvh-3rem)]",
        bottomStickOnMobile &&
          "max-sm:top-auto max-sm:bottom-0 max-sm:translate-y-0 max-sm:w-full max-sm:max-w-none max-sm:max-h-[92dvh] max-sm:rounded-b-none",
        className,
      )}
    />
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

export const AlertDialogContent = AlertDialogPopup;
