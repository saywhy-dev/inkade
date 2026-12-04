"use client";

import {
  Popover as CuPopover,
  PopoverAnchor as CuPopoverAnchor,
  PopoverClose as CuPopoverClose,
  PopoverContent as CuPopoverContent,
  PopoverDescription as CuPopoverDescription,
  PopoverHeader as CuPopoverHeader,
  PopoverTitle as CuPopoverTitle,
  PopoverTrigger as CuPopoverTrigger,
  type PopoverContentProps as CuPopoverContentProps,
} from "@ctrl-ui/react/ui/popover";
import type React from "react";
import { cn } from "../../lib/utils.ts";

export const Popover = CuPopover;
export const PopoverTrigger = CuPopoverTrigger;
export const PopoverAnchor = CuPopoverAnchor;
export const PopoverClose = CuPopoverClose;
export const PopoverTitle = CuPopoverTitle;
export const PopoverDescription = CuPopoverDescription;
export const PopoverHeader = CuPopoverHeader;

export type PopoverPopupProps = Omit<CuPopoverContentProps, "padding"> & {
  viewportClassName?: string | undefined;
  tooltipStyle?: boolean | undefined;
  alignOffset?: number | undefined;
  portalProps?: unknown;
};

/** Inkade calls this `PopoverPopup`; Control UI calls it `PopoverContent`. */
export function PopoverPopup({
  className,
  viewportClassName,
  tooltipStyle = false,
  alignOffset: _alignOffset,
  portalProps: _portalProps,
  children,
  ...props
}: PopoverPopupProps): React.ReactElement {
  return (
    <CuPopoverContent
      {...props}
      className={cn(
        tooltipStyle && "w-fit text-balance text-xs shadow-[var(--shadow-raised)]",
        viewportClassName && "p-0",
        className,
      )}
    >
      {viewportClassName ? <div className={cn("flex flex-col", viewportClassName)}>{children}</div> : children}
    </CuPopoverContent>
  );
}

export const PopoverContent = PopoverPopup;
