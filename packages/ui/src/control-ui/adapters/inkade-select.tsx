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

type SelectSize = "sm" | "default" | "lg";

function toControlSize(size: SelectSize | undefined): "sm" | "md" | "lg" {
  if (size === "sm") return "sm";
  if (size === "lg") return "lg";
  return "md";
}

export const Select = CuSelect;

export function SelectTrigger({
  size,
  ...props
}: Omit<CuSelectTriggerProps, "size"> & { size?: SelectSize | undefined }): React.ReactElement {
  return <CuSelectTrigger {...props} size={toControlSize(size)} />;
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
