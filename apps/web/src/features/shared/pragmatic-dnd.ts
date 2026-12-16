import {
  draggable,
  dropTargetForElements,
  monitorForElements,
} from "@atlaskit/pragmatic-drag-and-drop/adapter/element-adapter";
import { setCustomNativeDragPreview } from "@atlaskit/pragmatic-drag-and-drop/element/set-custom-native-drag-preview";
import { preserveOffsetOnSource } from "@atlaskit/pragmatic-drag-and-drop/utils/preserve-offset-on-source";

type DragInput = Parameters<typeof preserveOffsetOnSource>[0]["input"];
type DragSourceData = Record<string, unknown>;

export interface PragmaticDraggableOptions {
  readonly element: HTMLElement;
  readonly getInitialData: () => DragSourceData;
  readonly dragHandle?: HTMLElement | null | undefined;
  readonly canDrag?: (() => boolean) | undefined;
  readonly onDragStart?: (() => void) | undefined;
  readonly onDrop?: (() => void) | undefined;
}

/** Renders the dragged element at its exact source geometry with a crisp lift shadow. */
export function renderAnchoredPreview({
  container,
  element,
}: {
  readonly container: HTMLElement;
  readonly element: HTMLElement;
}): () => void {
  const rect = element.getBoundingClientRect();
  const clone = element.cloneNode(true) as HTMLElement;
  clone.removeAttribute("id");
  for (const descendant of clone.querySelectorAll("[id]")) {
    descendant.removeAttribute("id");
  }
  clone.style.position = "static";
  const width = Math.round(rect.width || element.offsetWidth);
  const height = Math.round(rect.height || element.offsetHeight);
  if (width > 0) clone.style.width = `${width}px`;
  if (height > 0) clone.style.height = `${height}px`;
  clone.style.maxWidth = "none";
  clone.style.maxHeight = "none";
  clone.style.boxSizing = "border-box";
  clone.style.margin = "0";
  clone.style.overflow = "visible";
  clone.style.opacity = "1";
  clone.style.pointerEvents = "none";
  clone.style.transform = "none";
  const radius = typeof getComputedStyle === "function" ? getComputedStyle(element).borderRadius : "";
  if (radius) clone.style.borderRadius = radius;
  clone.style.boxShadow = "0 12px 28px color-mix(in srgb, black 22%, transparent)";
  container.style.padding = "0";
  container.replaceChildren(clone);
  return () => {
    container.replaceChildren();
  };
}

/**
 * Builds the native-preview config. `preserveOffsetOnSource` keeps the pointer at the
 * exact grab point; the clone is never narrowed, clipped, rotated or scaled.
 */
export function createAnchoredPreviewOptions({
  element,
  sourceElement,
  input,
}: {
  readonly element: HTMLElement;
  readonly sourceElement: HTMLElement;
  readonly input: DragInput;
}) {
  return {
    getOffset: preserveOffsetOnSource({ element: sourceElement, input }),
    render: ({ container }: { readonly container: HTMLElement }) =>
      renderAnchoredPreview({ container, element }),
  };
}

export function bindPragmaticDraggable({
  element,
  getInitialData,
  dragHandle,
  canDrag,
  onDragStart,
  onDrop,
}: PragmaticDraggableOptions): () => void {
  return draggable({
    element,
    getInitialData,
    ...(dragHandle ? { dragHandle } : {}),
    ...(canDrag ? { canDrag } : {}),
    onGenerateDragPreview: ({ nativeSetDragImage, source, location }) => {
      setCustomNativeDragPreview({
        nativeSetDragImage,
        ...createAnchoredPreviewOptions({
          element,
          sourceElement: source.element,
          input: location.current.input,
        }),
      });
    },
    ...(onDragStart ? { onDragStart } : {}),
    ...(onDrop ? { onDrop } : {}),
  });
}

export interface PragmaticDropTargetOptions {
  readonly element: HTMLElement;
  readonly canDrop?: ((args: { readonly sourceData: DragSourceData }) => boolean) | undefined;
  readonly onDragEnter?: (() => void) | undefined;
  readonly onDragLeave?: (() => void) | undefined;
  readonly onDrop: (args: { readonly sourceData: DragSourceData }) => void;
}

export function bindPragmaticDropTarget({
  element,
  canDrop,
  onDragEnter,
  onDragLeave,
  onDrop,
}: PragmaticDropTargetOptions): () => void {
  return dropTargetForElements({
    element,
    ...(canDrop
      ? {
          canDrop: ({ source }) => canDrop({ sourceData: source.data }),
        }
      : {}),
    ...(onDragEnter ? { onDragEnter } : {}),
    ...(onDragLeave ? { onDragLeave } : {}),
    onDrop: ({ source }) => onDrop({ sourceData: source.data }),
  });
}

export type PragmaticDropEdge = "top" | "bottom";

/** Closest vertical edge of a card, derived only from the pointer Y and card rect. */
export function resolveCardDropEdge(
  clientY: number,
  rect: { readonly top: number; readonly height: number },
): PragmaticDropEdge | null {
  if (!Number.isFinite(clientY) || !Number.isFinite(rect.top) || !Number.isFinite(rect.height)) {
    return null;
  }
  if (rect.height <= 0) return "top";
  return clientY < rect.top + rect.height / 2 ? "top" : "bottom";
}

export interface PragmaticCardDropTargetOptions {
  readonly element: HTMLElement;
  readonly sourceType: string;
  readonly canDrop?: ((args: { readonly sourceData: DragSourceData }) => boolean) | undefined;
  readonly onEdgeChange?: ((edge: PragmaticDropEdge | null) => void) | undefined;
  readonly onDrop: (args: {
    readonly sourceData: DragSourceData;
    readonly edge: PragmaticDropEdge;
  }) => void;
}

/** Card-level drop target with a crisp top/bottom insertion decision. Zero extra deps. */
export function bindPragmaticCardDropTarget({
  element,
  sourceType,
  canDrop,
  onEdgeChange,
  onDrop,
}: PragmaticCardDropTargetOptions): () => void {
  const edgeFor = (clientY: number): PragmaticDropEdge =>
    resolveCardDropEdge(clientY, element.getBoundingClientRect()) ?? "bottom";
  return dropTargetForElements({
    element,
    canDrop: ({ source }) =>
      source.data["type"] === sourceType && (!canDrop || canDrop({ sourceData: source.data })),
    onDrag: ({ location }) => onEdgeChange?.(edgeFor(location.current.input.clientY)),
    onDragLeave: () => onEdgeChange?.(null),
    onDrop: ({ source, location }) => {
      const edge = edgeFor(location.current.input.clientY);
      onEdgeChange?.(null);
      onDrop({ sourceData: source.data, edge });
    },
  });
}

export interface EdgeScrollRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** Signed scroll velocity: negative before the leading edge, positive after the trailing edge. */
export function resolveEdgeScrollVelocity({
  clientX,
  clientY,
  rect,
  axis,
  threshold = 48,
  maxSpeed = 16,
}: {
  readonly clientX: number;
  readonly clientY: number;
  readonly rect: EdgeScrollRect;
  readonly axis: "x" | "y";
  readonly threshold?: number | undefined;
  readonly maxSpeed?: number | undefined;
}): number {
  const start = axis === "x" ? rect.left : rect.top;
  const end = axis === "x" ? rect.right : rect.bottom;
  const pointer = axis === "x" ? clientX : clientY;
  const span = end - start;
  if (span <= 0 || threshold <= 0 || !Number.isFinite(pointer)) return 0;
  if (axis === "x" && (clientY < rect.top || clientY > rect.bottom)) return 0;
  if (axis === "y" && (clientX < rect.left || clientX > rect.right)) return 0;
  if (pointer >= start - threshold && pointer < start + threshold) {
    return -Math.ceil(((start + threshold - pointer) / threshold) * maxSpeed);
  }
  if (pointer > end - threshold && pointer <= end + threshold) {
    return Math.ceil(((pointer - (end - threshold)) / threshold) * maxSpeed);
  }
  return 0;
}

export interface EdgeScrollControllerOptions {
  readonly element: HTMLElement;
  readonly axis: "x" | "y";
  readonly threshold?: number | undefined;
  readonly maxSpeed?: number | undefined;
  readonly scheduleFrame?: ((callback: FrameRequestCallback) => number) | undefined;
  readonly cancelFrame?: ((frameId: number) => void) | undefined;
}

export interface EdgeScrollController {
  readonly speed: number;
  update(clientX: number, clientY: number): void;
  stop(): void;
}

/** rAF scroll loop with explicit start/stop, injectable frames for deterministic tests. */
export function createEdgeScrollController({
  element,
  axis,
  threshold,
  maxSpeed,
  scheduleFrame = (callback) => globalThis.requestAnimationFrame(callback),
  cancelFrame = (frameId) => globalThis.cancelAnimationFrame(frameId),
}: EdgeScrollControllerOptions): EdgeScrollController {
  let speed = 0;
  let frameId: number | null = null;

  const tick = (): void => {
    frameId = null;
    if (speed === 0) return;
    const delta = axis === "x" ? { left: speed, top: 0 } : { left: 0, top: speed };
    if (typeof element.scrollBy === "function") {
      element.scrollBy({ ...delta, behavior: "auto" });
    } else if (axis === "x") {
      element.scrollLeft += speed;
    } else {
      element.scrollTop += speed;
    }
    frameId = scheduleFrame(tick);
  };

  return {
    get speed() {
      return speed;
    },
    update(clientX, clientY) {
      const next = resolveEdgeScrollVelocity({
        clientX,
        clientY,
        rect: element.getBoundingClientRect(),
        axis,
        ...(threshold === undefined ? {} : { threshold }),
        ...(maxSpeed === undefined ? {} : { maxSpeed }),
      });
      if (next === speed) return;
      speed = next;
      if (speed !== 0 && frameId === null) {
        frameId = scheduleFrame(tick);
      } else if (speed === 0 && frameId !== null) {
        cancelFrame(frameId);
        frameId = null;
      }
    },
    stop() {
      speed = 0;
      if (frameId !== null) {
        cancelFrame(frameId);
        frameId = null;
      }
    },
  };
}

export interface PragmaticEdgeAutoScrollOptions extends EdgeScrollControllerOptions {
  readonly canMonitor?: ((args: { readonly sourceData: DragSourceData }) => boolean) | undefined;
}

/** Auto-scrolls a board track (x) or column body (y) while a board card nears its edge. */
export function bindPragmaticEdgeAutoScroll({
  canMonitor,
  ...controllerOptions
}: PragmaticEdgeAutoScrollOptions): () => void {
  const controller = createEdgeScrollController(controllerOptions);
  const cleanup = monitorForElements({
    ...(canMonitor
      ? { canMonitor: ({ source }) => canMonitor({ sourceData: source.data }) }
      : {}),
    onDrag: ({ location }) =>
      controller.update(location.current.input.clientX, location.current.input.clientY),
    onDrop: () => controller.stop(),
  });
  return () => {
    cleanup();
    controller.stop();
  };
}
