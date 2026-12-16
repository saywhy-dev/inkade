"use client";

import {
  Textarea as ControlTextarea,
  type TextareaProps as ControlTextareaProps,
} from "@ctrl-ui/react/ui/textarea";
import type * as React from "react";
import { cn } from "../../lib/utils.ts";

/** Inkade's pre-Control-UI Textarea contract, forwarded onto the CU textarea. */
export type TextareaProps = ControlTextareaProps & {
  size?: "sm" | "default" | "lg" | number;
  unstyled?: boolean;
};

const SIZE_CLASS: Record<"sm" | "default" | "lg", string> = {
  sm: "min-h-16.5 px-[calc(--spacing(2.5)-1px)] py-1 text-sm",
  default: "min-h-17.5 px-[calc(--spacing(3)-1px)] py-1.5 text-base sm:text-sm",
  lg: "min-h-18.5 px-[calc(--spacing(3.5)-1px)] py-2 text-base sm:text-sm",
};

export function Textarea({
  className,
  size = "default",
  unstyled = false,
  ...props
}: TextareaProps): React.ReactElement {
  const sizeClass =
    size === "sm" || size === "default" || size === "lg" ? SIZE_CLASS[size] : undefined;

  if (unstyled) {
    return (
      <textarea
        className={cn(
          "field-sizing-content w-full min-w-0 resize-none bg-transparent text-foreground outline-none placeholder:text-muted-foreground",
          sizeClass ?? "min-h-17.5",
          className,
        )}
        data-slot="textarea"
        {...props}
      />
    );
  }

  return <ControlTextarea className={cn(sizeClass, className)} {...props} />;
}
