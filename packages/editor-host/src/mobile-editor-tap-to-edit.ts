import type { DocumentKind } from "@inkade/core";
import type { MobileCanvasMode } from "@inkade/core/pure";
import { DOCUMENT_KINDS, MOBILE_CANVAS_MODES } from "@inkade/core/pure";

const TAP_TO_EDIT_MAX_DISPLACEMENT_PX = 8;
const TAP_TO_EDIT_MAX_DURATION_MS = 350;

/**
 * Interactive read-mode surfaces that must swallow a tap instead of entering edit mode: links,
 * controls, `<summary>` disclosure toggles, highlight/comment marks, ADE thread bindings
 * (`mark[data-binding-id]` plus the pending/agent-mention chips that reuse the attribute), and the
 * embedded view/artifact cards.
 */
export const TAP_TO_EDIT_EXCLUDED_SELECTOR = [
  "a[href]",
  "button",
  "input",
  "summary",
  '[role="checkbox"]',
  "[data-wikilink]",
  "mark[data-highlight-id]",
  "mark[data-comment-id]",
  "[data-binding-id]",
  "[data-mermaid-zoom]",
  "[data-code-header]",
  "[data-outline-collapsed-pill]",
  '[data-testid="inkade-view-block"]',
  '[data-testid="inkade-pending-block"]',
  '[data-testid="inkade-artifact-fallback-card"]',
].join(", ");

export function isTapToEditDocumentKind(documentKind: DocumentKind): boolean {
  return documentKind === DOCUMENT_KINDS.byKey.Article || documentKind === DOCUMENT_KINDS.byKey.Outline;
}

function resolveTargetElement(target: EventTarget | null): Element | null {
  if (!target || typeof target !== "object") return null;
  const node = target as Partial<Node>;
  if (node.nodeType === 1) return target as Element;
  if (node.nodeType === 3) return (target as Node).parentElement;
  return null;
}

export function isTapToEditExcludedTarget(target: EventTarget | null): boolean {
  const element = resolveTargetElement(target);
  if (!element || typeof element.closest !== "function") return true;
  return element.closest(TAP_TO_EDIT_EXCLUDED_SELECTOR) !== null;
}

export function resolveTapDisplacementPx(
  startX: number,
  startY: number,
  endX: number,
  endY: number,
): number {
  if (![startX, startY, endX, endY].every(Number.isFinite)) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.hypot(endX - startX, endY - startY);
}

export interface SmartTapToEditGestureInput {
  readonly documentKind: DocumentKind;
  readonly mode: MobileCanvasMode;
  readonly displacementPx: number;
  readonly durationMs: number;
  /**
   * Selection collapse state sampled on `pointerdown`, before the browser's `mousedown` collapse
   * runs. A live range at this edge means the tap itself dismissed a read-mode selection instead of
   * asking for edit mode, so both edges must be collapsed for a tap to count.
   */
  readonly selectionCollapsedAtPointerDown: boolean;
  readonly selectionCollapsedAtPointerUp: boolean;
  readonly target: EventTarget | null;
}

export function isSmartTapToEditGesture(input: SmartTapToEditGestureInput): boolean {
  if (input.mode !== MOBILE_CANVAS_MODES.byKey.Read) return false;
  if (!isTapToEditDocumentKind(input.documentKind)) return false;
  if (
    !Number.isFinite(input.displacementPx) ||
    input.displacementPx < 0 ||
    input.displacementPx >= TAP_TO_EDIT_MAX_DISPLACEMENT_PX
  ) {
    return false;
  }
  if (
    !Number.isFinite(input.durationMs) ||
    input.durationMs < 0 ||
    input.durationMs >= TAP_TO_EDIT_MAX_DURATION_MS
  ) {
    return false;
  }
  if (!input.selectionCollapsedAtPointerDown) return false;
  if (!input.selectionCollapsedAtPointerUp) return false;
  return !isTapToEditExcludedTarget(input.target);
}

export function isTapSelectionCollapsed(doc?: Document | null): boolean {
  const targetDoc =
    doc === undefined ? (typeof document !== "undefined" ? document : null) : doc;
  if (!targetDoc || typeof targetDoc.getSelection !== "function") return true;
  const selection = targetDoc.getSelection();
  if (!selection || selection.rangeCount === 0) return true;
  return selection.isCollapsed;
}

export interface SmartTapToEditContext {
  readonly documentId: string;
  readonly documentKind: DocumentKind;
  readonly mode: MobileCanvasMode;
  readonly hasReceivedDocument: boolean;
}

export interface ObserveSmartTapToEditOptions {
  readonly container: HTMLElement | null;
  readonly getContext: () => SmartTapToEditContext | null;
  readonly onRequestEditMode: (documentId: string) => void;
  readonly doc?: Document | null;
  readonly now?: () => number;
  readonly selectionCollapsed?: () => boolean;
}

interface PendingPointerDown {
  readonly x: number;
  readonly y: number;
  readonly startedAt: number;
  readonly target: EventTarget | null;
  readonly selectionCollapsed: boolean;
}

function readPointerCoordinate(event: Event, key: "clientX" | "clientY"): number {
  const value = (event as Partial<MouseEvent>)[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function observeSmartTapToEdit(options: ObserveSmartTapToEditOptions): () => void {
  const container = options.container;
  if (!container) return () => {};

  const now =
    options.now ?? (() => (typeof Date !== "undefined" ? Date.now() : 0));
  const selectionCollapsed =
    options.selectionCollapsed ??
    (() =>
      isTapSelectionCollapsed(
        options.doc === undefined
          ? container.ownerDocument
          : options.doc,
      ));
  let pending: PendingPointerDown | null = null;
  let disposed = false;

  const handlePointerDown = (event: Event): void => {
    if (disposed) return;
    pending = {
      x: readPointerCoordinate(event, "clientX"),
      y: readPointerCoordinate(event, "clientY"),
      startedAt: now(),
      target: event.target,
      selectionCollapsed: selectionCollapsed(),
    };
  };

  const handlePointerUp = (event: Event): void => {
    if (disposed) return;
    const start = pending;
    pending = null;
    if (!start) return;
    const context = options.getContext();
    if (!context || !context.hasReceivedDocument) return;
    if (
      isTapToEditExcludedTarget(start.target) ||
      isTapToEditExcludedTarget(event.target)
    ) {
      return;
    }
    const displacementPx = resolveTapDisplacementPx(
      start.x,
      start.y,
      readPointerCoordinate(event, "clientX"),
      readPointerCoordinate(event, "clientY"),
    );
    const durationMs = now() - start.startedAt;
    const accepted = isSmartTapToEditGesture({
      documentKind: context.documentKind,
      mode: context.mode,
      displacementPx,
      durationMs,
      selectionCollapsedAtPointerDown: start.selectionCollapsed,
      selectionCollapsedAtPointerUp: selectionCollapsed(),
      target: event.target,
    });
    if (!accepted) return;
    options.onRequestEditMode(context.documentId);
  };

  const handlePointerCancel = (): void => {
    pending = null;
  };

  container.addEventListener("pointerdown", handlePointerDown);
  container.addEventListener("pointerup", handlePointerUp);
  container.addEventListener("pointercancel", handlePointerCancel);
  return () => {
    disposed = true;
    pending = null;
    container.removeEventListener("pointerdown", handlePointerDown);
    container.removeEventListener("pointerup", handlePointerUp);
    container.removeEventListener("pointercancel", handlePointerCancel);
  };
}
