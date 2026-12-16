interface PdfSelectionPopoverPoint {
  readonly top: number;
  readonly left: number;
}

export interface PdfSelectionPopoverSize {
  readonly width: number;
  readonly height: number;
}

interface PdfSelectionPopoverViewport {
  readonly width: number;
  readonly height: number;
}

/** Keeps the fixed selection swatch bar fully inside the viewport with a breathable edge margin. */
export function clampPdfSelectionPopoverToViewport(
  anchor: PdfSelectionPopoverPoint,
  size: PdfSelectionPopoverSize,
  viewport: PdfSelectionPopoverViewport,
  margin = 8,
): PdfSelectionPopoverPoint {
  const maxLeft = Math.max(margin, viewport.width - size.width - margin);
  const maxTop = Math.max(margin, viewport.height - size.height - margin);
  return {
    left: Math.min(Math.max(anchor.left, margin), maxLeft),
    top: Math.min(Math.max(anchor.top, margin), maxTop),
  };
}
