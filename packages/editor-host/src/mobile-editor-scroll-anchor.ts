import type { MobileScrollAnchor } from "@inkade/core/pure";

const MAX_SNIPPET_LENGTH = 160;
const MAX_HEADING_LENGTH = 300;
const CANDIDATE_SELECTOR = "h1, h2, h3, h4, p, li, blockquote";

function normalizeBlockText(el: Element | null | undefined, maxLen: number): string | undefined {
  const raw = el?.textContent?.replace(/\s+/g, " ").trim();
  if (!raw) return undefined;
  return raw.length > maxLen ? raw.slice(0, maxLen) : raw;
}

export function resolveCurrentScrollY(): number {
  if (typeof window === "undefined" || typeof document === "undefined") return 0;
  return Math.max(0, window.scrollY || document.documentElement?.scrollTop || 0);
}

export function resolveMaxScroll(): number {
  if (typeof window === "undefined" || typeof document === "undefined") return 0;
  const scrollHeight = document.documentElement?.scrollHeight ?? 0;
  return Math.max(0, scrollHeight - (window.innerHeight || 0));
}

function findTopVisibleBlock(container: HTMLElement | null): {
  readonly headingText?: string;
  readonly textSnippet?: string;
} {
  if (!container) return {};
  const blocks = container.querySelectorAll(CANDIDATE_SELECTOR);
  let lastHeading: string | undefined;
  for (const el of blocks) {
    const tag = el.tagName.toUpperCase();
    const isHeading = tag === "H1" || tag === "H2" || tag === "H3" || tag === "H4";
    const rect = el.getBoundingClientRect?.();
    if (!rect) continue;
    if (isHeading && rect.top <= 48) {
      lastHeading = normalizeBlockText(el, MAX_HEADING_LENGTH);
    }
    if (rect.bottom >= 0 && rect.top >= -16 && rect.top <= 160) {
      const text = normalizeBlockText(el, isHeading ? MAX_HEADING_LENGTH : MAX_SNIPPET_LENGTH);
      if (!text) continue;
      return isHeading
        ? { headingText: text }
        : {
            ...(lastHeading ? { headingText: lastHeading } : {}),
            textSnippet: text,
          };
    }
  }
  return lastHeading ? { headingText: lastHeading } : {};
}

export function captureScrollAnchor(container: HTMLElement | null): MobileScrollAnchor {
  const scrollY = resolveCurrentScrollY();
  const maxScroll = resolveMaxScroll();
  const progress =
    maxScroll > 0 ? Math.min(1, Math.max(0, scrollY / maxScroll)) : 0;
  const semantic = findTopVisibleBlock(container);
  return {
    progress,
    scrollY,
    ...(semantic.headingText ? { headingText: semantic.headingText } : {}),
    ...(semantic.textSnippet ? { textSnippet: semantic.textSnippet } : {}),
  };
}

function applyWindowScrollTop(targetY: number): void {
  const clamped = Math.max(0, Math.round(targetY));
  if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
    window.scrollTo({ top: clamped, behavior: "auto" });
  }
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.scrollTop = clamped;
  }
}

export function restoreScrollAnchor(
  container: HTMLElement | null,
  anchor: MobileScrollAnchor,
): number {
  const currentScrollY = resolveCurrentScrollY();
  const maxScroll = resolveMaxScroll();

  if (container && (anchor.textSnippet || anchor.headingText)) {
    const blocks = container.querySelectorAll(CANDIDATE_SELECTOR);
    if (anchor.textSnippet) {
      for (const el of blocks) {
        const text = normalizeBlockText(el, MAX_SNIPPET_LENGTH);
        if (text && (text === anchor.textSnippet || text.includes(anchor.textSnippet))) {
          const rect = el.getBoundingClientRect?.();
          if (rect && (rect.top !== 0 || rect.bottom !== 0)) {
            const target = Math.max(0, currentScrollY + rect.top - 12);
            applyWindowScrollTop(target);
            return target;
          }
        }
      }
    }
    if (anchor.headingText) {
      for (const el of blocks) {
        const tag = el.tagName.toUpperCase();
        if (tag !== "H1" && tag !== "H2" && tag !== "H3" && tag !== "H4") continue;
        const text = normalizeBlockText(el, MAX_HEADING_LENGTH);
        if (text && text === anchor.headingText) {
          const rect = el.getBoundingClientRect?.();
          if (rect && (rect.top !== 0 || rect.bottom !== 0)) {
            const target = Math.max(0, currentScrollY + rect.top - 12);
            applyWindowScrollTop(target);
            return target;
          }
        }
      }
    }
  }

  const fallbackTarget =
    maxScroll > 0
      ? Math.round(anchor.progress * maxScroll)
      : Math.round(anchor.scrollY ?? 0);
  applyWindowScrollTop(fallbackTarget);
  return Math.max(0, fallbackTarget);
}
