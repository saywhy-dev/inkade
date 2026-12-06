"use client";

import { autoUpdate, computePosition, flip, offset, shift } from "@floating-ui/dom";
import { cn, EditorPopoverSurface } from "@inkade/ui";
import type React from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface RectLike {
  readonly left: number;
  readonly top: number;
  readonly bottom?: number | undefined;
  readonly right?: number | undefined;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
}

/**
 * Normalizes a DOM measurement or ProseMirror coordinate box into a `DOMRect`.
 */
export function toDomRect(rect: RectLike | DOMRect | null | undefined): DOMRect | null {
  if (!rect) return null;
  if (typeof DOMRect !== "undefined" && rect instanceof DOMRect) {
    return rect;
  }
  const width = rect.width ?? Math.max(1, (rect.right ?? rect.left) - rect.left);
  const height =
    rect.height ??
    (rect.bottom !== undefined ? Math.max(18, rect.bottom - rect.top) : 18);
  return typeof DOMRect !== "undefined"
    ? new DOMRect(rect.left, rect.top, width, height)
    : {
        left: rect.left,
        top: rect.top,
        right: rect.right ?? rect.left + width,
        bottom: rect.bottom ?? rect.top + height,
        width,
        height,
        x: rect.left,
        y: rect.top,
        toJSON: () => ({}),
      };
}

export interface FloatingTriggerMenuProps {
  /** Caret/trigger anchor rect in viewport coordinates (aligned with Control UI `TriggerMenuProps`). */
  readonly anchorRect: DOMRect | null;
  readonly open?: boolean | undefined;
  readonly contextElement?: Element | null | undefined;
  readonly placement?: "bottom-start" | "top-start" | undefined;
  readonly padding?: number | undefined;
  readonly offsetPx?: number | undefined;
  readonly selectedIndex: number;
  readonly isEmpty?: boolean | undefined;
  readonly emptyState?: React.ReactNode | undefined;
  readonly header?: React.ReactNode | undefined;
  readonly footer?: React.ReactNode | undefined;
  readonly portal?: boolean | undefined;
  readonly dataSlot?: string | undefined;
  readonly testId?: string | undefined;
  readonly role?: React.AriaRole | undefined;
  readonly className?: string | undefined;
  readonly listClassName?: string | undefined;
  readonly preview?: React.ReactNode | undefined;
  readonly children: React.ReactNode;
}

/**
 * Unified `@floating-ui/dom` anchored trigger menu shell shared by `TriggerCommandMenu`
 * (ArticleEditor) and `OutlineTriggerPopover` (ProseMirrorOutlineEditor).
 */
export function FloatingTriggerMenu({
  anchorRect,
  open = true,
  contextElement,
  placement = "bottom-start",
  padding = 12,
  offsetPx = 6,
  selectedIndex,
  isEmpty = false,
  emptyState,
  header,
  footer,
  portal = false,
  dataSlot = "floating-trigger-menu",
  testId,
  role,
  className,
  listClassName,
  preview,
  children,
}: FloatingTriggerMenuProps): React.ReactElement | null {
  const floatingRef = useRef<HTMLDivElement>(null);
  const anchorRectRef = useRef<DOMRect | null>(anchorRect);
  useLayoutEffect(() => {
    anchorRectRef.current = anchorRect;
  });
  const [coords, setCoords] = useState<{ readonly x: number; readonly y: number } | null>(null);

  const left = anchorRect?.left;
  const top = anchorRect?.top;
  const width = anchorRect?.width;
  const height = anchorRect?.height;

  useLayoutEffect(() => {
    const floatingEl = floatingRef.current;
    if (!open || !floatingEl || left === undefined || top === undefined) {
      setCoords(null);
      return;
    }

    const virtualEl = {
      getBoundingClientRect: () =>
        anchorRectRef.current ?? new DOMRect(left, top, Math.max(1, width ?? 1), Math.max(18, height ?? 18)),
      ...(contextElement ? { contextElement } : {}),
    };

    const update = (): void => {
      void computePosition(virtualEl, floatingEl, {
        strategy: "fixed",
        placement,
        middleware: [offset(offsetPx), flip({ padding }), shift({ padding })],
      })
        .then(({ x, y }) => {
          setCoords({ x, y });
        })
        .catch(() => { /* floating positioning aborted on unmount */ });
    };

    update();
    return autoUpdate(virtualEl, floatingEl, update);
  }, [contextElement, height, left, offsetPx, open, padding, placement, top, width]);

  useEffect(() => {
    if (!open) return;
    const activeEl = floatingRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [open, selectedIndex]);

  if (!open) return null;

  const content = (
    <EditorPopoverSurface
      className={cn("fixed", preview ? "w-[min(36rem,calc(100vw-1.5rem))]" : "w-80", className)}
      data-slot={dataSlot}
      data-testid={testId}
      density="flush"
      onMouseDown={(e) => e.preventDefault()}
      role={role}
      style={
        coords
          ? { top: `${coords.y}px`, left: `${coords.x}px`, visibility: "visible" }
          : { top: "-9999px", left: "-9999px", visibility: "hidden" }
      }
      surfaceRef={floatingRef}
    >
      {header}
      {preview ? (
        <div className="grid min-w-0 md:grid-cols-[minmax(0,1fr)_16.5rem]">
          <div className={cn("max-h-60 overflow-y-auto p-1 [scrollbar-gutter:stable]", listClassName)}>
            {isEmpty && emptyState ? emptyState : children}
          </div>
          <div className="hidden max-h-60 overflow-y-auto border-l border-border/60 bg-muted/20 p-3 md:block">
            {preview}
          </div>
        </div>
      ) : (
        <div className={cn("max-h-60 overflow-y-auto p-1 [scrollbar-gutter:stable]", listClassName)}>
          {isEmpty && emptyState ? emptyState : children}
        </div>
      )}
      {footer}
    </EditorPopoverSurface>
  );

  if (portal && typeof document !== "undefined") {
    const activeSkin = document.querySelector<HTMLElement>("[data-skin]:not([role='radio'])")?.getAttribute("data-skin") ?? undefined;
    return createPortal(
      <div className="contents" data-skin={activeSkin}>
        {content}
      </div>,
      document.body,
    );
  }
  return content;
}
