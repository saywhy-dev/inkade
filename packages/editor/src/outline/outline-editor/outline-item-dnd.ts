import {
  draggable,
  dropTargetForElements,
} from "@atlaskit/pragmatic-drag-and-drop/adapter/element-adapter";
import { setCustomNativeDragPreview } from "@atlaskit/pragmatic-drag-and-drop/element/set-custom-native-drag-preview";
import { preserveOffsetOnSource } from "@atlaskit/pragmatic-drag-and-drop/utils/preserve-offset-on-source";
import { renderAnchoredPreview } from "@inkade/ui";
import type { NodeViewActionBridge } from "./types.ts";

export interface OutlineItemDndTargets {
  readonly dom: HTMLDivElement;
  readonly gripBtn: HTMLButtonElement;
  readonly dropTop: HTMLSpanElement;
  readonly dropBottom: HTMLSpanElement;
  readonly dropChild: HTMLSpanElement;
  readonly nodeId: string | null;
  readonly bridge: NodeViewActionBridge;
  readonly setDidDrag: (dragging: boolean) => void;
}

export type OutlineDropPosition = "above" | "below" | "child";

export function resolveOutlineDropPosition(
  clientY: number,
  rect: { readonly top: number; readonly height: number },
): OutlineDropPosition {
  const ratio = rect.height > 0 ? (clientY - rect.top) / rect.height : 0.5;
  return ratio < 0.25 ? "above" : ratio > 0.75 ? "below" : "child";
}

/** Wires Pragmatic drag-and-drop handles and drop-position indicators for one outline row. */
export function setupOutlineItemDnd({
  dom,
  gripBtn,
  dropTop,
  dropBottom,
  dropChild,
  nodeId,
  bridge,
  setDidDrag,
}: OutlineItemDndTargets): (() => void) | null {
  if (!nodeId || bridge.readOnly()) return null;

  const hideDropMarkers = (): void => {
    dropTop.classList.add("hidden");
    dropBottom.classList.add("hidden");
    dropChild.classList.add("hidden");
  };

  const resolveDropPosition = (clientY: number): OutlineDropPosition =>
    resolveOutlineDropPosition(clientY, dom.getBoundingClientRect());

  const cleanDrag = draggable({
    element: dom,
    dragHandle: gripBtn,
    getInitialData: () => ({ type: "inkade-pm-outline-node", nodeId }),
    onGenerateDragPreview: ({ nativeSetDragImage, source, location }) => {
      setCustomNativeDragPreview({
        nativeSetDragImage,
        getOffset: preserveOffsetOnSource({
          element: source.element,
          input: location.current.input,
        }),
        render: ({ container }) => renderAnchoredPreview({ container, element: dom }),
      });
    },
    onDragStart: () => {
      setDidDrag(true);
      dom.style.opacity = "0.45";
    },
    onDrop: () => {
      dom.style.opacity = "";
      requestAnimationFrame(() => setDidDrag(false));
    },
  });

  const cleanDrop = dropTargetForElements({
    element: dom,
    canDrop: ({ source }) =>
      source.data["type"] === "inkade-pm-outline-node" && source.data["nodeId"] !== nodeId,
    onDrag: ({ location }) => {
      const pos = resolveDropPosition(location.current.input.clientY);
      dropTop.classList.toggle("hidden", pos !== "above");
      dropBottom.classList.toggle("hidden", pos !== "below");
      dropChild.classList.toggle("hidden", pos !== "child");
    },
    onDragLeave: hideDropMarkers,
    onDrop: ({ source, location }) => {
      hideDropMarkers();
      const draggedId = source.data["nodeId"];
      if (typeof draggedId !== "string") return;
      bridge.onDropMove(draggedId, nodeId, resolveDropPosition(location.current.input.clientY));
    },
  });

  return () => {
    cleanDrag();
    cleanDrop();
  };
}
