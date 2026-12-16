export interface RectLike {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

export function isSameRect(
  a: RectLike | null,
  b: RectLike | null,
  epsilon = 0,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (epsilon <= 0) {
    return (
      a.top === b.top &&
      a.left === b.left &&
      a.width === b.width &&
      a.height === b.height
    );
  }
  return (
    Math.abs(a.top - b.top) < epsilon &&
    Math.abs(a.left - b.left) < epsilon &&
    Math.abs(a.width - b.width) < epsilon &&
    Math.abs(a.height - b.height) < epsilon
  );
}

export function getCssSize(element: HTMLElement): { readonly width: number; readonly height: number } {
  const style = getComputedStyle(element);
  const width = Number.parseFloat(style.width) || 0;
  const height = Number.parseFloat(style.height) || 0;
  if (
    Math.round(width) !== element.offsetWidth ||
    Math.round(height) !== element.offsetHeight
  ) {
    return { width: element.offsetWidth, height: element.offsetHeight };
  }
  return { width, height };
}

export function getTransformScale(
  element: HTMLElement,
  cssSize: { readonly width: number; readonly height: number } = getCssSize(element),
  rect: Pick<DOMRect, "width" | "height"> = element.getBoundingClientRect(),
): { readonly scaleX: number; readonly scaleY: number } {
  return {
    scaleX: cssSize.width > 0 ? rect.width / cssSize.width : 1,
    scaleY: cssSize.height > 0 ? rect.height / cssSize.height : 1,
  };
}
