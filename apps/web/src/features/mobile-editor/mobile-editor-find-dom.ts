export const MOBILE_FIND_MARK_ATTR = "data-inkade-mobile-find";
export const MOBILE_FIND_ACTIVE_ATTR = "data-inkade-mobile-find-active";
const OUTLINE_FIND_MATCH_ATTR = "data-mobile-find-match";
const OUTLINE_FIND_ACTIVE_ATTR = "data-mobile-find-active";
const CSS_HIGHLIGHT_ALL = "inkade-find";
const CSS_HIGHLIGHT_ACTIVE = "inkade-find-active";

export interface OutlineMatchEntry {
  readonly range: Range;
  readonly itemEl: HTMLElement | null;
  readonly scrollEl: HTMLElement | null;
}

interface CssHighlightRegistryLike {
  readonly set: (name: string, highlight: unknown) => void;
  readonly delete: (name: string) => void;
}

type HighlightConstructorLike = new (...ranges: AbstractRange[]) => unknown;

function getCssHighlightRuntime(): {
  readonly registry: CssHighlightRegistryLike;
  readonly HighlightCtor: HighlightConstructorLike;
} | null {
  if (typeof globalThis === "undefined") return null;
  const g = globalThis as unknown as {
    readonly CSS?: { readonly highlights?: CssHighlightRegistryLike | undefined } | undefined;
    readonly Highlight?: HighlightConstructorLike | undefined;
  };
  if (
    g.CSS?.highlights &&
    typeof g.CSS.highlights.set === "function" &&
    typeof g.CSS.highlights.delete === "function" &&
    typeof g.Highlight === "function"
  ) {
    return { registry: g.CSS.highlights, HighlightCtor: g.Highlight };
  }
  return null;
}

function clearCssCustomHighlights(): void {
  const runtime = getCssHighlightRuntime();
  if (!runtime) return;
  try {
    runtime.registry.delete(CSS_HIGHLIGHT_ALL);
    runtime.registry.delete(CSS_HIGHLIGHT_ACTIVE);
  } catch {
    // Ignore unsupported highlight cleanup in restricted WebViews.
  }
}

export function clearDomFindMarks(root: HTMLElement | null): void {
  if (!root || typeof document === "undefined") return;
  const marks = root.querySelectorAll<HTMLElement>(`mark[${MOBILE_FIND_MARK_ATTR}]`);
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    parent.replaceChild(document.createTextNode(mark.textContent ?? ""), mark);
    parent.normalize();
  }
}

export function clearOutlineFindAttrs(root: HTMLElement | null): void {
  clearCssCustomHighlights();
  if (!root) return;
  const matched = root.querySelectorAll<HTMLElement>(
    `[${OUTLINE_FIND_MATCH_ATTR}], [${OUTLINE_FIND_ACTIVE_ATTR}]`,
  );
  for (const el of matched) {
    el.removeAttribute(OUTLINE_FIND_MATCH_ATTR);
    el.removeAttribute(OUTLINE_FIND_ACTIVE_ATTR);
  }
}

export function scrollElementSmoothCenter(el: HTMLElement | null): void {
  if (!el || typeof el.scrollIntoView !== "function") return;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
}

export function applyArticleReadDomHighlights(
  root: HTMLElement | null,
  query: string,
): HTMLElement[] {
  clearDomFindMarks(root);
  if (!root || !query || typeof document === "undefined") return [];

  const needle = query.toLowerCase();
  const showText = typeof NodeFilter !== "undefined" ? NodeFilter.SHOW_TEXT : 4;
  const accept = typeof NodeFilter !== "undefined" ? NodeFilter.FILTER_ACCEPT : 1;
  const reject = typeof NodeFilter !== "undefined" ? NodeFilter.FILTER_REJECT : 2;
  const skip = typeof NodeFilter !== "undefined" ? NodeFilter.FILTER_SKIP : 3;

  const walker = document.createTreeWalker(root, showText, {
    acceptNode(node) {
      const parentEl = node.parentElement;
      if (!parentEl) return reject;
      if (
        parentEl.closest(".ProseMirror") ||
        parentEl.closest("[data-inkade-ui-overlay]") ||
        parentEl.closest('[data-testid="document-find-bar"]')
      ) {
        return reject;
      }
      const tag = parentEl.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "TEXTAREA" || tag === "INPUT") {
        return reject;
      }
      const value = node.nodeValue ?? "";
      if (!value) return reject;
      return value.toLowerCase().includes(needle) ? accept : skip;
    },
  });

  const textNodes: Text[] = [];
  let curr = walker.nextNode();
  while (curr) {
    textNodes.push(curr as Text);
    curr = walker.nextNode();
  }

  const createdMarks: HTMLElement[] = [];
  for (const textNode of textNodes) {
    const raw = textNode.nodeValue ?? "";
    const hay = raw.toLowerCase();
    let start = 0;
    const frag = document.createDocumentFragment();
    let changed = false;

    while (start <= hay.length - needle.length) {
      const idx = hay.indexOf(needle, start);
      if (idx === -1) break;
      changed = true;
      if (idx > start) {
        frag.appendChild(document.createTextNode(raw.slice(start, idx)));
      }
      const mark = document.createElement("mark");
      mark.setAttribute(MOBILE_FIND_MARK_ATTR, "true");
      mark.className = "inkade-search-match";
      mark.textContent = raw.slice(idx, idx + needle.length);
      frag.appendChild(mark);
      createdMarks.push(mark);
      start = idx + Math.max(1, needle.length);
    }

    if (changed) {
      if (start < raw.length) {
        frag.appendChild(document.createTextNode(raw.slice(start)));
      }
      textNode.parentNode?.replaceChild(frag, textNode);
    }
  }

  return createdMarks;
}

function isHiddenInsideCollapsedOutline(el: Element): boolean {
  let currentItem = el.closest('[data-outline-item="true"]');
  while (currentItem) {
    const parentItem = currentItem.parentElement?.closest('[data-outline-item="true"]') ?? null;
    if (parentItem?.getAttribute("data-collapsed") === "true") {
      return true;
    }
    currentItem = parentItem;
  }
  return false;
}

export function collectOutlineMatchEntries(
  root: HTMLElement | null,
  query: string,
): OutlineMatchEntry[] {
  if (!root || !query || typeof document === "undefined") return [];
  const needle = query.toLowerCase();
  const showText = typeof NodeFilter !== "undefined" ? NodeFilter.SHOW_TEXT : 4;
  const targets = root.querySelectorAll<HTMLElement>("[data-outline-paragraph], [data-outline-note]");
  const matches: OutlineMatchEntry[] = [];

  for (const blockEl of targets) {
    if (isHiddenInsideCollapsedOutline(blockEl)) continue;
    const itemEl = blockEl.closest<HTMLElement>('[data-outline-item="true"]');
    const walker = document.createTreeWalker(blockEl, showText);
    let current = walker.nextNode();
    while (current) {
      const raw = current.nodeValue ?? "";
      if (raw.length >= needle.length) {
        const hay = raw.toLowerCase();
        let offset = 0;
        while (offset <= hay.length - needle.length) {
          const idx = hay.indexOf(needle, offset);
          if (idx === -1) break;
          const range = document.createRange();
          range.setStart(current, idx);
          range.setEnd(current, idx + needle.length);
          matches.push({ range, itemEl, scrollEl: blockEl });
          offset = idx + Math.max(1, needle.length);
        }
      }
      current = walker.nextNode();
    }
  }

  return matches;
}

export function applyOutlineHighlights(
  root: HTMLElement | null,
  matches: readonly OutlineMatchEntry[],
  activeIndex: number,
): void {
  clearOutlineFindAttrs(root);
  if (matches.length === 0) return;

  const runtime = getCssHighlightRuntime();
  if (runtime) {
    try {
      const allRanges = matches.map((entry) => entry.range);
      runtime.registry.set(CSS_HIGHLIGHT_ALL, new runtime.HighlightCtor(...allRanges));
      const activeEntry = matches[activeIndex];
      if (activeEntry) {
        runtime.registry.set(CSS_HIGHLIGHT_ACTIVE, new runtime.HighlightCtor(activeEntry.range));
      }
    } catch {
      // Fall back to row attributes if Highlight constructor rejects range.
    }
  }

  for (let i = 0; i < matches.length; i += 1) {
    const entry = matches[i]!;
    entry.itemEl?.setAttribute(OUTLINE_FIND_MATCH_ATTR, "true");
    if (i === activeIndex) {
      entry.itemEl?.setAttribute(OUTLINE_FIND_ACTIVE_ATTR, "true");
    }
  }

  const activeEntry = matches[activeIndex];
  scrollElementSmoothCenter(activeEntry?.scrollEl ?? activeEntry?.itemEl ?? null);
}
