"use client";

import { autoUpdate, computePosition, flip, offset, shift, type Placement } from "@floating-ui/dom";
import { cn, EditorPopoverSurface, isImeEvent, ScrollArea } from "@inkade/ui";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { EditorPortal, type EditorPortalAnchor } from "./EditorPortal.tsx";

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
  readonly contextElement?: EditorPortalAnchor;
  readonly placement?: "bottom-start" | "top-start" | undefined;
  readonly padding?: number | undefined;
  readonly offsetPx?: number | undefined;
  readonly selectedIndex: number;
  /** Resets list scroll position only when the trigger query or filtered item ID sequence changes. */
  readonly scrollResetKey?: string | undefined;
  /** Set false during pointer hover so hovering never triggers a scrollIntoView jump. */
  readonly autoScrollActive?: boolean | undefined;
  /** Renders a subtle bottom gradient fade while additional rows sit below the scroll fold. */
  readonly fadeBottom?: boolean | undefined;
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
export function computeFloatingPortalPosition(params: {
  readonly virtualEl: {
    readonly getBoundingClientRect: () => DOMRect;
    readonly contextElement?: Element;
  };
  readonly floatingEl: HTMLElement;
  readonly placement: Placement;
  readonly offsetPx?: number | undefined;
  readonly padding: number;
  readonly crossAxis?: boolean | undefined;
  readonly onPosition: (pos: {
    readonly x: number;
    readonly y: number;
    readonly placement: Placement;
  }) => void;
}): void {
  const { virtualEl, floatingEl, placement, offsetPx, padding, crossAxis, onPosition } = params;
  const middleware = [
    ...(offsetPx !== undefined ? [offset(offsetPx)] : []),
    flip({ padding }),
    shift({ padding, ...(crossAxis ? { crossAxis: true } : {}) }),
  ];
  void computePosition(virtualEl, floatingEl, {
    strategy: "fixed",
    placement,
    middleware,
  })
    .then(({ x, y, placement: computed }) => {
      onPosition({ x, y, placement: computed });
    })
    .catch(() => { /* floating positioning aborted on unmount */ });
}

export function FloatingTriggerMenu({
  anchorRect,
  open = true,
  contextElement,
  placement = "bottom-start",
  padding = 12,
  offsetPx = 6,
  selectedIndex,
  scrollResetKey,
  autoScrollActive = true,
  fadeBottom = false,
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
  const scrollRef = useRef<HTMLDivElement>(null);
  const anchorRectRef = useRef<DOMRect | null>(anchorRect);
  const prevOpenRef = useRef(false);
  const prevResetKeyRef = useRef<string | undefined>(scrollResetKey);
  const prevSelectedIdxRef = useRef(selectedIndex);

  useLayoutEffect(() => {
    anchorRectRef.current = anchorRect;
  });

  const [coords, setCoords] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const [showBottomFade, setShowBottomFade] = useState(false);

  const syncScrollFade = useCallback((): void => {
    if (!fadeBottom) {
      setShowBottomFade(false);
      return;
    }
    const el = scrollRef.current;
    if (!el) {
      setShowBottomFade(false);
      return;
    }
    const hasMoreBelow = el.scrollHeight - el.clientHeight > 2 && el.scrollTop + el.clientHeight < el.scrollHeight - 2;
    setShowBottomFade((prev) => (prev === hasMoreBelow ? prev : hasMoreBelow));
  }, [fadeBottom]);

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

    const resolvedContextEl =
      contextElement && typeof Element !== "undefined" && contextElement instanceof Element
        ? contextElement
        : contextElement && typeof contextElement === "object" && "current" in contextElement
          ? contextElement.current
          : null;

    const virtualEl = {
      getBoundingClientRect: () =>
        anchorRectRef.current ?? new DOMRect(left, top, Math.max(1, width ?? 1), Math.max(18, height ?? 18)),
      ...(resolvedContextEl ? { contextElement: resolvedContextEl } : {}),
    };

    const update = (): void => {
      computeFloatingPortalPosition({
        virtualEl,
        floatingEl,
        placement,
        offsetPx,
        padding,
        onPosition: ({ x, y }) => setCoords({ x, y }),
      });
    };

    update();
    return autoUpdate(virtualEl, floatingEl, update);
  }, [contextElement, height, left, offsetPx, open, padding, placement, top, width]);

  useEffect(() => {
    const el = floatingRef.current;
    if (!open || !el) return;
    const guardImeKeyDown = (event: KeyboardEvent): void => {
      if (isImeEvent(event)) {
        event.stopPropagation();
      }
    };
    el.addEventListener("keydown", guardImeKeyDown);
    return () => el.removeEventListener("keydown", guardImeKeyDown);
  }, [open]);

  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    const resetKeyChanged =
      scrollResetKey !== undefined && prevResetKeyRef.current !== scrollResetKey;
    prevOpenRef.current = open;
    prevResetKeyRef.current = scrollResetKey;

    if (!open) return;
    if ((justOpened || resetKeyChanged) && scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
    syncScrollFade();
  }, [open, scrollResetKey, syncScrollFade]);

  useEffect(() => {
    const indexChanged = prevSelectedIdxRef.current !== selectedIndex;
    prevSelectedIdxRef.current = selectedIndex;
    if (!open || !autoScrollActive) return;
    if (!indexChanged && scrollResetKey !== undefined) return;
    const activeEl = floatingRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    activeEl?.scrollIntoView({ block: "nearest" });
    syncScrollFade();
  }, [autoScrollActive, open, scrollResetKey, selectedIndex, syncScrollFade]);

  useEffect(() => {
    if (!open || !fadeBottom) return;
    const el = scrollRef.current;
    if (!el) return;
    syncScrollFade();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(syncScrollFade);
    observer.observe(el);
    return () => observer.disconnect();
  }, [children, fadeBottom, isEmpty, open, syncScrollFade]);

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
      <div className={preview ? "grid min-w-0 md:grid-cols-[minmax(0,1fr)_16.5rem]" : "min-w-0"}>
        <div className="relative min-w-0">
          <div
            className={cn("min-w-0 overflow-hidden", listClassName)}
            data-slot="floating-trigger-scroll"
          >
            <ScrollArea
              className={cn("max-h-60", listClassName)}
              contentClassName="p-1"
              lockAxis="x"
              onViewportScroll={syncScrollFade}
              scrollbarGutter="auto"
              viewportClassName={cn("max-h-60", listClassName)}
              viewportRef={scrollRef}
            >
              {isEmpty && emptyState ? emptyState : children}
            </ScrollArea>
          </div>
          {fadeBottom && showBottomFade ? (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-6 bg-gradient-to-t from-popover via-popover/75 to-transparent"
              data-slot="floating-trigger-bottom-fade"
            />
          ) : null}
        </div>
        {preview ? (
          <div className="hidden max-h-60 overflow-y-auto border-l border-border/60 bg-muted/20 p-3 md:block">
            {preview}
          </div>
        ) : null}
      </div>
      {footer}
    </EditorPopoverSurface>
  );

  if (portal) {
    return (
      <EditorPortal anchor={contextElement}>
        {content}
      </EditorPortal>
    );
  }
  return content;
}
