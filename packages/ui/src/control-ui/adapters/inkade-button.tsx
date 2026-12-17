"use client";

import {
  Button as CuButton,
  ButtonLabel as CuButtonLabel,
  type ButtonProps as CuButtonProps,
  type ButtonLabelProps as CuButtonLabelProps,
  type ButtonSize as CuButtonSize,
  type ButtonTone as CuButtonTone,
  type ButtonVariant as CuButtonVariant,
} from "@ctrl-ui/react/ui/button";
import type * as React from "react";
import { cn } from "../../lib/utils.ts";
import { Spinner } from "./inkade-spinner.tsx";

export type ButtonVariant =
  | "default"
  | "destructive"
  | "destructive-outline"
  | "outline"
  | "secondary"
  | "ghost"
  | "link";

export type ButtonSize =
  | "xs"
  | "sm"
  | "default"
  | "lg"
  | "xl"
  | "icon"
  | "icon-xs"
  | "icon-sm"
  | "icon-lg"
  | "icon-xl";

type VariantMapping = { readonly variant: CuButtonVariant; readonly tone: CuButtonTone };

const VARIANT_MAP: Readonly<Record<ButtonVariant, VariantMapping>> = {
  default: { variant: "solid", tone: "primary" },
  destructive: { variant: "solid", tone: "danger" },
  "destructive-outline": { variant: "surface", tone: "danger" },
  outline: { variant: "surface", tone: "neutral" },
  secondary: { variant: "surface", tone: "neutral" },
  ghost: { variant: "ghost", tone: "neutral" },
  link: { variant: "link", tone: "neutral" },
};

const SVG_CLASSES =
  "[&_svg:not([class*='opacity-'])]:opacity-80 [&_svg]:pointer-events-none [&>svg]:-mx-0.5 [&_svg]:shrink-0";

/** Inkade's pre-Control-UI density ramp, kept so 143 call sites do not resize. */
const SIZE_MAP: Readonly<
  Record<ButtonSize, { readonly size: CuButtonSize; readonly iconOnly: boolean; readonly className: string }>
> = {
  xs: {
    size: "xs",
    iconOnly: false,
    className:
      "h-7 gap-1 px-[calc(--spacing(2)-1px)] text-sm sm:h-6 sm:text-xs [&_[data-control-ui=kbd]]:h-4 [&_[data-control-ui=kbd]]:min-w-4 [&_[data-control-ui=kbd]]:px-1 [&_[data-control-ui=kbd]]:text-[11px]",
  },
  sm: { size: "sm", iconOnly: false, className: "h-8 gap-1.5 px-[calc(--spacing(2.5)-1px)] sm:h-7" },
  default: { size: "md", iconOnly: false, className: "h-9 gap-2 px-[calc(--spacing(3)-1px)] sm:h-8" },
  lg: { size: "lg", iconOnly: false, className: "h-10 gap-2 px-[calc(--spacing(3.5)-1px)] sm:h-9" },
  xl: {
    size: "lg",
    iconOnly: false,
    className:
      "h-11 gap-2 px-[calc(--spacing(4)-1px)] text-lg sm:h-10 sm:text-base [&_svg:not([class*='size-'])]:size-5 sm:[&_svg:not([class*='size-'])]:size-4.5",
  },
  icon: { size: "md", iconOnly: true, className: "size-9 sm:size-8" },
  "icon-xs": {
    size: "xs",
    iconOnly: true,
    className: "size-7 sm:size-6",
  },
  "icon-sm": { size: "sm", iconOnly: true, className: "size-8 sm:size-7" },
  "icon-lg": { size: "lg", iconOnly: true, className: "size-10 sm:size-9" },
  "icon-xl": {
    size: "lg",
    iconOnly: true,
    className:
      "size-11 sm:size-10 [&_svg:not([class*='size-'])]:size-5 sm:[&_svg:not([class*='size-'])]:size-4.5",
  },
};

export type ButtonProps = Omit<CuButtonProps, "variant" | "size" | "tone" | "iconOnly"> & {
  variant?: ButtonVariant | undefined;
  size?: ButtonSize | undefined;
  loading?: boolean | undefined;
};

function resolveAppearance(
  variant: ButtonVariant | undefined,
  size: ButtonSize | undefined,
): { variant: CuButtonVariant; tone: CuButtonTone; size: CuButtonSize; iconOnly: boolean; className: string } {
  const mapping = VARIANT_MAP[variant ?? "default"];
  const sizing = SIZE_MAP[size ?? "default"];
  return {
    variant: mapping.variant,
    tone: mapping.tone,
    size: sizing.size,
    iconOnly: sizing.iconOnly,
    className: sizing.className,
  };
}

export function Button({
  className,
  variant,
  size,
  loading = false,
  disabled,
  type,
  render,
  children,
  ...props
}: ButtonProps): React.ReactElement {
  const appearance = resolveAppearance(variant, size);

  return (
    <CuButton
      {...props}
      className={cn(
        "relative cursor-pointer data-loading:select-none",
        SVG_CLASSES,
        appearance.className,
        className,
      )}
      data-inkade-variant={variant ?? "default"}
      data-loading={loading ? "" : undefined}
      disabled={loading || disabled}
      aria-disabled={loading || undefined}
      iconOnly={appearance.iconOnly}
      {...(render ? { render } : {})}
      size={appearance.size}
      tone={appearance.tone}
      type={render ? undefined : (type ?? "button")}
      variant={appearance.variant}
    >
      {loading ? (
        <>
          <span
            aria-hidden="true"
            className="invisible inline-flex min-w-0 items-center justify-center gap-[inherit]"
          >
            {children}
          </span>
          <span
            className="pointer-events-none absolute inset-0 inline-flex items-center justify-center"
            data-slot="button-loading-indicator"
          >
            <Spinner className="size-[var(--cui-button-icon)]" size="xs" />
          </span>
        </>
      ) : (
        children
      )}
    </CuButton>
  );
}

export type ButtonLabelProps = Omit<
  CuButtonLabelProps,
  "variant" | "size" | "tone" | "iconOnly"
> & {
  variant?: ButtonVariant | undefined;
  size?: ButtonSize | undefined;
};

/** Control UI's label-styled button surface (used for file inputs and chips). */
export function ButtonLabel({
  className,
  variant,
  size,
  ...props
}: ButtonLabelProps): React.ReactElement {
  const appearance = resolveAppearance(variant, size);
  return (
    <CuButtonLabel
      {...props}
      className={cn("cursor-pointer", SVG_CLASSES, appearance.className, className)}
      data-inkade-variant={variant ?? "default"}
      iconOnly={appearance.iconOnly}
      size={appearance.size}
      tone={appearance.tone}
      variant={appearance.variant}
    />
  );
}
