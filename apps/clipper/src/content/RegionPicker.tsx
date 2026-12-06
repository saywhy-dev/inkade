import { CLIPPER_ROOT_ELEMENT_ID } from "@inkade/clipper-core/dom";
import { useEffect, useRef, useState } from "react";
import { RegionPickerHud, type RegionHighlightBox } from "./RegionPickerHud.tsx";
import {
  expandRegionToParent,
  findInitialSelectableElement,
  moveRegionToSibling,
  shrinkRegionToChild,
} from "./region-selector-core.ts";

export interface RegionPickerProps {
  readonly active: boolean;
  readonly onSelectElement: (element: Element) => void;
  readonly onCancel: () => void;
}

export function RegionPicker({ active, onSelectElement, onCancel }: RegionPickerProps) {
  const [box, setBox] = useState<RegionHighlightBox | null>(null);
  const [locked, setLocked] = useState(false);
  const currentElRef = useRef<Element | null>(null);
  const historyStackRef = useRef<Element[]>([]);
  const lockedRef = useRef(false);

  const syncBoxFromElement = (el: Element | null, scrollIntoView = false) => {
    currentElRef.current = el;
    if (!el) {
      setBox(null);
      return;
    }
    if (scrollIntoView) {
      el.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    }
    const rect = el.getBoundingClientRect();
    setBox({
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      tagName: el.tagName.toLowerCase(),
      charCount: (el.textContent ?? "").trim().length,
      imageCount: el.querySelectorAll?.("img")?.length ?? 0,
    });
  };

  useEffect(() => {
    lockedRef.current = locked;
  }, [locked]);

  useEffect(() => {
    if (!active || typeof document === "undefined") {
      currentElRef.current = null;
      historyStackRef.current = [];
      lockedRef.current = false;
      setLocked(false);
      setBox(null);
      return;
    }

    const onMouseMove = (event: MouseEvent) => {
      if (lockedRef.current) return;
      const target = document.elementFromPoint(event.clientX, event.clientY);
      const selectable = findInitialSelectableElement(target);
      if (selectable && selectable !== currentElRef.current) {
        historyStackRef.current = [];
        syncBoxFromElement(selectable);
      }
    };

    const onClick = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.(`#${CLIPPER_ROOT_ELEMENT_ID}`)) return;
      event.preventDefault();
      event.stopPropagation();
      const chosen = currentElRef.current ?? findInitialSelectableElement(target);
      if (chosen) {
        syncBoxFromElement(chosen);
        lockedRef.current = true;
        setLocked(true);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (lockedRef.current) {
          lockedRef.current = false;
          setLocked(false);
        } else {
          onCancel();
        }
        return;
      }

      const curr = currentElRef.current;
      if (!curr) return;

      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        onSelectElement(curr);
        return;
      }

      if (event.key === "ArrowUp") {
        event.preventDefault();
        const expanded = expandRegionToParent(curr, historyStackRef.current);
        historyStackRef.current = expanded.stack;
        syncBoxFromElement(expanded.next, true);
        return;
      }

      if (event.key === "ArrowDown") {
        event.preventDefault();
        const shrunk = shrinkRegionToChild(curr, historyStackRef.current);
        historyStackRef.current = shrunk.stack;
        syncBoxFromElement(shrunk.next, true);
        return;
      }

      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        const sibling = moveRegionToSibling(curr, event.key === "ArrowLeft" ? -1 : 1);
        if (sibling) {
          historyStackRef.current = [];
          syncBoxFromElement(sibling, true);
        }
      }
    };

    const onScrollOrResize = () => {
      if (currentElRef.current) syncBoxFromElement(currentElRef.current);
    };

    document.addEventListener("mousemove", onMouseMove, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);

    return () => {
      document.removeEventListener("mousemove", onMouseMove, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [active, onCancel, onSelectElement]);

  if (!active) return null;

  const handleExpandParent = () => {
    const curr = currentElRef.current;
    if (!curr) return;
    const expanded = expandRegionToParent(curr, historyStackRef.current);
    historyStackRef.current = expanded.stack;
    syncBoxFromElement(expanded.next, true);
  };

  const handleShrinkChild = () => {
    const curr = currentElRef.current;
    if (!curr) return;
    const shrunk = shrinkRegionToChild(curr, historyStackRef.current);
    historyStackRef.current = shrunk.stack;
    syncBoxFromElement(shrunk.next, true);
  };

  const handleMoveSibling = (direction: -1 | 1) => {
    const curr = currentElRef.current;
    if (!curr) return;
    const sibling = moveRegionToSibling(curr, direction);
    if (sibling) {
      historyStackRef.current = [];
      syncBoxFromElement(sibling, true);
    }
  };

  return (
    <>
      {box ? (
        <div
          className={`ink-region-box ${locked ? "locked" : ""}`}
          style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
        />
      ) : null}
      <RegionPickerHud
        box={box}
        hasSelection={Boolean(currentElRef.current)}
        locked={locked}
        onCancel={onCancel}
        onConfirm={() => {
          if (currentElRef.current) onSelectElement(currentElRef.current);
        }}
        onExpandParent={handleExpandParent}
        onNextSibling={() => handleMoveSibling(1)}
        onPrevSibling={() => handleMoveSibling(-1)}
        onRepick={() => {
          lockedRef.current = false;
          setLocked(false);
        }}
        onShrinkChild={handleShrinkChild}
      />
    </>
  );
}
