import type { ExtractedArticle } from "@inkade/clipper-core/dom";
import type { ClipperReaderLineHeight, ClipperReaderWidth } from "../shared/storage/types.ts";

export const WIDTH_MEASURE_CSS: Readonly<Record<ClipperReaderWidth, string>> = {
  narrow: "65ch",
  default: "72ch",
  wide: "88ch",
};

export const LINE_HEIGHT_CSS: Readonly<Record<ClipperReaderLineHeight, number>> = {
  compact: 1.58,
  standard: 1.8,
  relaxed: 2.02,
};

export const WIDTH_ORDER: readonly ClipperReaderWidth[] = ["narrow", "default", "wide"];

export interface ReaderLightboxState {
  readonly src: string;
  readonly caption: string;
}

function normalizeHeadingCompare(text: string): string {
  return text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "").trim();
}

export function stripDuplicateLeadingH1(safeHtml: string, articleTitle: string): string {
  if (!safeHtml || !articleTitle.trim() || typeof DOMParser === "undefined") return safeHtml;
  try {
    const parsed = new DOMParser().parseFromString(safeHtml, "text/html");
    const firstEl = parsed.body.firstElementChild;
    if (firstEl && firstEl.tagName.toUpperCase() === "H1") {
      const h1Norm = normalizeHeadingCompare(firstEl.textContent ?? "");
      const titleNorm = normalizeHeadingCompare(articleTitle);
      if (h1Norm && titleNorm && (h1Norm === titleNorm || titleNorm.startsWith(h1Norm))) {
        firstEl.remove();
        return parsed.body.innerHTML;
      }
    }
  } catch {
    // Keep sanitized HTML intact on parse issues.
  }
  return safeHtml;
}

export function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  return Boolean(target.closest("input, textarea, select, [contenteditable='true']"));
}

export function formatPublishedDate(raw?: string): string {
  if (!raw?.trim()) return "";
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return raw.trim().slice(0, 10);
  const y = parsed.getFullYear();
  const m = String(parsed.getMonth() + 1).padStart(2, "0");
  const d = String(parsed.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function estimateWordCountAndMinutes(article: ExtractedArticle): {
  readonly words: number;
  readonly minutes: number;
} {
  const words =
    article.meta.wordCount && article.meta.wordCount > 0
      ? article.meta.wordCount
      : Math.max(1, article.markdown.trim().split(/\s+/).length);
  const minutes = Math.max(1, Math.round(words / 240));
  return { words, minutes };
}

export function shouldShowAuthor(authorLabel: string, siteLabel: string): boolean {
  return (
    Boolean(authorLabel) &&
    normalizeHeadingCompare(authorLabel) !== normalizeHeadingCompare(siteLabel)
  );
}

export function shouldShowReaderDeck(article: ExtractedArticle): boolean {
  const descNorm = normalizeHeadingCompare(article.meta.description ?? "");
  if (!descNorm) return false;
  const titleNorm = normalizeHeadingCompare(article.title);
  if (descNorm === titleNorm) return false;
  const bodyNorm = normalizeHeadingCompare(
    (article.markdown || article.cleanHtml.replace(/<[^>]+>/g, " ")).slice(0, 2400),
  );
  if (!bodyNorm) return true;
  if (bodyNorm.includes(descNorm)) return false;
  const probeLen = Math.min(descNorm.length, 48);
  if (probeLen >= 18 && bodyNorm.includes(descNorm.slice(0, probeLen))) return false;
  return true;
}

export function resolveFaviconUrl(article: ExtractedArticle, faviconBroken: boolean): string | null {
  if (!article || faviconBroken) return null;
  const explicitFavicon = article.meta.favicon?.trim();
  if (explicitFavicon && /^https?:\/\//i.test(explicitFavicon)) return explicitFavicon;
  let faviconUrl: string | null;
  try {
    faviconUrl = new URL("/favicon.ico", article.url).href;
  } catch {
    faviconUrl = article.meta.domain ? `https://${article.meta.domain}/favicon.ico` : null;
  }
  return faviconUrl;
}

function escapeHtml(value: string): string {
  return value.replace(/[<>&"']/g, (ch) => {
    switch (ch) {
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case "&":
        return "&amp;";
      case '"':
        return "&quot;";
      case "'":
        return "&#39;";
      default:
        return ch;
    }
  });
}

export function printSanitizedReaderArticle(article: ExtractedArticle, safeHtml: string): void {
  if (typeof document === "undefined") return;
  const iframe = document.createElement("iframe");
  iframe.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;";
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument;
  const win = iframe.contentWindow;
  if (!doc || !win) {
    iframe.remove();
    return;
  }
  const safeTitle = escapeHtml(article.title);
  const metaLine = [article.meta.author, article.meta.site || article.meta.domain, article.url]
    .filter((part): part is string => Boolean(part))
    .map(escapeHtml)
    .join(" · ");
  doc.open();
  doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>${safeTitle}</title><style>
    body { font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", sans-serif; color: #171717; max-width: 72ch; margin: 28px auto; padding: 0 20px; line-height: 1.75; font-size: 14px; }
    h1 { font-size: 24px; margin: 0 0 8px; line-height: 1.25; }
    .meta { color: #52525b; font-size: 12px; margin-bottom: 20px; padding-bottom: 12px; border-bottom: 1px solid #e5e7eb; }
    img { max-width: 100%; height: auto; }
    pre { background: #f4f4f5; padding: 12px; border-radius: 6px; overflow: hidden; white-space: pre-wrap; }
    blockquote { border-left: 3px solid #d4d4d8; margin: 12px 0; padding: 4px 12px; color: #52525b; }
  </style></head><body><h1>${safeTitle}</h1><div class="meta">${metaLine}</div>${safeHtml}</body></html>`);
  doc.close();
  const cleanup = () => {
    iframe.remove();
  };
  win.onafterprint = cleanup;
  window.setTimeout(() => {
    try {
      win.focus();
      win.print();
    } finally {
      window.setTimeout(cleanup, 1200);
    }
  }, 60);
}
