"use client";

import { Select as BaseSelect } from "@base-ui/react/select";
import { useSkin } from "@ctrl-ui/react/skin-provider";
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
import { useId } from "react";
import { cn } from "../../lib/utils.ts";
import { ScrollArea } from "./inkade-scroll-area.tsx";

type SelectSize = "xs" | "sm" | "default" | "lg";

const SIZE_MAP: Readonly<
  Record<SelectSize, { readonly size: "sm" | "md" | "lg"; readonly className: string }>
> = {
  xs: { size: "sm", className: "h-6 text-[11px]" },
  sm: { size: "sm", className: "h-8 sm:h-7" },
  default: { size: "md", className: "h-9 sm:h-8" },
  lg: { size: "lg", className: "h-10 sm:h-9" },
};

const HEIGHT_CLASS_TOKEN_RE = /^(?:[a-z0-9-]+:)*h-(?:\d+(?:\.\d+)?|\[[^\]]+\])$/;

function hasExplicitHeightClass(className: string | undefined): boolean {
  if (!className) return false;
  return className
    .trim()
    .split(/\s+/)
    .some((token) => HEIGHT_CLASS_TOKEN_RE.test(token));
}

function stripHeightClasses(className: string): string {
  return className
    .split(/\s+/)
    .filter((token) => token.length > 0 && !HEIGHT_CLASS_TOKEN_RE.test(token))
    .join(" ");
}

export const Select = CuSelect;

export function SelectTrigger({
  className,
  size = "default",
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  children,
  ...props
}: Omit<CuSelectTriggerProps, "size"> & { size?: SelectSize | undefined }): React.ReactElement {
  const sizing = SIZE_MAP[size];
  const fallbackLabelId = useId();
  const hasExplicitName = Boolean(ariaLabel || ariaLabelledBy);
  const sizingClassName = hasExplicitHeightClass(className)
    ? stripHeightClasses(sizing.className)
    : sizing.className;
  return (
    <CuSelectTrigger
      {...props}
      aria-label={ariaLabel}
      aria-labelledby={hasExplicitName ? ariaLabelledBy : fallbackLabelId}
      className={cn(sizingClassName, className)}
      size={sizing.size}
    >
      {hasExplicitName ? (
        children
      ) : (
        <span className="inline-flex min-w-0 items-center gap-[inherit]" id={fallbackLabelId}>
          {children}
        </span>
      )}
    </CuSelectTrigger>
  );
}

export const SelectValue = CuSelectValue;
export const SelectItem = CuSelectItem;
export const SelectGroup = CuSelectGroup;
export const SelectGroupLabel = CuSelectGroupLabel;
export const SelectSeparator = CuSelectSeparator;

export type SelectPopupProps = Omit<CuSelectContentProps, "ref"> & {
  /**
   * Optional Portal container (e.g. a Fullscreen API root element) so Select
   * popups stay visible inside top-layer fullscreen stages.
   */
  readonly portalContainer?:
    | HTMLElement
    | null
    | React.RefObject<HTMLElement | null>
    | undefined;
};

/** Inkade calls this `SelectPopup`; Control UI calls it `SelectContent`. */
export function SelectPopup({
  portalContainer,
  className,
  children,
  alignItemWithTrigger,
  side = "bottom",
  sideOffset = 6,
  align = "start",
  alignOffset,
  collisionBoundary,
  collisionPadding,
  ...props
}: SelectPopupProps): React.ReactElement {
  const skin = useSkin();
  if (portalContainer !== undefined) {
    return (
      <BaseSelect.Portal container={portalContainer}>
        <BaseSelect.Positioner
          align={align}
          alignItemWithTrigger={alignItemWithTrigger ?? skin.selectAlignItemWithTrigger ?? false}
          alignOffset={alignOffset}
          className="z-[var(--z-popup)]"
          collisionBoundary={collisionBoundary}
          collisionPadding={collisionPadding}
          data-skin={skin.id || undefined}
          side={side}
          sideOffset={sideOffset}
        >
          <BaseSelect.Popup
            className={cn(
              "grid min-w-[var(--anchor-width)] grid-rows-[minmax(0,1fr)]",
              className,
            )}
            data-control-family="popup"
            data-control-ui="select"
            data-popup-kind="select"
            data-popup-part="list-surface"
            data-slot="content"
            data-surface="floating"
            {...props}
          >
            <ScrollArea className="max-h-72">
              <BaseSelect.List>{children}</BaseSelect.List>
            </ScrollArea>
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    );
  }
  return (
    <CuSelectContent
      align={align}
      alignItemWithTrigger={alignItemWithTrigger}
      alignOffset={alignOffset}
      className={className}
      collisionBoundary={collisionBoundary}
      collisionPadding={collisionPadding}
      side={side}
      sideOffset={sideOffset}
      {...props}
    >
      {children}
    </CuSelectContent>
  );
}

