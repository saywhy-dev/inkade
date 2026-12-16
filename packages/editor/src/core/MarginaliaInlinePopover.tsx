"use client";

import { autoUpdate, computePosition, flip, offset, shift } from "@floating-ui/dom";
import {
  asEntityCommentId,
  type EntityCommentId,
  type EntityCommentRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, EditorPopoverSurface } from "@inkade/ui";
import { CloseIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toDomRect, type RectLike } from "./FloatingTriggerMenu.tsx";
import { filterMarginaliaComments, resolveClickedCommentMark } from "./marginalia-helpers.ts";
import type { MarginaliaOverlayProps } from "./marginalia-overlay-props.ts";
import { MarginaliaInlineAnchorBadges } from "./marginalia-surfaces.tsx";
import { useMarginaliaCardRenderer } from "./useMarginaliaCardRenderer.tsx";

export { resolveClickedCommentMark };

const POPOVER_MAX_WIDTH = 352;
const POPOVER_DEFAULT_HEIGHT = 280;
const VIEWPORT_PADDING = 12;
const POPOVER_OFFSET = 8;

export interface MarginaliaInlineAnchorTarget {
  readonly commentId: EntityCommentId;
  readonly anchorRect: DOMRect;
  readonly anchorElement?: HTMLElement | null | undefined;
}

export type MarginaliaInlineSharedCallbacks = Pick<
  MarginaliaOverlayProps,
  | "repliesByCommentId" | "bindings" | "bridgeSessions" | "deliveryReceipts"
  | "linkedTasksByCommentId" | "docTitle" | "docMarkdown" | "readOnly"
  | "replyingCommentId" | "sendingCommentId" | "shouldSubmitOnKeyDown"
  | "onSelectComment" | "onUpdateComment" | "onDeleteComment"
  | "onAddComment" | "onSendToAgent" | "onResolveComment" | "onReopenComment"
  | "onOpenBinding" | "onAskFromComment" | "onConvertToTask"
  | "onToggleLinkedTask" | "RichTextSlot" | "ComposerSlot"
  | "editingCommentId" | "onEditingCommentChange" | "expandedIds"
  | "onToggleExpandedId" | "bodyDraftsById" | "onBodyDraftChange" | "onBodyDraftClear"
  | "replyDraftsById" | "onReplyDraftChange"
  | "statusFilter" | "onStatusFilterChange"
>;

export interface MarginaliaInlinePopoverProps extends MarginaliaInlineSharedCallbacks {
  readonly comment: EntityCommentRecord | null;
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
  readonly comments: readonly EntityCommentRecord[];
  readonly activeCommentId?: EntityCommentId | null | undefined;
  readonly target: MarginaliaInlineAnchorTarget | null;
  readonly onTargetChange: (next: MarginaliaInlineAnchorTarget | null) => void;
  readonly measureKey?: string | undefined;
  readonly portal?: boolean | undefined;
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
  '[data-inkade-slot="popover-popup"], [data-marginalia-anchor-badge], mark[data-comment-id], mark[data-highlight-id], [role="menu"], [role="listbox"]';

function queryCommentMark(container: HTMLElement | null, commentId: string): HTMLElement | null {
  if (!container) return null;
  const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(commentId) : commentId;
  return (
    container.querySelector<HTMLElement>(`mark[data-comment-id="${escaped}"]`) ??
    container.querySelector<HTMLElement>(`mark[data-highlight-id="${escaped}"]`)
  );
}

function resolveCommentAnchorRect(
  container: HTMLElement | null,
  commentId: EntityCommentId,
  anchorElement: HTMLElement | null | undefined,
  fallbackRect: DOMRect,
): DOMRect {
  if (anchorElement?.isConnected) return anchorElement.getBoundingClientRect();
  return queryCommentMark(container, commentId)?.getBoundingClientRect() ?? fallbackRect;
}

function useFloatingPopoverPosition(options: {
  readonly open: boolean;
  readonly floatingRef: React.RefObject<HTMLDivElement | null>;
  readonly normalizedRect: DOMRect | null;
  readonly commentId: EntityCommentId | null;
  readonly anchorElement?: HTMLElement | null | undefined;
  readonly containerRef?: React.RefObject<HTMLElement | null> | undefined;
}) {
  const { open, floatingRef, normalizedRect, commentId, anchorElement, containerRef } = options;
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
    if (!open || !floatingEl || !commentId || rectLeft === undefined || rectTop === undefined) {
      setFloatingCoords(null);
      return;
    }
    const baseRect = fallbackRectRef.current ?? new DOMRect(rectLeft, rectTop, Math.max(1, rectWidth ?? 1), Math.max(16, rectHeight ?? 16));
    const virtualEl = {
      getBoundingClientRect: () => resolveCommentAnchorRect(containerRef?.current ?? null, commentId, anchorElement, baseRect),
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
  }, [anchorElement, commentId, containerRef, floatingRef, open, rectHeight, rectLeft, rectTop, rectWidth]);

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
  comment, callbacks, onClose,
}: {
  readonly comment: EntityCommentRecord;
  readonly callbacks: MarginaliaInlineSharedCallbacks;
  readonly onClose: () => void;
}): React.ReactElement {
  const [localEditingCommentId, setLocalEditingCommentId] = useState<EntityCommentId | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [localBodyDraftsById, setLocalBodyDraftsById] = useState<Readonly<Record<string, string>>>({});
  const [localReplyDraftsById, setLocalReplyDraftsById] = useState<Readonly<Record<string, string>>>({});
  const editingCommentId =
    callbacks.editingCommentId !== undefined ? callbacks.editingCommentId : localEditingCommentId;
  const onEditingCommentChange = callbacks.onEditingCommentChange ?? setLocalEditingCommentId;
  const onlineBridgeSessions = useMemo(
    () => (callbacks.bridgeSessions ?? []).filter((session) => session.status === "online"),
    [callbacks.bridgeSessions],
  );
  const localExpandedIds = useMemo<ReadonlySet<string>>(
    () => (collapsed ? new Set<string>() : new Set<string>([comment.id])),
    [collapsed, comment.id],
  );
  const expandedIds = callbacks.expandedIds ?? localExpandedIds;
  const sharedOnToggleExpandedId = callbacks.onToggleExpandedId;
  const handleToggleExpandedId = useCallback(
    (commentId: EntityCommentId, currentlyExpanded: boolean) => {
      if (sharedOnToggleExpandedId) {
        sharedOnToggleExpandedId(commentId, currentlyExpanded);
        return;
      }
      setCollapsed(currentlyExpanded);
    },
    [sharedOnToggleExpandedId],
  );
  const bodyDraftsById = callbacks.bodyDraftsById ?? localBodyDraftsById;
  const sharedOnBodyDraftChange = callbacks.onBodyDraftChange;
  const onBodyDraftChange = useCallback(
    (commentId: EntityCommentId, next: string) => {
      if (sharedOnBodyDraftChange) {
        sharedOnBodyDraftChange(commentId, next);
        return;
      }
      setLocalBodyDraftsById((prev) => ({ ...prev, [commentId]: next }));
    },
    [sharedOnBodyDraftChange],
  );
  const sharedOnBodyDraftClear = callbacks.onBodyDraftClear;
  const onBodyDraftClear = useCallback(
    (commentId: EntityCommentId) => {
      if (sharedOnBodyDraftClear) {
        sharedOnBodyDraftClear(commentId);
        return;
      }
      setLocalBodyDraftsById((prev) => {
        if (!(commentId in prev)) return prev;
        const copy = { ...prev };
        delete copy[commentId];
        return copy;
      });
    },
    [sharedOnBodyDraftClear],
  );
  const replyDraftsById = callbacks.replyDraftsById ?? localReplyDraftsById;
  const sharedOnReplyDraftChange = callbacks.onReplyDraftChange;
  const onReplyDraftChange = useCallback(
    (commentId: EntityCommentId, next: string) => {
      if (sharedOnReplyDraftChange) {
        sharedOnReplyDraftChange(commentId, next);
        return;
      }
      setLocalReplyDraftsById((prev) => {
        if (!next) {
          if (!(commentId in prev)) return prev;
          const copy = { ...prev };
          delete copy[commentId];
          return copy;
        }
        return { ...prev, [commentId]: next };
      });
    },
    [sharedOnReplyDraftChange],
  );
  const handleDeleteComment = useMemo(() => {
    const deleteFn = callbacks.onDeleteComment;
    if (!deleteFn) return undefined;
    return (id: EntityCommentId) => {
      deleteFn(id);
      onClose();
    };
  }, [callbacks.onDeleteComment, onClose]);

  const renderCard = useMarginaliaCardRenderer({
    props: {
      ...callbacks, comments: [comment], anchorPositions: [],
      activeCommentId: comment.id, hoveredCommentId: comment.id, onDeleteComment: handleDeleteComment,
    },
    onlineBridgeSessions, getCardRefCallback: () => () => {},
    selectable: false, selectedIds: new Set(), onToggleSelected: () => {},
    editingCommentId, onEditingCommentChange,
    expandedIds, onToggleExpandedId: handleToggleExpandedId,
    bodyDraftsById, onBodyDraftChange, onBodyDraftClear,
    replyDraftsById, onReplyDraftChange,
  });

  return renderCard(comment);
}

export function MarginaliaInlinePopover({
  comment, anchorRect, anchorElement, containerRef, open: openProp,
  portal = true, onClose, className, ...callbacks
}: MarginaliaInlinePopoverProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const normalizedRect = useMemo(() => toDomRect(anchorRect), [anchorRect]);
  const isOpen = Boolean((openProp ?? true) && comment && normalizedRect);
  const coords = useFloatingPopoverPosition({
    open: isOpen, floatingRef: popoverRef, normalizedRect,
    commentId: comment?.id ?? null, anchorElement, containerRef,
  });
  usePopoverDismissHandlers(isOpen, popoverRef, onClose);
  if (!isOpen || !comment || !coords) return null;

  const surface = (
    <EditorPopoverSurface
      aria-label={t("reader.marginaliaTitle")}
      className={cn("fixed max-h-[min(28rem,calc(100vh-1.5rem))] w-[min(22rem,calc(100vw-1.5rem))] overflow-y-auto p-2", className)}
      data-comment-id={comment.id}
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
          <CloseIcon />
        </Button>
      </div>
      <MarginaliaInlinePopoverCardBody callbacks={callbacks} comment={comment} key={comment.id} onClose={onClose} />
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
  enabled, containerRef, comments, activeCommentId, target,
  onTargetChange, measureKey, portal = true, ...callbacks
}: MarginaliaInlineLayerProps): React.ReactElement | null {
  const visibleComments = useMemo(
    () => filterMarginaliaComments(comments, callbacks.statusFilter ?? "all"),
    [callbacks.statusFilter, comments],
  );
  const activeComment = useMemo(
    () => (enabled && target ? visibleComments.find((c) => c.id === target.commentId) ?? null : null),
    [enabled, target, visibleComments],
  );
  useEffect(() => {
    if (target && (!enabled || !activeComment)) onTargetChange(null);
  }, [activeComment, enabled, onTargetChange, target]);
  const handleClose = useCallback(() => { onTargetChange(null); }, [onTargetChange]);
  const handleBadgeClick = useCallback(
    (comment: EntityCommentRecord, badgeEl: HTMLElement) => {
      if (target?.commentId === comment.id) { onTargetChange(null); return; }
      callbacks.onSelectComment?.(comment.id);
      const anchorEl = queryCommentMark(containerRef.current, comment.id) ?? badgeEl;
      onTargetChange({ commentId: asEntityCommentId(comment.id), anchorRect: anchorEl.getBoundingClientRect(), anchorElement: anchorEl });
    },
    [callbacks, containerRef, onTargetChange, target?.commentId],
  );

  if (!enabled) return null;
  return (
    <>
      <MarginaliaInlineAnchorBadges
        activeCommentId={activeCommentId} repliesByCommentId={callbacks.repliesByCommentId}
        containerRef={containerRef} enabled={enabled} comments={visibleComments}
        measureKey={measureKey} onBadgeClick={handleBadgeClick} openCommentId={activeComment?.id ?? null}
      />
      <MarginaliaInlinePopover
        {...callbacks} anchorElement={target?.anchorElement} anchorRect={target?.anchorRect ?? null}
        containerRef={containerRef} comment={activeComment} onClose={handleClose}
        open={Boolean(activeComment && target)} portal={portal}
      />
    </>
  );
}
