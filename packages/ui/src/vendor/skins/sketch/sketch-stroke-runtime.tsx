"use client";

import { useEffect } from "react";
import { sketchStrokeImage } from "./sketch-stroke.ts";

const outlineCandidates = "[data-control-family][data-slot], [data-control-family][data-control='true']";
const outlineEvents = ["focusin", "focusout", "pointerover", "pointerout", "transitionend"] as const;
const SKETCH_SKIN_SELECTOR = '[data-skin="sketch"]';
/**
 * Attributes that can change a control's computed outline paint. `style` is included because
 * Control UI renders some variants inline, but the runtime's own `--sketch-outline-*` writes are
 * recognised and skipped (see `isSelfStyleMutation`).
 */
const PAINT_ATTRIBUTES = ["class", "style", "hidden", "disabled"] as const;

function readOutlinePaint(style: CSSStyleDeclaration): { color: string; width: number } | null {
  const outlineColor = style.getPropertyValue("--sketch-outline-color").trim();
  const outlineWidth = Number.parseFloat(style.getPropertyValue("--sketch-outline-width"));
  if (outlineColor && outlineWidth > 0) return { color: outlineColor, width: outlineWidth };
  if (outlineColor) return null;

  const borderWidths = [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth];
  const borderColors = [style.borderTopColor, style.borderRightColor, style.borderBottomColor, style.borderLeftColor];
  const borderStyles = [style.borderTopStyle, style.borderRightStyle, style.borderBottomStyle, style.borderLeftStyle];
  const hasUniformBorder =
    borderWidths.every((width) => width === style.borderTopWidth && Number.parseFloat(width) > 0) &&
    borderColors.every((color) => color === style.borderTopColor) &&
    borderStyles.every((borderStyle) => borderStyle === "solid");
  if (!hasUniformBorder) return null;
  return { color: style.borderTopColor, width: Number.parseFloat(style.borderTopWidth) };
}

/** Controls matching the sketch outline recipe inside `root` (never the whole document). */
function collectOutlineControls(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(outlineCandidates));
}

function containsSketchBoundary(node: Node): boolean {
  if (!(node instanceof Element)) return false;
  return node.matches("[data-skin]") || node.querySelector("[data-skin]") !== null;
}

interface OriginalOutlineStyle {
  readonly image: string;
  readonly borderWidth: string;
  readonly slice: string;
}

/**
 * Paints hand-drawn borders on Control UI controls while the `sketch` skin is active.
 *
 * The controller only observes the mounted sketch skin subtrees, tracks the individual controls a
 * mutation can actually restyle instead of re-querying every control in `document.body`, and caches
 * a per-control paint signature so an unchanged control never rebuilds its SVG outline image (the
 * data-URI build is the expensive part and used to run on every mutated frame).
 */
class SketchStrokeController {
  private readonly previousStyles = new Map<HTMLElement, OriginalOutlineStyle>();
  private readonly paintSignatures = new WeakMap<HTMLElement, string>();
  private readonly writtenStyleAttributes = new WeakMap<HTMLElement, string>();
  private readonly dirtyControls = new Set<HTMLElement>();
  private readonly resizeObserver: ResizeObserver;
  private readonly paintObserver: MutationObserver;
  private readonly discoveryObserver: MutationObserver;
  private roots: HTMLElement[] = [];
  private scheduledFrame = 0;
  private staleCheckPending = false;

  constructor() {
    this.resizeObserver = new ResizeObserver((entries) => {
      for (const { target } of entries) {
        if (target instanceof HTMLElement) this.dirtyControls.add(target);
      }
      this.scheduleOutlines();
    });
    this.paintObserver = new MutationObserver((records) => this.handlePaintMutations(records));
    this.discoveryObserver = new MutationObserver((records) => this.handleRootDiscovery(records));
  }

  start(): void {
    this.discoveryObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ["data-skin"],
      childList: true,
      subtree: true,
    });
    for (const event of outlineEvents) document.addEventListener(event, this.handleOutlineEvent);
    this.observeRoots();
  }

  stop(): void {
    cancelAnimationFrame(this.scheduledFrame);
    this.paintObserver.disconnect();
    this.discoveryObserver.disconnect();
    this.resizeObserver.disconnect();
    for (const event of outlineEvents) document.removeEventListener(event, this.handleOutlineEvent);
    for (const control of [...this.previousStyles.keys()]) this.restoreOutline(control);
  }

  private readonly restoreOutline = (control: HTMLElement): void => {
    const previousStyle = this.previousStyles.get(control);
    if (!previousStyle) return;
    if (previousStyle.image) control.style.setProperty("--sketch-outline-image", previousStyle.image);
    else control.style.removeProperty("--sketch-outline-image");
    if (previousStyle.borderWidth) control.style.setProperty("--sketch-recipe-outline-width", previousStyle.borderWidth);
    else control.style.removeProperty("--sketch-recipe-outline-width");
    if (previousStyle.slice) control.style.setProperty("--sketch-outline-slice", previousStyle.slice);
    else control.style.removeProperty("--sketch-outline-slice");
    this.previousStyles.delete(control);
    this.paintSignatures.delete(control);
    // Record the attribute we just produced, so the restore's own writes are not re-observed.
    this.writtenStyleAttributes.set(control, control.getAttribute("style") ?? "");
    this.resizeObserver.unobserve(control);
  };

  private readonly drawOutline = (control: HTMLElement): void => {
    const style = getComputedStyle(control);
    const paint = readOutlinePaint(style);
    if (!paint) {
      this.restoreOutline(control);
      return;
    }
    if (!this.previousStyles.has(control)) {
      this.previousStyles.set(control, {
        image: control.style.getPropertyValue("--sketch-outline-image"),
        borderWidth: control.style.getPropertyValue("--sketch-recipe-outline-width"),
        slice: control.style.getPropertyValue("--sketch-outline-slice"),
      });
      this.resizeObserver.observe(control);
    }
    const width = control.offsetWidth;
    const height = control.offsetHeight;
    if (width < 8 || height < 8) {
      this.paintSignatures.delete(control);
      return;
    }
    const radius = Number.parseFloat(style.borderTopLeftRadius);
    const nearSquare = Math.abs(width - height) < Math.min(width, height) * 0.2;
    const oval = nearSquare && radius >= Math.min(width, height) / 2;
    const signature = `${paint.color}|${paint.width}|${width}|${height}|${radius}|${oval}`;
    if (this.paintSignatures.get(control) === signature) return;
    const image = sketchStrokeImage(width, height, radius, paint.color, oval, paint.width);
    this.paintSignatures.set(control, signature);
    if (control.style.getPropertyValue("--sketch-outline-image") === image) return;
    control.style.setProperty("--sketch-outline-image", image);
    control.style.setProperty("--sketch-recipe-outline-width", "0px");
    // border-image drops the image's middle, so the kept band has to reach as deep as the corner arc; staying under half the short side leaves every edge a tile to stretch.
    const shortSide = Math.min(width, height);
    const cornerDepth = Math.min(radius, shortSide / 2) * 0.3;
    const slice = Math.max(4, Math.min(Math.floor(shortSide / 2) - 1, Math.ceil(paint.width * 2 + 1 + cornerDepth)));
    control.style.setProperty("--sketch-outline-slice", String(slice));
    this.writtenStyleAttributes.set(control, control.getAttribute("style") ?? "");
  };

  private readonly removeStaleOutlines = (): void => {
    for (const control of [...this.previousStyles.keys()]) {
      const hasSketchSkin = control.closest("[data-skin]")?.getAttribute("data-skin") === "sketch";
      const hasOutline = control.isConnected && control.matches(outlineCandidates) && hasSketchSkin;
      if (!hasOutline) this.restoreOutline(control);
    }
  };

  private readonly syncOutlines = (): void => {
    for (const control of this.dirtyControls) {
      if (control.isConnected) this.drawOutline(control);
    }
    this.dirtyControls.clear();
    if (this.staleCheckPending) {
      this.staleCheckPending = false;
      this.removeStaleOutlines();
    }
  };

  private readonly scheduleOutlines = (): void => {
    if (this.scheduledFrame) return;
    this.scheduledFrame = requestAnimationFrame(() => {
      this.scheduledFrame = 0;
      this.syncOutlines();
    });
  };

  private markDirty(root: ParentNode): void {
    for (const control of collectOutlineControls(root)) this.dirtyControls.add(control);
  }

  /**
   * True when a `style` record was produced by the runtime's own `--sketch-outline-*` writes, so
   * style writes never re-arm the observer into another paint pass.
   */
  private isSelfStyleMutation(record: MutationRecord): boolean {
    if (record.attributeName !== "style" || !(record.target instanceof HTMLElement)) return false;
    const written = this.writtenStyleAttributes.get(record.target);
    // Comparing the whole style attribute keeps external inline-style edits observable: only the
    // byte-identical attribute the runtime produced is treated as its own write.
    return written !== undefined && record.target.getAttribute("style") === written;
  }

  private handlePaintMutations(records: readonly MutationRecord[]): void {
    for (const record of records) {
      if (record.type === "attributes") {
        if (this.isSelfStyleMutation(record)) continue;
        const target = record.target;
        if (!(target instanceof HTMLElement)) continue;
        if (target.matches(outlineCandidates)) this.dirtyControls.add(target);
        // A class/variant change on a container restyles its descendants (and their border paint).
        else this.markDirty(target);
        continue;
      }
      for (const node of record.addedNodes) {
        if (node instanceof Element) this.markDirty(node);
      }
      if (record.removedNodes.length > 0) this.staleCheckPending = true;
    }
    this.scheduleOutlines();
  }

  private observeRoots(): void {
    const nextRoots = Array.from(document.body.querySelectorAll<HTMLElement>(SKETCH_SKIN_SELECTOR));
    const unchanged =
      nextRoots.length === this.roots.length && nextRoots.every((root, index) => root === this.roots[index]);
    if (!unchanged) {
      this.paintObserver.disconnect();
      this.roots = nextRoots;
      for (const root of this.roots) {
        this.paintObserver.observe(root, {
          attributes: true,
          attributeFilter: [...PAINT_ATTRIBUTES],
          childList: true,
          subtree: true,
        });
      }
      this.staleCheckPending = true;
    }
    for (const root of this.roots) this.markDirty(root);
    this.scheduleOutlines();
  }

  private handleRootDiscovery(records: readonly MutationRecord[]): void {
    let rescan = false;
    for (const record of records) {
      if (record.type === "attributes") {
        if (record.attributeName === "data-skin") rescan = true;
        continue;
      }
      for (const node of [...record.addedNodes, ...record.removedNodes]) {
        if (containsSketchBoundary(node)) rescan = true;
      }
    }
    if (rescan) this.observeRoots();
  }

  private readonly handleOutlineEvent = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const control = target.closest<HTMLElement>(outlineCandidates);
    if (!control) return;
    if (control.closest("[data-skin]")?.getAttribute("data-skin") !== "sketch") return;
    this.dirtyControls.add(control);
    this.scheduleOutlines();
  };
}

export function SketchStrokeRuntime(): null {
  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof document === "undefined" ||
      typeof ResizeObserver === "undefined" ||
      typeof MutationObserver === "undefined"
    ) {
      return;
    }
    const controller = new SketchStrokeController();
    controller.start();
    return () => controller.stop();
  }, []);

  return null;
}
