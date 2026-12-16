import type { MobileCanvasToHostMessage } from "@inkade/core";

export const READ_SELECTION_DEBOUNCE_MS = 80;
const READ_SELECTION_CONTEXT_MAX_CHARS = 48;
const READ_SELECTION_QUOTE_MAX_CHARS = 4000;
const READ_SELECTION_SCOPE_SELECTOR = ".inkade-prose";

const RECT_COORDINATE_LIMIT = 100_000;

export interface MobileReadSelectionRect {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

export interface MobileReadSelectionSnapshot {
  readonly active: boolean;
  readonly quote?: string;
  readonly prefixContext?: string;
  readonly suffixContext?: string;
  readonly rect?: MobileReadSelectionRect;
}

export type MobileReadSelectionChangeMessage = Extract<
  MobileCanvasToHostMessage,
  { readonly kind: "read_selection_change" }
>;

export interface ReadSelectionObserverScheduler {
  schedule(callback: () => void, delayMs: number): unknown;
  cancel(handle: unknown): void;
}

const defaultScheduler: ReadSelectionObserverScheduler = {
  schedule: (callback, delayMs) => setTimeout(callback, delayMs),
  cancel: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function toFiniteViewportRect(rect: {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}): MobileReadSelectionRect | undefined {
  const { top, left, width, height } = rect;
  if (![top, left, width, height].every(Number.isFinite)) return undefined;
  return {
    top: clamp(top, -RECT_COORDINATE_LIMIT, RECT_COORDINATE_LIMIT),
    left: clamp(left, -RECT_COORDINATE_LIMIT, RECT_COORDINATE_LIMIT),
    width: clamp(width, 0, RECT_COORDINATE_LIMIT),
    height: clamp(height, 0, RECT_COORDINATE_LIMIT),
  };
}

function findReadSelectionScope(container: HTMLElement | null): HTMLElement | null {
  if (!container) return null;
  if (container.matches(READ_SELECTION_SCOPE_SELECTOR)) return container;
  return container.querySelector<HTMLElement>(READ_SELECTION_SCOPE_SELECTOR);
}

function isNodeWithinScope(scope: HTMLElement, node: Node | null): boolean {
  return node !== null && (scope === node || scope.contains(node));
}

function readContextText(
  scope: HTMLElement,
  range: Range,
  side: "prefix" | "suffix",
): string {
  const doc = scope.ownerDocument;
  if (!doc) return "";
  const contextRange = doc.createRange();
  contextRange.selectNodeContents(scope);
  if (side === "prefix") {
    contextRange.setEnd(range.startContainer, range.startOffset);
    const raw = contextRange.toString();
    return raw.slice(-READ_SELECTION_CONTEXT_MAX_CHARS);
  }
  contextRange.setStart(range.endContainer, range.endOffset);
  const raw = contextRange.toString();
  return raw.slice(0, READ_SELECTION_CONTEXT_MAX_CHARS);
}

function resolveReadSelection(
  scope: HTMLElement,
  selection: Selection | null,
): MobileReadSelectionSnapshot {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return { active: false };
  }
  const range = selection.getRangeAt(0);
  if (range.collapsed) return { active: false };
  if (
    !isNodeWithinScope(scope, range.startContainer) ||
    !isNodeWithinScope(scope, range.endContainer)
  ) {
    return { active: false };
  }
  const quote = selection.toString().trim();
  if (!quote) return { active: false };

  const prefixContext = readContextText(scope, range, "prefix");
  const suffixContext = readContextText(scope, range, "suffix");
  const rangeRect =
    typeof range.getBoundingClientRect === "function"
      ? range.getBoundingClientRect()
      : undefined;
  const rect = rangeRect ? toFiniteViewportRect(rangeRect) : undefined;

  return {
    active: true,
    quote: quote.slice(0, READ_SELECTION_QUOTE_MAX_CHARS),
    ...(prefixContext ? { prefixContext } : {}),
    ...(suffixContext ? { suffixContext } : {}),
    ...(rect ? { rect } : {}),
  };
}

export function extractReadSelectionSnapshot(
  container: HTMLElement | null,
  selection?: Selection | null,
): MobileReadSelectionSnapshot {
  const scope = findReadSelectionScope(container);
  if (!scope) return { active: false };
  const resolvedSelection =
    selection === undefined
      ? scope.ownerDocument?.getSelection() ?? null
      : selection;
  return resolveReadSelection(scope, resolvedSelection);
}

export function buildReadSelectionChangeMessage(
  documentId: string,
  snapshot: MobileReadSelectionSnapshot,
): MobileReadSelectionChangeMessage {
  const quote = snapshot.quote?.trim();
  if (!snapshot.active || !quote) {
    return { kind: "read_selection_change", documentId, active: false };
  }
  return {
    kind: "read_selection_change",
    documentId,
    active: true,
    quote,
    ...(snapshot.prefixContext ? { prefixContext: snapshot.prefixContext } : {}),
    ...(snapshot.suffixContext ? { suffixContext: snapshot.suffixContext } : {}),
    ...(snapshot.rect ? { rect: snapshot.rect } : {}),
  };
}

export function clearDomSelection(doc?: Document | null): boolean {
  const targetDoc =
    doc === undefined ? (typeof document !== "undefined" ? document : null) : doc;
  if (!targetDoc || typeof targetDoc.getSelection !== "function") return false;
  const selection = targetDoc.getSelection();
  if (!selection) return false;
  const hadSelection = selection.rangeCount > 0;
  selection.removeAllRanges();
  return hadSelection;
}

export interface ObserveReadSelectionOptions {
  readonly documentId: string;
  readonly container: HTMLElement | null;
  readonly emit: (message: MobileReadSelectionChangeMessage) => void;
  readonly debounceMs?: number;
  readonly scheduler?: ReadSelectionObserverScheduler;
  readonly doc?: Document | null;
  readonly selection?: () => Selection | null;
}

export function observeReadSelection(options: ObserveReadSelectionOptions): () => void {
  const container = options.container;
  if (!container) return () => {};
  const targetDoc =
    options.doc === undefined
      ? container.ownerDocument ?? (typeof document !== "undefined" ? document : null)
      : options.doc;
  if (!targetDoc) return () => {};

  const scheduler = options.scheduler ?? defaultScheduler;
  const debounceMs = options.debounceMs ?? READ_SELECTION_DEBOUNCE_MS;
  const readSelection = options.selection ?? (() => targetDoc.getSelection());
  let pending: unknown;
  let hasPending = false;
  let disposed = false;

  const flush = (): void => {
    hasPending = false;
    pending = undefined;
    if (disposed) return;
    const snapshot = extractReadSelectionSnapshot(container, readSelection());
    options.emit(buildReadSelectionChangeMessage(options.documentId, snapshot));
  };

  const handleSelectionChange = (): void => {
    if (disposed) return;
    if (hasPending) scheduler.cancel(pending);
    pending = scheduler.schedule(flush, debounceMs);
    hasPending = true;
  };

  targetDoc.addEventListener("selectionchange", handleSelectionChange);
  return () => {
    disposed = true;
    targetDoc.removeEventListener("selectionchange", handleSelectionChange);
    if (hasPending) {
      scheduler.cancel(pending);
      hasPending = false;
      pending = undefined;
    }
  };
}
