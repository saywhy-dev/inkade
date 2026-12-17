import React from "react";
import type { InkadeIconComponent, InkadeIconProps } from "./icon-types.ts";

function hasAccessibleName(props: InkadeIconProps): boolean {
  return (
    props.alt !== undefined ||
    props["aria-label"] !== undefined ||
    props["aria-labelledby"] !== undefined ||
    props.title !== undefined
  );
}

function mergeIconClassName(packClass: string, className: string | undefined): string {
  return className ? `inkade-icon ${packClass} ${className}` : `inkade-icon ${packClass}`;
}

function toSizeDimension(size: string | number): string {
  return typeof size === "number" ? `${size}px` : size;
}

type OptionalSvgSource<P> = React.ComponentType<P> &
  (Record<never, never> extends P ? object : never);

function renderAdaptedIcon<P>(
  Comp: OptionalSvgSource<P>,
  props: Record<string, unknown>,
): React.ReactElement {
  return React.createElement(Comp as React.ComponentType<Record<string, unknown>>, props);
}

export function adaptSolarIcon<P extends object>(
  Comp: OptionalSvgSource<P>,
  packClass = "inkade-icon--solar-linear",
  defaultStrokeWidth?: number,
): InkadeIconComponent {
  function AdaptedSolarIcon(props: InkadeIconProps): React.ReactElement {
    const { duotone: _duotone, className, title, strokeWidth, style, ...rest } = props;
    const accessible = hasAccessibleName(props);
    const resolvedStrokeWidth = strokeWidth ?? defaultStrokeWidth;
    // Prevent @solar-icons/react IconBase from injecting `fontSize: "var(--solar-size, 24px)"` when `size` is omitted,
    // without setting inline width/height so Tailwind `size-*` and `--cui-button-icon` always win.
    const resolvedStyle: React.CSSProperties | undefined =
      rest.size === undefined && !(style && "fontSize" in style)
        ? { ...style, fontSize: "inherit" }
        : style;
    return renderAdaptedIcon(Comp, {
      ...rest,
      ...(resolvedStyle !== undefined ? { style: resolvedStyle } : {}),
      ...(resolvedStrokeWidth !== undefined ? { strokeWidth: resolvedStrokeWidth } : {}),
      ...(title !== undefined && rest.alt === undefined ? { alt: title } : {}),
      ...(!accessible && rest["aria-hidden"] === undefined ? { "aria-hidden": true } : {}),
      className: mergeIconClassName(packClass, className),
    });
  }
  AdaptedSolarIcon.displayName = Comp.displayName ?? Comp.name ?? "SolarIcon";
  return AdaptedSolarIcon;
}

const DEFAULT_LUCIDE_STROKE_WIDTH = 1.75;
const EMPHASIS_LUCIDE_STROKE_WIDTH = 2.05;

export function adaptLucideIcon<P extends object>(
  Comp: OptionalSvgSource<P>,
): InkadeIconComponent {
  function AdaptedLucideIcon(props: InkadeIconProps): React.ReactElement {
    const { duotone, alt, title, strokeWidth, size, className, ...rest } = props;
    const accessible = hasAccessibleName(props);
    const resolvedLabel = rest["aria-label"] ?? alt ?? title;
    const resolvedStroke =
      strokeWidth ?? (duotone ? EMPHASIS_LUCIDE_STROKE_WIDTH : DEFAULT_LUCIDE_STROKE_WIDTH);
    return renderAdaptedIcon(Comp, {
      ...rest,
      size: size ?? "1em",
      strokeWidth: resolvedStroke,
      ...(resolvedLabel !== undefined ? { "aria-label": resolvedLabel } : {}),
      ...(!accessible && rest["aria-hidden"] === undefined ? { "aria-hidden": true } : {}),
      className: mergeIconClassName("inkade-icon--lucide", className),
    });
  }
  AdaptedLucideIcon.displayName = Comp.displayName ?? Comp.name ?? "LucideIcon";
  return AdaptedLucideIcon;
}

export function adaptPhosphorIcon<P extends object>(
  Comp: OptionalSvgSource<P>,
): InkadeIconComponent {
  function AdaptedPhosphorIcon(props: InkadeIconProps): React.ReactElement {
    const { duotone, strokeWidth: _strokeWidth, title, size, className, ...rest } = props;
    const accessible = hasAccessibleName(props);
    return renderAdaptedIcon(Comp, {
      ...rest,
      size: size ?? "1em",
      weight: duotone ? "duotone" : "regular",
      ...(title !== undefined && rest.alt === undefined ? { alt: title } : {}),
      ...(!accessible && rest["aria-hidden"] === undefined ? { "aria-hidden": true } : {}),
      className: mergeIconClassName("inkade-icon--phosphor", className),
    });
  }
  AdaptedPhosphorIcon.displayName = Comp.displayName ?? Comp.name ?? "PhosphorIcon";
  return AdaptedPhosphorIcon;
}

export function adaptPixelIcon<P extends object>(
  Comp: OptionalSvgSource<P>,
): InkadeIconComponent {
  function AdaptedPixelIcon(props: InkadeIconProps): React.ReactElement {
    const {
      size,
      color,
      strokeWidth: _strokeWidth,
      duotone: _duotone,
      alt,
      title,
      className,
      style,
      ...rest
    } = props;
    const accessible = hasAccessibleName(props);
    const resolvedLabel = rest["aria-label"] ?? alt ?? title;
    const mergedStyle: React.CSSProperties = { ...style };
    if (color !== undefined) {
      mergedStyle.color = color;
    }
    if (size !== undefined) {
      const dim = toSizeDimension(size);
      mergedStyle.width = dim;
      mergedStyle.height = dim;
    }
    return renderAdaptedIcon(Comp, {
      ...rest,
      width: size ?? "1em",
      height: size ?? "1em",
      shapeRendering: "crispEdges",
      ...(resolvedLabel !== undefined ? { "aria-label": resolvedLabel } : {}),
      ...(!accessible && rest["aria-hidden"] === undefined ? { "aria-hidden": true } : {}),
      ...(Object.keys(mergedStyle).length > 0 ? { style: mergedStyle } : {}),
      className: mergeIconClassName("inkade-icon--pixel", className),
    });
  }
  AdaptedPixelIcon.displayName = Comp.displayName ?? Comp.name ?? "PixelIcon";
  return AdaptedPixelIcon;
}
