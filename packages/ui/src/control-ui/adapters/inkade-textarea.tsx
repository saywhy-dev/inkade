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

const SIZE_CLASS: Record<"sm" | "lg", string> = {
  sm: "min-h-16.5 px-2.5 py-1",
  lg: "min-h-18.5 px-3 py-2",
};

export function Textarea({
  className,
  size = "default",
  unstyled = false,
  ...props
}: TextareaProps): React.ReactElement {
  const sizeClass = size === "sm" || size === "lg" ? SIZE_CLASS[size] : undefined;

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
