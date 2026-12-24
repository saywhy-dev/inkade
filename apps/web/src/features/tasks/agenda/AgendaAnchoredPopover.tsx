import { cn, InkadePortal, useOverlayDismiss } from "@inkade/ui";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

const VIEWPORT_MARGIN = 8;
const ANCHOR_GAP = 6;

export interface AgendaPopoverPosition {
  readonly top: number;
  readonly left: number;
}

export interface AgendaAnchorRectLike {
  readonly top: number;
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Viewport-anchored placement: opens just below the anchor, flips above when the viewport bottom
 * is too close, and clamps into the viewport so a narrow pane can never push the popover offscreen.
 */
export function resolveAgendaPopoverPosition(options: {
  readonly anchor: AgendaAnchorRectLike;
  readonly width: number;
  readonly height: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
}): AgendaPopoverPosition {
  const { anchor, width, height, viewportWidth, viewportHeight } = options;
  const maxLeft = Math.max(VIEWPORT_MARGIN, viewportWidth - VIEWPORT_MARGIN - width);
  const left = Math.max(VIEWPORT_MARGIN, Math.min(maxLeft, Math.round(anchor.left)));
  const below = Math.round(anchor.bottom + ANCHOR_GAP);
  const above = Math.round(anchor.top - ANCHOR_GAP - height);
  const maxTop = Math.max(VIEWPORT_MARGIN, viewportHeight - VIEWPORT_MARGIN - height);
  const top =
    below + height <= viewportHeight - VIEWPORT_MARGIN || above < VIEWPORT_MARGIN
      ? Math.min(maxTop, below)
      : above;
  return { top, left };
}

export interface AgendaAnchoredPopoverProps {
  readonly open: boolean;
  readonly anchorEl?: HTMLElement | null | undefined;
  /** Explicit viewport rect for selection-anchored popovers (grid drag-to-create). */
  readonly anchorRect?: AgendaAnchorRectLike | null | undefined;
  readonly onClose: () => void;
  readonly children: React.ReactNode;
  readonly width?: number | undefined;
  readonly ariaLabel: string;
  readonly testId: string;
  readonly className?: string | undefined;
}

/**
 * Lightweight anchored surface used by the Agenda quick-edit / slot-create popovers.
 * Deliberately not a Dialog: clicking a timeblock must never dim or displace the calendar.
 */
export function AgendaAnchoredPopover({
  open,
  anchorEl,
  anchorRect,
  onClose,
  children,
  width = 320,
  ariaLabel,
  testId,
  className,
}: AgendaAnchoredPopoverProps): React.ReactElement | null {
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState<AgendaPopoverPosition | null>(null);

  const reposition = useCallback(() => {
    const anchor = anchorRect ?? anchorEl?.getBoundingClientRect() ?? null;
    const surface = surfaceRef.current;
    if (!anchor || !surface) return;
    const viewportWidth = window.innerWidth || 1280;
    const viewportHeight = window.innerHeight || 800;
    const next = resolveAgendaPopoverPosition({
      anchor,
      width,
      height: surface.offsetHeight || 0,
      viewportWidth,
      viewportHeight,
    });
    setPosition((previous) =>
      previous && previous.top === next.top && previous.left === next.left ? previous : next,
    );
  }, [anchorEl, anchorRect, width]);

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    reposition();
  }, [open, reposition, children]);

  useOverlayDismiss({ open, onClose, surfaceRef, anchorEl });

  useEffect(() => {
    if (!open) return;
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    return () => {
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
  }, [open, reposition]);

  if (!open || typeof document === "undefined") return null;

  return (
    <InkadePortal anchor={anchorEl}>
      <div
        aria-label={ariaLabel}
        className={cn(
          "fixed z-[var(--z-popup)] flex flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-[var(--shadow-overlay)]",
          className,
        )}
        data-agenda-anchored-popover=""
        data-inkade-ui-overlay="true"
        data-surface="floating"
        data-testid={testId}
        ref={surfaceRef}
        role="dialog"
        style={{
          top: position?.top ?? -9999,
          left: position?.left ?? -9999,
          width,
          maxHeight: Math.max(240, (window.innerHeight || 800) - 2 * VIEWPORT_MARGIN),
        }}
      >
        {children}
      </div>
    </InkadePortal>
  );
}
