/**
 * Renders a dragged element at its exact source geometry with a crisp lift shadow,
 * stripping duplicate DOM `id` attributes so native drag previews never collide with the page.
 */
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
