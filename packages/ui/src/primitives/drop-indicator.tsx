import type React from "react";
import { cn } from "../lib/utils.ts";

export type DropIndicatorOrientation = "horizontal" | "vertical";
export type DropIndicatorPlacement = "before" | "after" | "standalone";

export interface DropIndicatorProps {
  readonly orientation?: DropIndicatorOrientation | undefined;
  readonly placement?: DropIndicatorPlacement | undefined;
  readonly insetStart?: number | undefined;
  readonly insetEnd?: number | undefined;
  readonly className?: string | undefined;
}

/**
 * Shared 2px dot-capped insertion indicator for reorderable lists,
 * kanban columns, tree rows, and schema builders.
 */
export function DropIndicator({
  orientation = "horizontal",
  placement = "standalone",
  insetStart,
  insetEnd,
  className,
}: DropIndicatorProps): React.ReactElement {
  const isHorizontal = orientation === "horizontal";

  const placementClass =
    placement === "standalone"
      ? isHorizontal
        ? "relative w-full shrink-0"
        : "relative h-full shrink-0"
      : isHorizontal
        ? cn(
            "absolute z-20",
            insetStart === undefined && "left-0",
            insetEnd === undefined && "right-0",
            placement === "before" ? "-top-px" : "-bottom-px",
          )
        : cn(
            "absolute z-20",
            insetStart === undefined && "top-0",
            insetEnd === undefined && "bottom-0",
            placement === "before" ? "-left-px" : "-right-px",
          );

  const hasCustomInsets = insetStart !== undefined || insetEnd !== undefined;
  const style: React.CSSProperties | undefined = hasCustomInsets
    ? isHorizontal
      ? placement === "standalone"
        ? {
            ...(insetStart !== undefined ? { marginLeft: `${insetStart}px` } : {}),
            width: `calc(100% - ${(insetStart ?? 0) + (insetEnd ?? 0)}px)`,
          }
        : {
            ...(insetStart !== undefined ? { left: `${insetStart}px` } : {}),
            ...(insetEnd !== undefined ? { right: `${insetEnd}px` } : {}),
          }
      : placement === "standalone"
        ? {
            ...(insetStart !== undefined ? { marginTop: `${insetStart}px` } : {}),
            height: `calc(100% - ${(insetStart ?? 0) + (insetEnd ?? 0)}px)`,
          }
        : {
            ...(insetStart !== undefined ? { top: `${insetStart}px` } : {}),
            ...(insetEnd !== undefined ? { bottom: `${insetEnd}px` } : {}),
          }
    : undefined;

  return (
    <div
      aria-hidden="true"
      className={cn("inkade-drop-indicator", placementClass, className)}
      data-orientation={orientation}
      data-placement={placement}
      data-slot="drop-indicator"
      style={style}
    />
  );
}
