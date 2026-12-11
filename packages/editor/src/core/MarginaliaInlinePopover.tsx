"use client";

import { autoUpdate, computePosition, flip, offset, shift } from "@floating-ui/dom";
import { asHighlightId, type DocumentHighlight, type HighlightId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, EditorPopoverSurface } from "@inkade/ui";
import { CloseIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toDomRect, type RectLike } from "./FloatingTriggerMenu.tsx";
import type { MarginaliaOverlayProps } from "./marginalia-overlay-props.ts";
import { MarginaliaInlineAnchorBadges } from "./marginalia-surfaces.tsx";
import { useMarginaliaCardRenderer } from "./useMarginaliaCardRenderer.tsx";

const POPOVER_MAX_WIDTH = 352;
const POPOVER_DEFAULT_HEIGHT = 280;
const VIEWPORT_PADDING = 12;
const POPOVER_OFFSET = 8;

export interface MarginaliaInlineAnchorTarget {
  readonly highlightId: HighlightId;
  readonly anchorRect: DOMRect;
  readonly anchorElement?: HTMLElement | null | undefined;
}

export type MarginaliaInlineSharedCallbacks = Pick<
  MarginaliaOverlayProps,
  | "commentsByHighlightId" | "bindings" | "bridgeSessions" | "deliveryReceipts"
  | "linkedTasksByHighlightId" | "docTitle" | "docMarkdown" | "readOnly"
  | "replyingHighlightId" | "sendingHighlightId" | "shouldSubmitOnKeyDown"
  | "onSelectHighlight" | "onUpdateHighlight" | "onDeleteHighlight"
  | "onAddComment" | "onSendToAgent" | "onResolveHighlight" | "onReopenHighlight"
  | "onOpenBinding" | "onAskFromHighlight" | "onConvertToTask"
  | "onToggleLinkedTask" | "RichTextSlot" | "ComposerSlot"
>;

export interface MarginaliaInlinePopoverProps extends MarginaliaInlineSharedCallbacks {
  readonly highlight: DocumentHighlight | null;
  readonly anchorRect: RectLike | DOMRect | null;
  readonly anchorElement?: HTMLElement | null | undefined;
  readonly containerRef?: React.RefObject<HTMLElement | null> | undefined;
  readonly open?: boolean | undefined;
  readonly portal?: boolean | undefined;
  readonly onClose: () => void;
  readonly className?: string | undefined;
}

export interface MarginaliaInlineLayerProps extends MarginaliaInlineSharedCallbacks {
  readonly enabled: boolean;
  readonly containerRef: React.RefObject<HTMLElement | null>;
  readonly highlights: readonly DocumentHighlight[];
  readonly activeHighlightId?: HighlightId | null | undefined;
  readonly target: MarginaliaInlineAnchorTarget | null;
  readonly onTargetChange: (next: MarginaliaInlineAnchorTarget | null) => void;
  readonly measureKey?: string | undefined;
  readonly portal?: boolean | undefined;
}

export function resolveClickedHighlightMark(eventTarget: EventTarget | null): HTMLElement | null {
  if (!(eventTarget instanceof Element)) return null;
  if (eventTarget.closest('[data-inkade-ui-overlay="true"]')) return null;
  if (typeof window !== "undefined") {
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return null;
  }
  const mark = eventTarget.closest("mark[data-highlight-id]");
  if (!(mark instanceof HTMLElement)) return null;
  const hlId = mark.getAttribute("data-highlight-id")?.trim();
  return hlId ? mark : null;
}

export function computeClampedInlinePopoverCoords(
  rect: Pick<DOMRect, "left" | "top" | "bottom">,
  viewportWidth: number,
  viewportHeight: number,
  popoverWidth = POPOVER_MAX_WIDTH,
  popoverHeight = POPOVER_DEFAULT_HEIGHT,
): { readonly x: number; readonly y: number } {
  const safeW = viewportWidth > 0 ? viewportWidth : 1024;
  const safeH = viewportHeight > 0 ? viewportHeight : 768;
  const usableWidth = Math.min(popoverWidth, Math.max(200, safeW - VIEWPORT_PADDING * 2));
  const maxX = Math.max(VIEWPORT_PADDING, safeW - usableWidth - VIEWPORT_PADDING);
  const x = Math.round(Math.min(Math.max(rect.left, VIEWPORT_PADDING), maxX));

  const fitsBelow = rect.bottom + POPOVER_OFFSET + popoverHeight <= safeH - VIEWPORT_PADDING;
  const rawY = fitsBelow
    ? rect.bottom + POPOVER_OFFSET
    : Math.max(VIEWPORT_PADDING, rect.top - POPOVER_OFFSET - popoverHeight);
  const maxY = Math.max(
    VIEWPORT_PADDING,
    safeH - Math.min(popoverHeight, safeH - VIEWPORT_PADDING * 2) - VIEWPORT_PADDING,
  );
  const y = Math.round(Math.min(Math.max(rawY, VIEWPORT_PADDING), maxY));
  return { x, y };
}

const DISMISS_GUARD_SELECTOR =
  '[data-inkade-slot="popover-popup"], [data-marginalia-anchor-badge], mark[data-highlight-id], [role="menu"], [role="listbox"]';

function queryHighlightMark(container: HTMLElement | null, highlightId: string): HTMLElement | null {
  if (!container) return null;
  const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(highlightId) : highlightId;
  return container.querySelector<HTMLElement>(`mark[data-highlight-id="${escaped}"]`);
}

function resolveHighlightAnchorRect(
  container: HTMLElement | null,
  highlightId: HighlightId,
  anchorElement: HTMLElement | null | undefined,
  fallbackRect: DOMRect,
): DOMRect {
  if (anchorElement?.isConnected) return anchorElement.getBoundingClientRect();
  return queryHighlightMark(container, highlightId)?.getBoundingClientRect() ?? fallbackRect;
}

function useFloatingPopoverPosition(options: {
  readonly open: boolean;
  readonly floatingRef: React.RefObject<HTMLDivElement | null>;
  readonly normalizedRect: DOMRect | null;
  readonly highlightId: HighlightId | null;
  readonly anchorElement?: HTMLElement | null | undefined;
  readonly containerRef?: React.RefObject<HTMLElement | null> | undefined;
}) {
  const { open, floatingRef, normalizedRect, highlightId, anchorElement, containerRef } = options;
  const fallbackRectRef = useRef<DOMRect | null>(normalizedRect);
  useLayoutEffect(() => {
    fallbackRectRef.current = normalizedRect;
  });

  const initialCoords = useMemo(() => {
    if (!open || !normalizedRect) return null;
    const winW = typeof window !== "undefined" ? window.innerWidth : 1024;
    const winH = typeof window !== "undefined" ? window.innerHeight : 768;
    return computeClampedInlinePopoverCoords(normalizedRect, winW, winH);
  }, [normalizedRect, open]);

  const [floatingCoords, setFloatingCoords] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const rectLeft = normalizedRect?.left;
  const rectTop = normalizedRect?.top;
  const rectWidth = normalizedRect?.width;
  const rectHeight = normalizedRect?.height;

  useLayoutEffect(() => {
    const floatingEl = floatingRef.current;
    if (!open || !floatingEl || !highlightId || rectLeft === undefined || rectTop === undefined) {
      setFloatingCoords(null);
      return;
    }
    const baseRect = fallbackRectRef.current ?? new DOMRect(rectLeft, rectTop, Math.max(1, rectWidth ?? 1), Math.max(16, rectHeight ?? 16));
    const virtualEl = {
      getBoundingClientRect: () => resolveHighlightAnchorRect(containerRef?.current ?? null, highlightId, anchorElement, baseRect),
    };
    let cancelled = false;
    const update = (): void => {
      void computePosition(virtualEl, floatingEl, {
        strategy: "fixed",
        placement: "bottom-start",
        middleware: [offset(POPOVER_OFFSET), flip({ padding: VIEWPORT_PADDING }), shift({ padding: VIEWPORT_PADDING })],
      })
        .then(({ x, y }) => {
          if (cancelled) return;
          setFloatingCoords({ x: Math.max(VIEWPORT_PADDING, Math.round(x)), y: Math.max(VIEWPORT_PADDING, Math.round(y)) });
        })
        .catch(() => {
          /* intentional-fallback: floating-ui positioning aborted on unmount */
        });
    };
    update();
    const stopAutoUpdate = autoUpdate(virtualEl, floatingEl, update);
    return () => {
      cancelled = true;
      stopAutoUpdate();
    };
  }, [anchorElement, containerRef, floatingRef, highlightId, open, rectHeight, rectLeft, rectTop, rectWidth]);

  return floatingCoords ?? initialCoords;
}

function usePopoverDismissHandlers(
  open: boolean,
  popoverRef: React.RefObject<HTMLDivElement | null>,
  onClose: () => void,
): void {
  useEffect(() => {
    if (!open || typeof window === "undefined" || typeof document === "undefined") return;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (document.querySelector('[data-inkade-slot="popover-popup"]')) return;
      event.stopPropagation();
      onClose();
    };
    const handleOutsidePointer = (event: Event): void => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (popoverRef.current?.contains(target) || target.closest(DISMISS_GUARD_SELECTOR)) return;
      onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    document.addEventListener("pointerdown", handleOutsidePointer, true);
    document.addEventListener("mousedown", handleOutsidePointer, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("pointerdown", handleOutsidePointer, true);
      document.removeEventListener("mousedown", handleOutsidePointer, true);
    };
  }, [onClose, open, popoverRef]);
}

function MarginaliaInlinePopoverCardBody({
  highlight, callbacks, onClose,
}: {
  readonly highlight: DocumentHighlight;
  readonly callbacks: MarginaliaInlineSharedCallbacks;
  readonly onClose: () => void;
}): React.ReactElement {
  const [editingHighlightId, setEditingHighlightId] = useState<HighlightId | null>(null);
  const [collapsed, setCollapsed] = useState(false);

  const onlineBridgeSessions = useMemo(
    () => (callbacks.bridgeSessions ?? []).filter((session) => session.status === "online"),
    [callbacks.bridgeSessions],
  );
  const expandedIds = useMemo<ReadonlySet<string>>(
    () => (collapsed ? new Set<string>() : new Set<string>([highlight.id])),
    [collapsed, highlight.id],
  );
  const handleToggleExpandedId = useCallback((_id: HighlightId, currentlyExpanded: boolean) => {
    setCollapsed(currentlyExpanded);
  }, []);
  const handleDeleteHighlight = useMemo(() => {
    const deleteFn = callbacks.onDeleteHighlight;
    if (!deleteFn) return undefined;
    return (hlId: HighlightId) => {
      deleteFn(hlId);
      onClose();
    };
  }, [callbacks.onDeleteHighlight, onClose]);

  const renderCard = useMarginaliaCardRenderer({
    props: {
      ...callbacks, highlights: [highlight], anchorPositions: [],
      activeHighlightId: highlight.id, hoveredHighlightId: highlight.id, onDeleteHighlight: handleDeleteHighlight,
    },
    onlineBridgeSessions, getCardRefCallback: () => () => {},
    selectable: false, selectedIds: new Set(), onToggleSelected: () => {},
    editingHighlightId, onEditingHighlightChange: setEditingHighlightId,
    expandedIds, onToggleExpandedId: handleToggleExpandedId,
  });

  return renderCard(highlight);
}

export function MarginaliaInlinePopover({
  highlight, anchorRect, anchorElement, containerRef, open: openProp,
  portal = true, onClose, className, ...callbacks
}: MarginaliaInlinePopoverProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const normalizedRect = useMemo(() => toDomRect(anchorRect), [anchorRect]);
  const isOpen = Boolean((openProp ?? true) && highlight && normalizedRect);
  const coords = useFloatingPopoverPosition({
    open: isOpen, floatingRef: popoverRef, normalizedRect,
    highlightId: highlight?.id ?? null, anchorElement, containerRef,
  });
  usePopoverDismissHandlers(isOpen, popoverRef, onClose);
  if (!isOpen || !highlight || !coords) return null;

  const surface = (
    <EditorPopoverSurface
      aria-label={t("reader.marginaliaTitle")}
      className={cn("fixed max-h-[min(28rem,calc(100vh-1.5rem))] w-[min(22rem,calc(100vw-1.5rem))] overflow-y-auto p-2", className)}
      data-highlight-id={highlight.id}
      data-slot="marginalia-inline-popover"
      data-testid="marginalia-inline-popover"
      density="panel"
      role="dialog"
      style={{ top: `${coords.y}px`, left: `${coords.x}px` }}
      surfaceRef={popoverRef}
    >
      <div className="flex items-center justify-between gap-2 px-0.5">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {t("reader.marginaliaTitle")}
        </span>
        <Button aria-label={t("common.close")} data-testid="marginalia-inline-popover-close" onClick={onClose} size="icon-xs" type="button" variant="ghost">
          <CloseIcon className="size-3" />
        </Button>
      </div>
      <MarginaliaInlinePopoverCardBody callbacks={callbacks} highlight={highlight} key={highlight.id} onClose={onClose} />
    </EditorPopoverSurface>
  );

  if (portal && typeof document !== "undefined" && document.body) {
    const activeSkin = document.querySelector<HTMLElement>("[data-skin]:not([role='radio'])")?.getAttribute("data-skin") ?? undefined;
    const isSepia = Boolean(containerRef?.current?.closest('.inkade-paper-sepia, [data-paper="sepia"]'));
    return createPortal(<div className={cn("contents", isSepia && "inkade-paper-sepia")} data-skin={activeSkin}>{surface}</div>, document.body);
  }
  return surface;
}

export function MarginaliaInlineLayer({
  enabled, containerRef, highlights, activeHighlightId, target,
  onTargetChange, measureKey, portal = true, ...callbacks
}: MarginaliaInlineLayerProps): React.ReactElement | null {
  const activeHighlight = useMemo(
    () => (enabled && target ? highlights.find((hl) => hl.id === target.highlightId) ?? null : null),
    [enabled, highlights, target],
  );
  useEffect(() => {
    if (target && (!enabled || !activeHighlight)) onTargetChange(null);
  }, [activeHighlight, enabled, onTargetChange, target]);
  const handleClose = useCallback(() => { onTargetChange(null); }, [onTargetChange]);
  const handleBadgeClick = useCallback(
    (hl: DocumentHighlight, badgeEl: HTMLElement) => {
      if (target?.highlightId === hl.id) { onTargetChange(null); return; }
      callbacks.onSelectHighlight?.(hl.id);
      const anchorEl = queryHighlightMark(containerRef.current, hl.id) ?? badgeEl;
      onTargetChange({ highlightId: asHighlightId(hl.id), anchorRect: anchorEl.getBoundingClientRect(), anchorElement: anchorEl });
    },
    [callbacks, containerRef, onTargetChange, target?.highlightId],
  );

  if (!enabled) return null;
  return (
    <>
      <MarginaliaInlineAnchorBadges
        activeHighlightId={activeHighlightId} commentsByHighlightId={callbacks.commentsByHighlightId}
        containerRef={containerRef} enabled={enabled} highlights={highlights}
        measureKey={measureKey} onBadgeClick={handleBadgeClick} openHighlightId={activeHighlight?.id ?? null}
      />
      <MarginaliaInlinePopover
        {...callbacks} anchorElement={target?.anchorElement} anchorRect={target?.anchorRect ?? null}
        containerRef={containerRef} highlight={activeHighlight} onClose={handleClose}
        open={Boolean(activeHighlight && target)} portal={portal}
      />
    </>
  );
}
