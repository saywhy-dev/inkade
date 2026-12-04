"use client";

import {
  Select as CuSelect,
  SelectContent as CuSelectContent,
  SelectGroup as CuSelectGroup,
  SelectGroupLabel as CuSelectGroupLabel,
  SelectItem as CuSelectItem,
  SelectSeparator as CuSelectSeparator,
  SelectTrigger as CuSelectTrigger,
  SelectValue as CuSelectValue,
  type SelectContentProps as CuSelectContentProps,
  type SelectTriggerProps as CuSelectTriggerProps,
} from "@ctrl-ui/react/ui/select";
import type React from "react";
import { cn } from "../../lib/utils.ts";

type SelectSize = "sm" | "default" | "lg";

const SIZE_MAP: Readonly<
  Record<SelectSize, { readonly size: "sm" | "md" | "lg"; readonly className: string }>
> = {
  sm: { size: "sm", className: "h-8 sm:h-7" },
  default: { size: "md", className: "h-9 sm:h-8" },
  lg: { size: "lg", className: "h-9.5 sm:h-8.5" },
};

export const Select = CuSelect;

export function SelectTrigger({
  className,
  size = "default",
  ...props
}: Omit<CuSelectTriggerProps, "size"> & { size?: SelectSize | undefined }): React.ReactElement {
  const sizing = SIZE_MAP[size];
  return (
    <CuSelectTrigger
      {...props}
      className={cn(sizing.className, className)}
      size={sizing.size}
    />
  );
}

export const SelectValue = CuSelectValue;
export const SelectItem = CuSelectItem;
export const SelectGroup = CuSelectGroup;
export const SelectGroupLabel = CuSelectGroupLabel;
export const SelectSeparator = CuSelectSeparator;

export type SelectPopupProps = Omit<CuSelectContentProps, "ref"> & {
  portalProps?: unknown;
  anchor?: unknown;
  matchTriggerWidth?: boolean | undefined;
};

/** Inkade calls this `SelectPopup`; Control UI calls it `SelectContent`. */
export function SelectPopup({ portalProps: _portalProps, anchor: _anchor, ...props }: SelectPopupProps): React.ReactElement {
  return <CuSelectContent {...props} />;
}

export const SelectContent = SelectPopup;
