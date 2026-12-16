import { useRef } from "react";

/**
 * Shared `Shift+Click` range selection used by every multi-select list (Tasks, Library, Highlights).
 *
 * Keeps the anchor item when the user shift-clicks so successive ranges extend from the same
 * starting point, matching the Tasks workspace behavior that Library now mirrors.
 */
export function computeAnchorRangeSelection<TId extends string, TItem extends { readonly id: TId }>(
  prev: ReadonlySet<TId>,
  currentId: TId,
  shiftKey: boolean,
  lastAnchorId: TId | null,
  orderedItems: readonly TItem[],
): Set<TId> {
  const next = new Set(prev);
  if (shiftKey && lastAnchorId) {
    const anchorIdx = orderedItems.findIndex((item) => item.id === lastAnchorId);
    const currentIdx = orderedItems.findIndex((item) => item.id === currentId);
    if (anchorIdx >= 0 && currentIdx >= 0) {
      const start = Math.min(anchorIdx, currentIdx);
      const end = Math.max(anchorIdx, currentIdx);
      for (let index = start; index <= end; index += 1) {
        const target = orderedItems[index];
        if (target) next.add(target.id);
      }
      return next;
    }
  }
  if (next.has(currentId)) next.delete(currentId);
  else next.add(currentId);
  return next;
}

/** Returns the next range anchor, self-healing to the clicked item when the old anchor left the list. */
export function resolveSelectionAnchor<TId extends string, TItem extends { readonly id: TId }>(
  lastAnchorId: TId | null,
  currentId: TId,
  shiftKey: boolean,
  orderedItems: readonly TItem[],
): TId {
  if (shiftKey && lastAnchorId !== null && orderedItems.some((item) => item.id === lastAnchorId)) {
    return lastAnchorId;
  }
  return currentId;
}

/** Captures `shiftKey` from wrapper click/pointer capture so Base UI `Checkbox` forwards range clicks. */
export function useShiftClickCapture(): {
  readonly onClickCapture: (event: { readonly shiftKey: boolean }) => void;
  readonly consumeShiftKey: () => boolean;
} {
  const shiftKeyRef = useRef(false);
  return {
    onClickCapture: (event) => {
      shiftKeyRef.current = event.shiftKey;
    },
    consumeShiftKey: () => {
      const active = shiftKeyRef.current;
      shiftKeyRef.current = false;
      return active;
    },
  };
}
