"use client";

import { Autocomplete as AutocompletePrimitive } from "@base-ui/react/autocomplete";
import { ChevronsUpDownIcon, CloseIcon } from "../icons/index.ts";
import React from "react";
import {
  DEFAULT_COLLISION_PADDING,
  InkadeOverlayAnchorProvider,
  splitInkadePortalScopeAttrs,
  useRegisterOverlayTriggerRef,
} from "../lib/overlay-scope-core.tsx";
import { useInkadePortalScope } from "../lib/overlay-scope.tsx";
import { cn } from "../lib/utils.ts";
import { GLIDE_HIGHLIGHT_SUPPRESS_CLASS, GlideHighlight } from "./glide-highlight.tsx";
import { Input } from "../control-ui/adapters/inkade-input.tsx";
import { ScrollArea } from "../control-ui/adapters/inkade-scroll-area.tsx";

export const Autocomplete: typeof AutocompletePrimitive.Root = (
  props: React.ComponentProps<typeof AutocompletePrimitive.Root>,
): React.ReactElement => (
  <InkadeOverlayAnchorProvider>
    {React.createElement(AutocompletePrimitive.Root, props)}
  </InkadeOverlayAnchorProvider>
);

function resolveTrailingControlSizeClass(size: "sm" | "default" | "lg" | number): string {
  if (size === "sm") return "end-0.5 size-7 sm:size-6";
  if (size === "lg") return "end-0.5 size-9 sm:size-8";
  return "end-0.5 size-8 sm:size-7";
}

export function AutocompleteInput({
  className,
  showTrigger = false,
  showClear = false,
  startAddon,
  size,
  triggerProps,
  clearProps,
  ref,
  ...props
}: Omit<AutocompletePrimitive.Input.Props, "size"> & {
  showTrigger?: boolean;
  showClear?: boolean;
  startAddon?: React.ReactNode;
  size?: "sm" | "default" | "lg" | number;
  ref?: React.Ref<HTMLInputElement>;
  triggerProps?: AutocompletePrimitive.Trigger.Props;
  clearProps?: AutocompletePrimitive.Clear.Props;
}): React.ReactElement {
  const sizeValue = size ?? "default";
  const registeredInputRef = useRegisterOverlayTriggerRef(ref);

  return (
    <AutocompletePrimitive.InputGroup
      className="relative not-has-[>*.w-full]:w-fit w-full text-foreground has-disabled:opacity-64"
      data-slot="autocomplete-input-group"
    >
      {startAddon && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 start-px z-10 flex items-center ps-[calc(--spacing(3)-1px)] opacity-80 has-[+[data-size=sm]]:ps-[calc(--spacing(2.5)-1px)] [&_svg:not([class*='size-'])]:size-4.5 sm:[&_svg:not([class*='size-'])]:size-4 [&_svg]:-mx-0.5"
          data-slot="autocomplete-start-addon"
        >
          {startAddon}
        </div>
      )}
      <AutocompletePrimitive.Input
        className={cn(
          startAddon &&
            "data-[size=sm]:*:data-[slot=autocomplete-input]:ps-[calc(--spacing(7.5)-1px)] *:data-[slot=autocomplete-input]:ps-[calc(--spacing(8.5)-1px)] sm:data-[size=sm]:*:data-[slot=autocomplete-input]:ps-[calc(--spacing(7)-1px)] sm:*:data-[slot=autocomplete-input]:ps-[calc(--spacing(8)-1px)]",
          sizeValue === "sm"
            ? "has-[+[data-slot=autocomplete-trigger],+[data-slot=autocomplete-clear]]:*:data-[slot=autocomplete-input]:pe-6.5"
            : "has-[+[data-slot=autocomplete-trigger],+[data-slot=autocomplete-clear]]:*:data-[slot=autocomplete-input]:pe-7",
          className,
        )}
        data-inkade-field="surface"
        data-slot="autocomplete-input"
        ref={registeredInputRef}
        render={<Input nativeInput size={sizeValue} />}
        {...props}
      />
      {showTrigger && (
        <AutocompleteTrigger
          className={cn(
            "absolute top-1/2 inline-flex shrink-0 -translate-y-1/2 cursor-pointer items-center justify-center rounded-[var(--radius-control)] border border-transparent opacity-80 outline-none transition-colors pointer-coarse:after:absolute pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--border-focus)] has-[+[data-slot=autocomplete-clear]]:hidden [&_svg:not([class*='size-'])]:size-4.5 sm:[&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
            resolveTrailingControlSizeClass(sizeValue),
          )}
          {...triggerProps}
        >
          <AutocompletePrimitive.Icon data-slot="autocomplete-icon">
            <ChevronsUpDownIcon />
          </AutocompletePrimitive.Icon>
        </AutocompleteTrigger>
      )}
      {showClear && (
        <AutocompleteClear
          className={cn(
            "absolute top-1/2 inline-flex shrink-0 -translate-y-1/2 cursor-pointer items-center justify-center rounded-[var(--radius-control)] border border-transparent opacity-80 outline-none transition-colors pointer-coarse:after:absolute pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--border-focus)] [&_svg:not([class*='size-'])]:size-4.5 sm:[&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
            resolveTrailingControlSizeClass(sizeValue),
          )}
          {...clearProps}
        >
          <CloseIcon />
        </AutocompleteClear>
      )}
    </AutocompletePrimitive.InputGroup>
  );
}

export function AutocompletePopup({
  className,
  children,
  side = "bottom",
  sideOffset = 4,
  alignOffset,
  align = "start",
  collisionPadding = DEFAULT_COLLISION_PADDING,
  collisionBoundary,
  collisionAvoidance,
  anchor,
  portalProps,
  style,
  ...props
}: AutocompletePrimitive.Popup.Props & {
  align?: AutocompletePrimitive.Positioner.Props["align"];
  sideOffset?: AutocompletePrimitive.Positioner.Props["sideOffset"];
  alignOffset?: AutocompletePrimitive.Positioner.Props["alignOffset"];
  side?: AutocompletePrimitive.Positioner.Props["side"];
  collisionPadding?: AutocompletePrimitive.Positioner.Props["collisionPadding"];
  collisionBoundary?: AutocompletePrimitive.Positioner.Props["collisionBoundary"];
  collisionAvoidance?: AutocompletePrimitive.Positioner.Props["collisionAvoidance"];
  anchor?: AutocompletePrimitive.Positioner.Props["anchor"];
  portalProps?: AutocompletePrimitive.Portal.Props;
}): React.ReactElement {
  const anchorEl = anchor && typeof anchor === "object" && "current" in anchor ? anchor.current : anchor;
  const { scopeAttrs, popupZStyle } = useInkadePortalScope({
    anchor: typeof Element !== "undefined" && anchorEl instanceof Element ? (anchorEl as HTMLElement) : null,
  });
  const { sepiaClassName, dataAttrs, portalProps: scopePortalProps } = splitInkadePortalScopeAttrs(scopeAttrs);
  const mergedPortalClassName = cn(scopePortalProps.className, portalProps?.className) || undefined;

  return (
    <AutocompletePrimitive.Portal
      {...scopePortalProps}
      {...portalProps}
      {...(mergedPortalClassName ? { className: mergedPortalClassName } : {})}
    >
      <AutocompletePrimitive.Positioner
        {...dataAttrs}
        align={align}
        alignOffset={alignOffset}
        anchor={anchor}
        className="z-[var(--z-popup)] select-none"
        collisionAvoidance={collisionAvoidance}
        collisionBoundary={collisionBoundary}
        collisionPadding={collisionPadding}
        data-control-family="popup"
        data-popup-kind="autocomplete"
        data-slot="autocomplete-positioner"
        side={side}
        sideOffset={sideOffset}
        style={popupZStyle}
      >
        <span
          className={cn(
            "relative flex max-h-full min-w-(--anchor-width) max-w-(--available-width) origin-(--transform-origin) rounded-[var(--radius-popover)] border border-[var(--border-overlay)] bg-popover shadow-[var(--inkade-shadow-overlay)] transition-[scale,opacity] duration-[var(--duration-fast)] ease-[var(--ease-out-strong)]",
            sepiaClassName,
            className,
          )}
        >
          <AutocompletePrimitive.Popup
            data-control-family="popup"
            data-popup-kind="autocomplete"
            data-slot="autocomplete-popup"
            data-surface="floating"
            {...dataAttrs}
            className={cn(
              "flex max-h-[min(var(--available-height),23rem)] flex-1 flex-col text-foreground",
              sepiaClassName,
            )}
            style={style}
            {...props}
          >
            {children}
          </AutocompletePrimitive.Popup>
        </span>
      </AutocompletePrimitive.Positioner>
    </AutocompletePrimitive.Portal>
  );
}

export function AutocompleteItem({
  className,
  children,
  ...props
}: AutocompletePrimitive.Item.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.Item
      className={cn(
        "relative z-10 flex min-h-8 cursor-default select-none items-center rounded-[var(--radius-menu-item)] px-2 py-1 text-base outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--border-focus)] data-disabled:pointer-events-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:opacity-64 sm:min-h-7 sm:text-sm",
        GLIDE_HIGHLIGHT_SUPPRESS_CLASS,
        className,
      )}
      data-slot="autocomplete-item"
      {...props}
    >
      {children}
    </AutocompletePrimitive.Item>
  );
}

export function AutocompleteSeparator({
  className,
  ...props
}: AutocompletePrimitive.Separator.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.Separator
      className={cn("mx-2 my-1 h-px bg-border last:hidden", className)}
      data-slot="autocomplete-separator"
      {...props}
    />
  );
}

export function AutocompleteGroup({
  className,
  ...props
}: AutocompletePrimitive.Group.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.Group
      className={cn("[[role=group]+&]:mt-1.5", className)}
      data-slot="autocomplete-group"
      {...props}
    />
  );
}

export function AutocompleteGroupLabel({
  className,
  ...props
}: AutocompletePrimitive.GroupLabel.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.GroupLabel
      className={cn(
        "px-2 py-1.5 font-medium text-muted-foreground text-xs",
        className,
      )}
      data-slot="autocomplete-group-label"
      {...props}
    />
  );
}

export function AutocompleteEmpty({
  className,
  ...props
}: AutocompletePrimitive.Empty.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.Empty
      className={cn(
        "not-empty:p-2 text-center text-base text-muted-foreground sm:text-sm",
        className,
      )}
      data-slot="autocomplete-empty"
      {...props}
    />
  );
}

export function AutocompleteRow({
  className,
  ...props
}: AutocompletePrimitive.Row.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.Row
      className={className}
      data-slot="autocomplete-row"
      {...props}
    />
  );
}

export const AutocompleteValue: typeof AutocompletePrimitive.Value =
  AutocompletePrimitive.Value;

export function AutocompleteList({
  className,
  children,
  ...props
}: AutocompletePrimitive.List.Props): React.ReactElement {
  return (
    <ScrollArea lockAxis="x" opticalFade overscrollContain scrollbarGutter>
      <AutocompletePrimitive.List
        className={cn(
          "not-empty:scroll-py-1 not-empty:p-1 in-data-has-overflow-y:pe-3",
          className,
        )}
        data-slot="autocomplete-list"
        {...props}
      >
        {typeof children === "function" ? (
          children
        ) : (
          <GlideHighlight
            className="flex flex-col gap-0.5"
            highlightClassName="rounded-[var(--radius-menu-item)] bg-accent"
            mode="highlighted"
          >
            {children}
          </GlideHighlight>
        )}
      </AutocompletePrimitive.List>
    </ScrollArea>
  );
}

export function AutocompleteClear({
  className,
  ...props
}: AutocompletePrimitive.Clear.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.Clear
      className={cn(
        "absolute end-0.5 top-1/2 inline-flex size-8 shrink-0 -translate-y-1/2 cursor-pointer items-center justify-center rounded-[var(--radius-control)] border border-transparent opacity-80 outline-none transition-[color,background-color,box-shadow,opacity] pointer-coarse:after:absolute pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--border-focus)] sm:size-7 [&_svg:not([class*='size-'])]:size-4.5 sm:[&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
        className,
      )}
      data-slot="autocomplete-clear"
      {...props}
    >
      <CloseIcon />
    </AutocompletePrimitive.Clear>
  );
}

export function AutocompleteStatus({
  className,
  ...props
}: AutocompletePrimitive.Status.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.Status
      className={cn(
        "px-3 py-2 font-medium text-muted-foreground text-xs empty:m-0 empty:p-0",
        className,
      )}
      data-slot="autocomplete-status"
      {...props}
    />
  );
}

export const AutocompleteCollection: typeof AutocompletePrimitive.Collection =
  AutocompletePrimitive.Collection;

export function AutocompleteTrigger({
  className,
  children,
  ...props
}: AutocompletePrimitive.Trigger.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.Trigger
      className={className}
      data-slot="autocomplete-trigger"
      {...props}
    >
      {children}
    </AutocompletePrimitive.Trigger>
  );
}

export const useAutocompleteFilter: typeof AutocompletePrimitive.useFilter =
  AutocompletePrimitive.useFilter;

export { AutocompletePrimitive };
