"use client";

import {
  Input as CuInput,
  type InputProps as CuInputProps,
} from "@ctrl-ui/react/ui/input";
import {
  InputGroup,
  InputGroupAddon,
} from "@ctrl-ui/react/ui/input-group";
import type * as React from "react";
import { cn } from "../../lib/utils.ts";

export type InputSize = "xs" | "sm" | "default" | "lg";

type CuInputSize = "xs" | "sm" | "md" | "lg";

/** Inkade's pre-Control-UI density ramp, kept so 68 call sites do not resize. */
const SIZE_MAP: Readonly<
  Record<InputSize, { readonly size: CuInputSize; readonly box: string; readonly text: string }>
> = {
  xs: {
    size: "xs",
    box: "h-7 px-[calc(--spacing(2)-1px)] sm:h-6",
    text: "text-xs",
  },
  sm: {
    size: "sm",
    box: "h-8 px-[calc(--spacing(2.5)-1px)] sm:h-7",
    text: "text-sm",
  },
  default: {
    size: "md",
    box: "h-9 px-[calc(--spacing(3)-1px)] sm:h-8",
    text: "text-base sm:text-sm",
  },
  lg: {
    size: "lg",
    box: "h-10 px-[calc(--spacing(3.5)-1px)] sm:h-9",
    text: "text-base sm:text-sm",
  },
};

export type InputProps = Omit<CuInputProps, "size"> & {
  size?: InputSize | number | undefined;
  unstyled?: boolean | undefined;
  nativeInput?: boolean | undefined;
  startAddon?: React.ReactNode;
  endAddon?: React.ReactNode;
};

export function Input({
  className,
  size = "default",
  unstyled = false,
  nativeInput = false,
  startAddon,
  endAddon,
  ...props
}: InputProps): React.ReactElement {
  const isNumericSize = typeof size === "number";
  const sizing = SIZE_MAP[isNumericSize ? "default" : size];
  const nativeSize = isNumericSize ? { size } : undefined;
  const hasAddon = Boolean(startAddon || endAddon);

  if (hasAddon) {
    return (
      <InputGroup
        className={
          unstyled
            ? className
            : cn(sizing.box, sizing.text, startAddon && "ps-0", endAddon && "pe-0", className)
        }
        size={sizing.size}
      >
        {startAddon ? (
          <InputGroupAddon
            aria-hidden="true"
            className="ps-2 text-muted-foreground [&_svg:not([class*='size-'])]:size-3.5"
          >
            {startAddon}
          </InputGroupAddon>
        ) : null}
        <CuInput className="px-0" size={sizing.size} {...props} />
        {endAddon ? (
          <InputGroupAddon className="pe-1.5 text-muted-foreground">{endAddon}</InputGroupAddon>
        ) : null}
      </InputGroup>
    );
  }

  if (unstyled || nativeInput) {
    return (
      <input
        className={cn(
          "w-full min-w-0 bg-transparent outline-none placeholder:text-muted-foreground",
          unstyled ? undefined : cn(sizing.box, sizing.text),
          className,
        )}
        data-slot="input"
        {...nativeSize}
        {...props}
      />
    );
  }

  return (
    <CuInput
      className={cn(sizing.box, sizing.text, className)}
      size={sizing.size}
      {...props}
    />
  );
}
