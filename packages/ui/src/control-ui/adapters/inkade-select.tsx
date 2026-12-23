"use client";

import { Select as BaseSelect } from "@base-ui/react/select";
import { useSkin } from "@ctrl-ui/react/skin-provider";
import {
  Select as CuSelect,
  SelectGroup as CuSelectGroup,
  SelectGroupLabel as CuSelectGroupLabel,
  SelectItem as CuSelectItem,
  SelectSeparator as CuSelectSeparator,
  SelectTrigger as CuSelectTrigger,
  SelectValue as CuSelectValue,
  type SelectContentProps as CuSelectContentProps,
  type SelectProps as CuSelectProps,
  type SelectTriggerProps as CuSelectTriggerProps,
} from "@ctrl-ui/react/ui/select";
import type React from "react";
import { useId } from "react";
import {
  DEFAULT_COLLISION_PADDING,
  InkadeOverlayAnchorProvider,
  splitInkadePortalScopeAttrs,
  useRegisterOverlayTriggerRef,
} from "../../lib/overlay-scope-core.tsx";
import { useInkadePortalScope } from "../../lib/overlay-scope.tsx";
import { cn } from "../../lib/utils.ts";
import { ScrollArea } from "./inkade-scroll-area.tsx";

type SelectSize = "xs" | "sm" | "default" | "lg";

const SIZE_MAP: Readonly<
  Record<SelectSize, { readonly size: "sm" | "md" | "lg"; readonly className: string }>
> = {
  xs: { size: "sm", className: "h-7 text-xs sm:h-6" },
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

export function Select<TValue extends string = string>(
  props: CuSelectProps<TValue>,
): React.ReactElement {
  return (
    <InkadeOverlayAnchorProvider>
      <CuSelect<TValue> {...props} />
    </InkadeOverlayAnchorProvider>
  );
}

export function SelectTrigger({
  className,
  size = "default",
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  children,
  ref,
  ...props
}: Omit<CuSelectTriggerProps, "size"> & {
  size?: SelectSize | undefined;
  ref?: React.Ref<HTMLButtonElement> | undefined;
}): React.ReactElement {
  const sizing = SIZE_MAP[size];
  const fallbackLabelId = useId();
  const hasExplicitName = Boolean(ariaLabel || ariaLabelledBy);
  const triggerRef = useRegisterOverlayTriggerRef(ref);
  const sizingClassName = hasExplicitHeightClass(className)
    ? stripHeightClasses(sizing.className)
    : sizing.className;
  return (
    <CuSelectTrigger
      {...props}
      aria-label={ariaLabel}
      aria-labelledby={hasExplicitName ? ariaLabelledBy : fallbackLabelId}
      className={cn(sizingClassName, className)}
      ref={triggerRef}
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
  readonly collisionAvoidance?: BaseSelect.Positioner.Props["collisionAvoidance"];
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

function renderListAsScrollViewport(
  viewportProps: React.HTMLAttributes<HTMLDivElement>,
): React.ReactElement {
  return <BaseSelect.List {...viewportProps} />;
}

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
  collisionPadding = DEFAULT_COLLISION_PADDING,
  collisionAvoidance,
  style,
  ...props
}: SelectPopupProps): React.ReactElement {
  const skin = useSkin();
  const { scopeAttrs, popupZStyle } = useInkadePortalScope({
    anchor: portalContainer,
  });
  const { sepiaClassName, dataAttrs, portalProps } = splitInkadePortalScopeAttrs(scopeAttrs);

  return (
    <BaseSelect.Portal
      {...(portalContainer !== undefined ? { container: portalContainer } : {})}
      {...portalProps}
    >
      <BaseSelect.Positioner
        {...dataAttrs}
        align={align}
        alignItemWithTrigger={alignItemWithTrigger ?? skin.selectAlignItemWithTrigger ?? false}
        alignOffset={alignOffset}
        className="z-[var(--z-popup)]"
        collisionAvoidance={collisionAvoidance}
        collisionBoundary={collisionBoundary}
        collisionPadding={collisionPadding}
        side={side}
        sideOffset={sideOffset}
        style={popupZStyle}
      >
        <BaseSelect.Popup
          data-control-family="popup"
          data-control-ui="select"
          data-popup-kind="select"
          data-popup-part="list-surface"
          data-slot="content"
          data-surface="floating"
          {...dataAttrs}
          {...props}
          className={cn(
            "grid min-w-[var(--anchor-width)] grid-rows-[minmax(0,1fr)]",
            sepiaClassName,
            className,
          )}
          style={style}
        >
          <ScrollArea
            lockAxis="x"
            scrollbarGutter="stable"
            viewportProps={{ render: renderListAsScrollViewport }}
          >
            {children}
          </ScrollArea>
        </BaseSelect.Popup>
      </BaseSelect.Positioner>
    </BaseSelect.Portal>
  );
}

