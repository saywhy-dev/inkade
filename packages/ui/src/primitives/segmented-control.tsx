"use client";

import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import * as React from "react";
import { getCssSize, getTransformScale, isSameRect, type RectLike } from "../lib/dom-measure.ts";
import { cn } from "../lib/utils.ts";

export type SegmentedControlSize = "xs" | "sm" | "default" | "md" | "lg";

/**
 * Item heights inside the track's 4px vertical chrome (`1px border + 1px p-px` on each side):
 * - `xs`: item 24/20px -> outer 28/24px (matches Button/Input `xs`)
 * - `sm`: item 28/24px -> outer 32/28px (matches Button/Input `sm`)
 * - `default` / `md`: item 32/28px -> outer 36/32px (matches Button/Input `default`)
 * - `lg`: item 36/32px -> outer 40/36px (matches Button/Input `lg`)
 */
export const segmentedControlItemSizeClassNames: Record<
  SegmentedControlSize,
  string
> = {
  xs: "h-6 px-[calc(--spacing(1.5)-1px)] text-[11px] sm:h-5 sm:text-[11px] [&_svg:not([class*='size-'])]:size-3 sm:[&_svg:not([class*='size-'])]:size-3",
  sm: "h-7 px-[calc(--spacing(2)-1px)] text-xs sm:h-6 sm:text-xs [&_svg:not([class*='size-'])]:size-3.5 sm:[&_svg:not([class*='size-'])]:size-3.5",
  default: "h-8 px-[calc(--spacing(2.5)-1px)] sm:h-7",
  md: "h-8 px-[calc(--spacing(2.5)-1px)] sm:h-7",
  lg: "h-9 px-[calc(--spacing(3)-1px)] sm:h-8",
};

export const segmentedControlItemLayoutClassName =
  "gap-1.5 [&_svg:not([class*='opacity-'])]:opacity-80 [&_svg:not([class*='size-'])]:size-4.5 sm:[&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:-mx-0.5 [&_svg]:shrink-0";

export const segmentedControlIndicatorSurfaceClassName =
  "rounded-[max(2px,calc(var(--radius-control)-2px))] border border-foreground/18 bg-background shadow-[0_1px_2px_rgba(0,0,0,0.09),0_1px_3px_rgba(0,0,0,0.05)] dark:border-foreground/22 dark:bg-popover dark:shadow-[0_1px_2px_rgba(0,0,0,0.42),inset_0_1px_0_color-mix(in_srgb,var(--foreground)_8%,transparent)]";

const SegmentedControlContext: React.Context<SegmentedControlSize> =
  React.createContext<SegmentedControlSize>("default");

export function SegmentedControl({
  className,
  children,
  render,
  size = "default",
  ...props
}: useRender.ComponentProps<"div"> & {
  size?: SegmentedControlSize;
}): React.ReactElement {
  const defaultProps = {
    children: (
      <>
        {children}
        <SegmentedControlIndicator />
      </>
    ),
    className: cn(
      "relative z-0 flex w-fit items-center justify-center gap-0.5 rounded-[var(--radius-control)] border border-border/80 bg-[color-mix(in_srgb,var(--foreground)_7.5%,var(--muted))] p-px [--inkade-touch-expand-block-pad:8px] [--inkade-touch-expand-inline-pad:1px]",
      className,
    ),
    "data-size": size,
    "data-slot": "segmented-control",
  };

  const element = useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render,
  });

  return (
    <SegmentedControlContext.Provider value={size}>
      {element}
    </SegmentedControlContext.Provider>
  );
}

export function SegmentedControlItem({
  className,
  pressed,
  render,
  size,
  ...props
}: useRender.ComponentProps<"button"> & {
  pressed?: boolean | undefined;
  size?: SegmentedControlSize;
}): React.ReactElement {
  const contextSize = React.useContext(SegmentedControlContext);
  const resolvedSize = size ?? contextSize;

  const rawDataPressed = (props as Record<string, unknown>)["data-pressed"];
  const hasExplicitPressed = pressed !== undefined;
  const inferredPressed =
    hasExplicitPressed
      ? pressed
      : "data-pressed" in props
        ? rawDataPressed !== undefined && rawDataPressed !== false
        : undefined;
  const shouldSyncAriaPressed =
    inferredPressed !== undefined &&
    props.role !== "radio" &&
    props.role !== "tab" &&
    props["aria-pressed"] === undefined;

  const defaultProps = {
    className: cn(
      "relative inline-flex shrink-0 cursor-pointer select-none items-center justify-center whitespace-nowrap rounded-[max(2px,calc(var(--radius-control)-2px))] border border-transparent font-medium text-[13px] text-muted-foreground outline-none transition-[color,background-color,border-color] hover:bg-transparent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--border-focus)] disabled:pointer-events-none disabled:opacity-64 data-disabled:pointer-events-none data-disabled:opacity-64",
      "data-pressed:border-foreground/18 data-pressed:bg-background data-pressed:font-semibold data-pressed:text-foreground data-pressed:shadow-[0_1px_2px_rgba(0,0,0,0.09),0_1px_3px_rgba(0,0,0,0.05)] dark:data-pressed:border-foreground/22 dark:data-pressed:bg-popover dark:data-pressed:shadow-[0_1px_2px_rgba(0,0,0,0.42),inset_0_1px_0_color-mix(in_srgb,var(--foreground)_8%,transparent)]",
      "aria-[pressed=true]:border-foreground/18 aria-[pressed=true]:bg-background aria-[pressed=true]:font-semibold aria-[pressed=true]:text-foreground aria-[pressed=true]:shadow-[0_1px_2px_rgba(0,0,0,0.09),0_1px_3px_rgba(0,0,0,0.05)] dark:aria-[pressed=true]:border-foreground/22 dark:aria-[pressed=true]:bg-popover dark:aria-[pressed=true]:shadow-[0_1px_2px_rgba(0,0,0,0.42),inset_0_1px_0_color-mix(in_srgb,var(--foreground)_8%,transparent)]",
      "aria-[current=page]:border-foreground/18 aria-[current=page]:bg-background aria-[current=page]:font-semibold aria-[current=page]:text-foreground aria-[current=page]:shadow-[0_1px_2px_rgba(0,0,0,0.09),0_1px_3px_rgba(0,0,0,0.05)] dark:aria-[current=page]:border-foreground/22 dark:aria-[current=page]:bg-popover dark:aria-[current=page]:shadow-[0_1px_2px_rgba(0,0,0,0.42),inset_0_1px_0_color-mix(in_srgb,var(--foreground)_8%,transparent)]",
      "[:has(>[data-slot=segmented-control-indicator]:not([hidden]))>&]:border-transparent! [:has(>[data-slot=segmented-control-indicator]:not([hidden]))>&]:bg-transparent! [:has(>[data-slot=segmented-control-indicator]:not([hidden]))>&]:shadow-none!",
      segmentedControlItemLayoutClassName,
      segmentedControlItemSizeClassNames[resolvedSize],
      className,
    ),
    "data-size": resolvedSize,
    "data-slot": "segmented-control-item",
    "data-touch-expand": "true",
    ...(shouldSyncAriaPressed ? { "aria-pressed": inferredPressed } : {}),
    ...(hasExplicitPressed ? { "data-pressed": pressed ? "" : undefined } : {}),
    ...(render ? {} : { type: "button" as const }),
  };

  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(defaultProps, props),
    render,
  });
}

const activeItemSelector =
  ':scope > [data-pressed], :scope > [aria-pressed="true"], :scope > [aria-current="page"]';

const observedAttributes: string[] = [
  "aria-current",
  "aria-pressed",
  "data-pressed",
];

const MAX_LAYOUT_ROUNDING_ERROR = 2;

function measureItem(item: HTMLElement, root: HTMLElement): RectLike {
  const { width, height } = getCssSize(item);
  const rootSize = getCssSize(root);
  const itemRect = item.getBoundingClientRect();
  const rootRect = root.getBoundingClientRect();
  const { scaleX, scaleY } = getTransformScale(root, rootSize, rootRect);

  const rectLeft =
    (itemRect.left - rootRect.left) / scaleX -
    root.clientLeft +
    root.scrollLeft;
  const rectTop =
    (itemRect.top - rootRect.top) / scaleY - root.clientTop + root.scrollTop;

  const isUndistorted =
    Math.abs(rectLeft - item.offsetLeft) <= MAX_LAYOUT_ROUNDING_ERROR &&
    Math.abs(rectTop - item.offsetTop) <= MAX_LAYOUT_ROUNDING_ERROR;

  return {
    height,
    left: isUndistorted ? rectLeft : item.offsetLeft,
    top: isUndistorted ? rectTop : item.offsetTop,
    width,
  };
}

function SegmentedControlIndicator(): React.ReactElement {
  const ref = React.useRef<HTMLSpanElement>(null);
  const [rect, setRect] = React.useState<RectLike | null>(null);

  React.useLayoutEffect(() => {
    const root = ref.current?.parentElement;
    if (!root) {
      return;
    }

    const update = (): void => {
      const item = root.querySelector<HTMLElement>(activeItemSelector);
      const next = item ? measureItem(item, root) : null;
      setRect((previous) => (isSameRect(previous, next) ? previous : next));
    };

    update();

    const resizeObserver = new ResizeObserver(update);
    const mutationObserver = new MutationObserver((records) => {
      if (records.some((record) => record.type === "childList")) {
        observeItems();
      }
      update();
    });
    const observeItems = (): void => {
      resizeObserver.disconnect();
      resizeObserver.observe(root);
      for (const child of root.children) {
        resizeObserver.observe(child);
        mutationObserver.observe(child, {
          attributeFilter: observedAttributes,
          attributes: true,
        });
      }
    };
    mutationObserver.observe(root, { childList: true });
    observeItems();

    return () => {
      resizeObserver.disconnect();
      mutationObserver.disconnect();
    };
  }, []);

  return (
    <span
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute top-0 left-0 -z-1 h-(--active-item-height) w-(--active-item-width) translate-x-(--active-item-left) translate-y-(--active-item-top) transition-[translate,transform] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] motion-reduce:transition-none",
        segmentedControlIndicatorSurfaceClassName,
      )}
      data-slot="segmented-control-indicator"
      hidden={!rect}
      ref={ref}
      style={
        {
          "--active-item-height": `${rect?.height ?? 0}px`,
          "--active-item-left": `${rect?.left ?? 0}px`,
          "--active-item-top": `${rect?.top ?? 0}px`,
          "--active-item-width": `${rect?.width ?? 0}px`,
        } as React.CSSProperties
      }
    />
  );
}
