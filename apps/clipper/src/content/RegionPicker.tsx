import { CLIPPER_ROOT_ELEMENT_ID } from "@inkade/clipper-core/dom";
import { useInkadeTranslation } from "@inkade/i18n/clipper";
import { useEffect, useRef, useState } from "react";
import { RegionPickerHud, REGION_ROLE_KEYS, type RegionHighlightBox } from "./RegionPickerHud.tsx";
import { InkTag } from "./ui/InkTag.tsx";
import {
  expandRegionToParent,
  findInitialSelectableElement,
  getRegionNavCapabilities,
  moveRegionToSibling,
  shrinkRegionToChild,
  type RegionNavCapabilities,
} from "./region-selector-core.ts";

export interface RegionPickerProps {
  readonly active: boolean;
  readonly onSelectElement: (element: Element) => void;
  readonly onCancel: () => void;
}

const EMPTY_NAV_CAPS: RegionNavCapabilities = {
  canExpandParent: false,
  canShrinkChild: false,
  canPrevSibling: false,
  canNextSibling: false,
};

type RgbComponents = readonly [number, number, number, number | undefined];

function parseRgbComponents(raw: string | undefined): RgbComponents | null {
  if (!raw) return null;
  const parts = raw.split(/[,\s/]+/).filter(Boolean).map(Number);
  if (parts.length < 3 || parts.some((n) => Number.isNaN(n))) return null;
  const r = parts[0];
  const g = parts[1];
  const b = parts[2];
  if (r === undefined || g === undefined || b === undefined) return null;
  return [r, g, b, parts[3]];
}

function isDarkHostBackground(): boolean {
  if (typeof document === "undefined" || typeof window === "undefined") return false;
  for (const el of [document.body, document.documentElement]) {
    if (!el) continue;
    const bg = window.getComputedStyle(el).backgroundColor;
    const match = /rgba?\(([^)]+)\)/.exec(bg);
    if (!match) continue;
    const rgb = parseRgbComponents(match[1]);
    if (!rgb) continue;
    const [r, g, b, a] = rgb;
    const alpha = a ?? 1;
    if (alpha <= 0.1) continue;
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return luminance < 72;
  }
  return false;
}

function buildSpotlightClipPath(box: RegionHighlightBox | null): string | undefined {
  if (!box || box.width <= 0 || box.height <= 0) return undefined;
  const pad = 3;
  const l = Math.max(0, Math.round(box.left - pad));
  const t = Math.max(0, Math.round(box.top - pad));
  const r = Math.round(box.left + box.width + pad);
  const b = Math.round(box.top + box.height + pad);
  return `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${l}px ${t}px, ${l}px ${b}px, ${r}px ${b}px, ${r}px ${t}px, ${l}px ${t}px)`;
}

export function RegionPicker({ active, onSelectElement, onCancel }: RegionPickerProps) {
  const { t } = useInkadeTranslation();
  const [box, setBox] = useState<RegionHighlightBox | null>(null);
  const [locked, setLocked] = useState(false);
  const [darkHost, setDarkHost] = useState(false);
  const [navCaps, setNavCaps] = useState<RegionNavCapabilities>(EMPTY_NAV_CAPS);
  const currentElRef = useRef<Element | null>(null);
  const historyStackRef = useRef<Element[]>([]);
  const lockedRef = useRef(false);

  const syncBoxFromElement = (el: Element | null, scrollIntoView = false) => {
    currentElRef.current = el;
    if (!el) {
      setBox(null);
      setNavCaps(EMPTY_NAV_CAPS);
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
    setNavCaps(getRegionNavCapabilities(el, historyStackRef.current));
  };

  useEffect(() => {
    lockedRef.current = locked;
  }, [locked]);

  // Apply precision crosshair cursor on host page while hovering unlocked
  useEffect(() => {
    if (!active || locked || typeof document === "undefined") return;
    const prevCursor = document.documentElement.style.cursor;
    document.documentElement.style.cursor = "crosshair";
    return () => {
      document.documentElement.style.cursor = prevCursor;
    };
  }, [active, locked]);

  useEffect(() => {
    if (!active || typeof document === "undefined") {
      currentElRef.current = null;
      historyStackRef.current = [];
      lockedRef.current = false;
      setLocked(false);
      setBox(null);
      setNavCaps(EMPTY_NAV_CAPS);
      return;
    }
    setDarkHost(isDarkHostBackground());

    const isInsideClipperUi = (event: Event): boolean => {
      const path = typeof event.composedPath === "function" ? event.composedPath() : [];
      if (path.some((n) => n instanceof Element && n.id === CLIPPER_ROOT_ELEMENT_ID)) {
        return true;
      }
      const target = event.target as Element | null;
      return Boolean(target?.closest?.(`#${CLIPPER_ROOT_ELEMENT_ID}`));
    };

    const onMouseMove = (event: MouseEvent) => {
      if (lockedRef.current) return;
      const target = document.elementFromPoint(event.clientX, event.clientY);
      const selectable = findInitialSelectableElement(target);
      if (selectable && selectable !== currentElRef.current) {
        historyStackRef.current = [];
        syncBoxFromElement(selectable);
      }
    };

    const interceptPointerPress = (event: Event) => {
      if (isInsideClipperUi(event)) return;
      event.preventDefault();
      event.stopPropagation();
    };

    const onClick = (event: MouseEvent) => {
      if (isInsideClipperUi(event)) return;
      event.preventDefault();
      event.stopPropagation();
      const target = event.target as Element | null;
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
        event.stopPropagation();
        const expanded = expandRegionToParent(curr, historyStackRef.current);
        historyStackRef.current = expanded.stack;
        syncBoxFromElement(expanded.next, true);
        return;
      }

      if (event.key === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        const shrunk = shrinkRegionToChild(curr, historyStackRef.current);
        historyStackRef.current = shrunk.stack;
        syncBoxFromElement(shrunk.next, true);
        return;
      }

      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        event.stopPropagation();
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
    document.addEventListener("pointerdown", interceptPointerPress, true);
    document.addEventListener("mousedown", interceptPointerPress, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);

    return () => {
      document.removeEventListener("mousemove", onMouseMove, true);
      document.removeEventListener("pointerdown", interceptPointerPress, true);
      document.removeEventListener("mousedown", interceptPointerPress, true);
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

  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
  const isBoxVisible = Boolean(
    box &&
      box.width > 0 &&
      box.height > 0 &&
      box.top + box.height > 0 &&
      box.top < vh &&
      box.left + box.width > 0 &&
      box.left < vw,
  );
  const visibleBox = isBoxVisible ? box : null;
  const dockTop = Boolean(
    visibleBox && visibleBox.top + visibleBox.height > vh - 92 && visibleBox.top > 92,
  );
  const clipPath = buildSpotlightClipPath(visibleBox);

  let tagTop = 0;
  if (visibleBox) {
    if (visibleBox.top >= 32) {
      tagTop = visibleBox.top - 28;
    } else if (visibleBox.top + visibleBox.height + 30 <= vh) {
      tagTop = visibleBox.top + visibleBox.height + 6;
    } else {
      tagTop = Math.max(8, visibleBox.top + 8);
    }
  }
  const tagLeft = visibleBox ? Math.min(Math.max(8, visibleBox.left), Math.max(8, vw - 220)) : 0;

  return (
    <>
      <div
        className={`ink-region-scrim ${locked ? "locked" : ""} ${darkHost ? "dark-host" : ""}`}
        style={clipPath ? { clipPath } : undefined}
      />

      {visibleBox ? (
        <>
          <div
            className={`ink-region-box ${locked ? "locked" : ""}`}
            style={{
              left: visibleBox.left,
              top: visibleBox.top,
              width: visibleBox.width,
              height: visibleBox.height,
            }}
          >
            {locked ? (
              <>
                <span className="ink-region-corner tl" />
                <span className="ink-region-corner tr" />
                <span className="ink-region-corner bl" />
                <span className="ink-region-corner br" />
              </>
            ) : null}
          </div>

          <InkTag dot style={{ left: tagLeft, top: tagTop }}>
            <span>
              {t(
                REGION_ROLE_KEYS[visibleBox.tagName as keyof typeof REGION_ROLE_KEYS] ??
                  "clipper.regionTagBlock",
              )}
              {" · "}
              {t("clipper.regionPickerWords", { count: visibleBox.charCount })}
              {visibleBox.imageCount > 0
                ? ` · ${t("clipper.imageCountMeta", { count: visibleBox.imageCount })}`
                : ""}
            </span>
          </InkTag>
        </>
      ) : null}

      <RegionPickerHud
        box={box}
        dockTop={dockTop}
        hasSelection={Boolean(currentElRef.current)}
        locked={locked}
        navCaps={navCaps}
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
