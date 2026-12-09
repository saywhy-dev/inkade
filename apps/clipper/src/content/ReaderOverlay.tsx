import type { ExtractedArticle } from "@inkade/clipper-core/dom";
import type { DocumentHighlight, DocumentId, HighlightId } from "@inkade/core/clipper-lite";
import { useInkadeTranslation } from "@inkade/i18n/clipper";
import {
  BookmarkCheckIcon,
  CloseIcon,
  CopyIcon,
  ExternalLinkIcon,
  PanelLeftIcon,
  PrinterIcon,
} from "./page-ui-icons.tsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CLIPPER_READER_FONT_SIZE, clampReaderFontSize } from "../shared/clipper-catalog.ts";
import type {
  ClipperReaderFontFamily,
  ClipperReaderLineHeight,
  ClipperReaderTheme,
  ClipperReaderWidth,
} from "../shared/storage/types.ts";
import { INKADE_UI_CHROME_PROPS } from "./overlay-geometry.ts";
import { sanitizeReaderHtml } from "./reader-sanitizer.ts";
import { ReaderPrefsPopover, type ReaderPrefsUpdate } from "./ReaderPrefsPopover.tsx";
import { ReaderSideRail, type ReaderRailTab, type ReaderTocEntry } from "./ReaderSideRail.tsx";

export type { ReaderPrefsUpdate };

const WIDTH_MEASURE_CSS: Readonly<Record<ClipperReaderWidth, string>> = {
  narrow: "65ch",
  default: "72ch",
  wide: "88ch",
};

const LINE_HEIGHT_CSS: Readonly<Record<ClipperReaderLineHeight, number>> = {
  compact: 1.58,
  standard: 1.8,
  relaxed: 2.02,
};

const WIDTH_ORDER: readonly ClipperReaderWidth[] = ["narrow", "default", "wide"];

function normalizeHeadingCompare(text: string): string {
  return text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "").trim();
}

function stripDuplicateLeadingH1(safeHtml: string, articleTitle: string): string {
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

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  return Boolean(target.closest("input, textarea, select, [contenteditable='true']"));
}

function formatPublishedDate(raw?: string): string {
  if (!raw?.trim()) return "";
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return raw.trim().slice(0, 10);
  const y = parsed.getFullYear();
  const m = String(parsed.getMonth() + 1).padStart(2, "0");
  const d = String(parsed.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function estimateWordCountAndMinutes(article: ExtractedArticle): {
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

function printSanitizedReaderArticle(article: ExtractedArticle, safeHtml: string): void {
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
  const safeTitle = article.title.replace(/[<>&"]/g, (ch) =>
    ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[ch] ?? ch,
  );
  const metaLine = [article.meta.author, article.meta.site || article.meta.domain, article.url]
    .filter(Boolean)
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

export interface ReaderOverlayProps {
  readonly open: boolean;
  readonly article: ExtractedArticle | null;
  readonly loading?: boolean | undefined;
  readonly documentId?: DocumentId | undefined;
  readonly highlights?: readonly DocumentHighlight[] | undefined;
  readonly theme?: ClipperReaderTheme | undefined;
  readonly fontSize?: number | undefined;
  readonly fontFamily?: ClipperReaderFontFamily | undefined;
  readonly lineHeight?: ClipperReaderLineHeight | undefined;
  readonly width?: ClipperReaderWidth | undefined;
  readonly onPrefsChange?: ((prefs: ReaderPrefsUpdate) => void) | undefined;
  readonly onArticleElementChange?: ((el: HTMLElement | null) => void) | undefined;
  readonly onScrollContainerChange?: ((el: HTMLElement | null) => void) | undefined;
  readonly onScrollToHighlight?: ((highlightId: HighlightId) => void) | undefined;
  readonly onTopClipChange?: ((px: number) => void) | undefined;
  readonly onOpenInInkade?: ((documentId: DocumentId) => void) | undefined;
  readonly onCopiedMarkdown?: (() => void) | undefined;
  readonly onClip: (article: ExtractedArticle) => Promise<void>;
  readonly onClose: () => void;
}

export function ReaderOverlay({
  open,
  article,
  loading = false,
  documentId,
  highlights = [],
  theme = "sepia",
  fontSize = CLIPPER_READER_FONT_SIZE.default,
  fontFamily = "sans",
  lineHeight = "standard",
  width = "default",
  onPrefsChange,
  onArticleElementChange,
  onScrollContainerChange,
  onScrollToHighlight,
  onTopClipChange,
  onOpenInInkade,
  onCopiedMarkdown,
  onClip,
  onClose,
}: ReaderOverlayProps) {
  const { t } = useInkadeTranslation();
  const [saving, setSaving] = useState(false);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const [railTab, setRailTab] = useState<ReaderRailTab>("toc");
  const [zenMode, setZenMode] = useState(false);
  const [zenHovered, setZenHovered] = useState(false);
  const [tocItems, setTocItems] = useState<readonly ReaderTocEntry[]>([]);
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
  const [faviconBroken, setFaviconBroken] = useState(false);
  const [lightbox, setLightbox] = useState<{ readonly src: string; readonly caption: string } | null>(
    null,
  );
  const [isDesktopWide, setIsDesktopWide] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1280 : true,
  );

  const backdropRef = useRef<HTMLDivElement | null>(null);
  const articleElRef = useRef<HTMLElement | null>(null);
  const progressBarRef = useRef<HTMLDivElement | null>(null);
  const stickyTitleRef = useRef<HTMLSpanElement | null>(null);
  const scrollRafRef = useRef(0);
  const tocItemsRef = useRef<readonly ReaderTocEntry[]>([]);
  const activeHeadingIdRef = useRef<string | null>(null);
  const safeFontSize = clampReaderFontSize(fontSize);

  const emitPrefs = useCallback(
    (patch: Partial<ReaderPrefsUpdate>) => {
      onPrefsChange?.({
        readerTheme: patch.readerTheme ?? theme,
        readerFontSize: patch.readerFontSize ?? safeFontSize,
        readerFontFamily: patch.readerFontFamily ?? fontFamily,
        readerLineHeight: patch.readerLineHeight ?? lineHeight,
        readerWidth: patch.readerWidth ?? width,
      });
    },
    [fontFamily, lineHeight, onPrefsChange, safeFontSize, theme, width],
  );

  const handleSave = useCallback(async () => {
    if (!article) return;
    setSaving(true);
    try {
      await onClip(article);
    } catch {
      // Caller surfaces error feedback.
    } finally {
      setSaving(false);
    }
  }, [article, onClip]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onResize = () => setIsDesktopWide(window.innerWidth >= 1280);
    window.addEventListener("resize", onResize, { passive: true });
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    setFaviconBroken(false);
  }, [article?.url]);

  useEffect(() => {
    const headerVisible = open && (!zenMode || zenHovered);
    onTopClipChange?.(headerVisible ? 52 : 0);
  }, [onTopClipChange, open, zenHovered, zenMode]);

  // Lock background page scroll + layered Escape stack + guarded Reader hotkeys
  useEffect(() => {
    if (!open || typeof document === "undefined") return;
    const prevOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        event.stopPropagation();
        void handleSave();
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (lightbox) {
          setLightbox(null);
        } else if (prefsOpen) {
          setPrefsOpen(false);
        } else if (railOpen && !isDesktopWide) {
          setRailOpen(false);
        } else if (zenMode) {
          setZenMode(false);
        } else {
          onClose();
        }
        return;
      }

      if (event.metaKey || event.ctrlKey || event.altKey || isEditableKeyboardTarget(event.target)) {
        return;
      }

      const key = event.key.toLowerCase();
      if (key === "a") {
        event.preventDefault();
        setPrefsOpen((v) => !v);
      } else if (key === "t") {
        event.preventDefault();
        setRailTab("toc");
        setRailOpen((v) => (railTab === "toc" ? !v : true));
      } else if (key === "h") {
        event.preventDefault();
        setRailTab("highlights");
        setRailOpen((v) => (railTab === "highlights" ? !v : true));
      } else if (key === "z") {
        event.preventDefault();
        setZenMode((v) => !v);
      } else if (key === "+" || key === "=") {
        event.preventDefault();
        emitPrefs({ readerFontSize: clampReaderFontSize(safeFontSize + 1) });
      } else if (key === "-") {
        event.preventDefault();
        emitPrefs({ readerFontSize: clampReaderFontSize(safeFontSize - 1) });
      } else if (key === "[" || key === "]") {
        event.preventDefault();
        const idx = WIDTH_ORDER.indexOf(width);
        const nextIdx = Math.max(0, Math.min(WIDTH_ORDER.length - 1, idx + (key === "]" ? 1 : -1)));
        emitPrefs({ readerWidth: WIDTH_ORDER[nextIdx]! });
      } else if (key === "j" || key === "k") {
        event.preventDefault();
        backdropRef.current?.scrollBy({
          top: key === "j" ? 180 : -180,
          behavior: "smooth",
        });
      }
    };

    window.addEventListener("keydown", onKeyDown, false);
    return () => {
      document.documentElement.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown, false);
    };
  }, [
    emitPrefs,
    handleSave,
    isDesktopWide,
    lightbox,
    onClose,
    open,
    prefsOpen,
    railOpen,
    railTab,
    safeFontSize,
    width,
    zenMode,
  ]);

  useEffect(() => {
    if (!open || !article) {
      onArticleElementChange?.(null);
      onScrollContainerChange?.(null);
      setTocItems([]);
      setActiveHeadingId(null);
      setPrefsOpen(false);
      setLightbox(null);
    }
  }, [article, onArticleElementChange, onScrollContainerChange, open]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== 0) window.cancelAnimationFrame(scrollRafRef.current);
    };
  }, []);

  const safeHtml = useMemo(() => {
    if (!article?.cleanHtml) return "";
    const sanitized = sanitizeReaderHtml(article.cleanHtml);
    return stripDuplicateLeadingH1(sanitized, article.title);
  }, [article?.cleanHtml, article?.title]);

  // Extract TOC headings (h1–h4) and inject <pre> copy buttons
  useEffect(() => {
    const el = articleElRef.current;
    if (!open || !article || !el) {
      setTocItems([]);
      return;
    }

    const nodes = Array.from(el.querySelectorAll("h1, h2, h3, h4"));
    const entries: ReaderTocEntry[] = [];
    for (let i = 0; i < nodes.length; i += 1) {
      const heading = nodes[i] as HTMLElement;
      const text = (heading.textContent ?? "").trim();
      if (!text) continue;
      const id = `ink-toc-${i}`;
      heading.setAttribute("data-ink-toc-id", id);
      const level = Number(heading.tagName.slice(1)) || 2;
      entries.push({ id, text, level, element: heading });
    }
    setTocItems(entries);
    tocItemsRef.current = entries;
    const initialActive = entries[0]?.id ?? null;
    activeHeadingIdRef.current = initialActive;
    setActiveHeadingId(initialActive);

    // Attach crisp hover copy buttons to code blocks
    const copyButtons: HTMLButtonElement[] = [];
    const preBlocks = Array.from(el.querySelectorAll("pre"));
    const copyLabel = t("clipper.readerCodeCopyBtn");
    const copiedLabel = t("clipper.readerCodeCopiedBtn");
    for (const pre of preBlocks) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ink-code-copy-btn";
      btn.textContent = copyLabel;
      btn.setAttribute("data-inkade-ui-chrome", "true");
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const codeText = pre.querySelector("code")?.textContent ?? pre.textContent ?? "";
        void navigator.clipboard
          ?.writeText(codeText.trim())
          .then(() => {
            btn.textContent = copiedLabel;
            window.setTimeout(() => {
              btn.textContent = copyLabel;
            }, 1600);
          })
          .catch(() => {
            // Clipboard write may be blocked by host document policy.
          });
      });
      pre.appendChild(btn);
      copyButtons.push(btn);
    }

    // Image click-to-zoom lightbox listener
    const onArticleClick = (ev: MouseEvent) => {
      const target = ev.target;
      if (target instanceof HTMLImageElement && target.src) {
        const figure = target.closest("figure");
        const caption = figure?.querySelector("figcaption")?.textContent?.trim() || target.alt || "";
        setLightbox({ src: target.src, caption });
      }
    };
    el.addEventListener("click", onArticleClick);

    return () => {
      tocItemsRef.current = [];
      el.removeEventListener("click", onArticleClick);
      for (const btn of copyButtons) btn.remove();
    };
  }, [article, open, safeHtml, t]);

  if (!open) return null;

  const handleBackdropScroll = () => {
    if (scrollRafRef.current !== 0) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = 0;
      const el = backdropRef.current;
      if (!el) return;
      const scrollable = Math.max(1, el.scrollHeight - el.clientHeight);
      const ratio = Math.max(0, Math.min(1, el.scrollTop / scrollable));
      if (progressBarRef.current) {
        progressBarRef.current.style.transform = `scaleX(${ratio.toFixed(4)})`;
      }
      if (stickyTitleRef.current) {
        stickyTitleRef.current.classList.toggle("visible", el.scrollTop > 120);
      }
      const entries = tocItemsRef.current;
      if (entries.length > 0) {
        let nextActive = entries[0]!.id;
        if (el.scrollTop <= 24) {
          nextActive = entries[0]!.id;
        } else if (el.scrollTop + el.clientHeight >= el.scrollHeight - 24) {
          nextActive = entries[entries.length - 1]!.id;
        } else {
          for (const entry of entries) {
            if (entry.element.getBoundingClientRect().top <= 112) {
              nextActive = entry.id;
            } else {
              break;
            }
          }
        }
        if (nextActive !== activeHeadingIdRef.current) {
          activeHeadingIdRef.current = nextActive;
          setActiveHeadingId(nextActive);
        }
      }
    });
  };

  const handleCopyMarkdown = async () => {
    if (!article) return;
    try {
      await navigator.clipboard.writeText(article.markdown);
      onCopiedMarkdown?.();
    } catch (err) {
      console.warn("[Inkade Clipper] Failed to copy reader markdown:", err);
    }
  };

  const handleResetDefaults = () => {
    emitPrefs({
      readerTheme: "sepia",
      readerFontSize: CLIPPER_READER_FONT_SIZE.default,
      readerFontFamily: "sans",
      readerLineHeight: "standard",
      readerWidth: "default",
    });
    setZenMode(false);
  };

  const measureCss = WIDTH_MEASURE_CSS[width];
  const lineHeightCss = LINE_HEIGHT_CSS[lineHeight];
  const stats = article ? estimateWordCountAndMinutes(article) : null;
  const publishedStr = formatPublishedDate(article?.meta.published);
  const siteLabel = (article?.meta.site || article?.meta.domain || "").trim();
  const authorLabel = (article?.meta.author || "").trim();
  const showAuthor =
    Boolean(authorLabel) &&
    normalizeHeadingCompare(authorLabel) !== normalizeHeadingCompare(siteLabel);
  let faviconUrl: string | null = null;
  if (article && !faviconBroken) {
    const explicitFavicon = article.meta.favicon?.trim();
    if (explicitFavicon && /^https?:\/\//i.test(explicitFavicon)) {
      faviconUrl = explicitFavicon;
    } else {
      try {
        faviconUrl = new URL("/favicon.ico", article.url).href;
      } catch {
        faviconUrl = article.meta.domain ? `https://${article.meta.domain}/favicon.ico` : null;
      }
    }
  }
  const showDesktopRail = railOpen && isDesktopWide && !loading && Boolean(article);
  const showMobileDrawer = railOpen && !isDesktopWide && !loading && Boolean(article);

  return (
    <div
      className={`ink-reader-backdrop ${theme} ${zenMode ? "zen" : ""} ${zenHovered ? "zen-hover" : ""}`}
      onClick={() => {
        if (prefsOpen) setPrefsOpen(false);
        if (showMobileDrawer) setRailOpen(false);
      }}
    >
      {/* Full-viewport 2px GPU progress hairline */}
      <div aria-hidden="true" className="ink-reader-progress" ref={progressBarRef} />

      {/* Top hover reveal zone when Zen mode hides the header */}
      {zenMode ? (
        <div
          className="ink-reader-zen-sensor"
          onMouseEnter={() => setZenHovered(true)}
          onMouseLeave={() => setZenHovered(false)}
        />
      ) : null}

      {/* 52px Calm Glass Header (5 clean control groups) */}
      <header
        className="ink-reader-bar"
        {...INKADE_UI_CHROME_PROPS}
        onClick={(e) => e.stopPropagation()}
        onMouseEnter={() => {
          if (zenMode) setZenHovered(true);
        }}
        onMouseLeave={() => {
          if (zenMode) setZenHovered(false);
        }}
      >
        <div className="ink-reader-bar-group">
          <button
            aria-expanded={railOpen}
            className={`ink-btn-sm ${railOpen ? "primary" : ""}`}
            disabled={loading || !article}
            onClick={() => setRailOpen((v) => !v)}
            type="button"
          >
            <PanelLeftIcon size={13} />
            <span>{t("clipper.readerTocBtn")}</span>
            {highlights.length > 0 ? (
              <span style={{ opacity: 0.75 }}>{`· ${highlights.length}`}</span>
            ) : null}
          </button>
          {article ? (
            <span className="ink-reader-bar-title" ref={stickyTitleRef}>
              {article.title}
            </span>
          ) : null}
        </div>

        <div className="ink-reader-bar-group">
          <button
            aria-expanded={prefsOpen}
            aria-label={t("clipper.readerPrefsTitle")}
            className={`ink-btn-sm ${prefsOpen ? "primary" : ""}`}
            onClick={() => setPrefsOpen((v) => !v)}
            title={t("clipper.readerPrefsTitle")}
            type="button"
          >
            <span>{t("clipper.readerPrefsBtn")}</span>
          </button>

          <button
            aria-label={t("clipper.readerCopyMarkdownBtn")}
            className="ink-icon-btn"
            disabled={loading || !article}
            onClick={() => void handleCopyMarkdown()}
            title={t("clipper.readerCopyMarkdownBtn")}
            type="button"
          >
            <CopyIcon size={14} />
          </button>

          <button
            aria-label={t("clipper.readerPrintBtn")}
            className="ink-icon-btn"
            disabled={loading || !article}
            onClick={() => {
              if (article) printSanitizedReaderArticle(article, safeHtml);
            }}
            title={t("clipper.readerPrintBtn")}
            type="button"
          >
            <PrinterIcon size={14} />
          </button>

          {documentId && onOpenInInkade ? (
            <button
              className="ink-btn-sm primary"
              onClick={() => onOpenInInkade(documentId)}
              type="button"
            >
              <ExternalLinkIcon size={12} />
              <span>{t("clipper.readerSavedOpenBtn")}</span>
            </button>
          ) : (
            <button
              className="ink-btn-sm primary"
              disabled={saving || loading || !article}
              onClick={() => void handleSave()}
              type="button"
            >
              <BookmarkCheckIcon size={12} />
              <span>{saving ? t("clipper.clippingPage") : t("clipper.readerClipBtn")}</span>
            </button>
          )}

          <button
            aria-label={t("clipper.readerCloseBtn")}
            className="ink-icon-btn"
            onClick={onClose}
            title={t("clipper.readerCloseBtn")}
            type="button"
          >
            <CloseIcon size={15} />
          </button>
        </div>
      </header>

      <ReaderPrefsPopover
        fontFamily={fontFamily}
        fontSize={safeFontSize}
        lineHeight={lineHeight}
        onClose={() => setPrefsOpen(false)}
        onEmitPrefs={emitPrefs}
        onResetDefaults={handleResetDefaults}
        onToggleZen={() => setZenMode((v) => !v)}
        open={prefsOpen}
        theme={theme}
        width={width}
        zenMode={zenMode}
      />

      {showMobileDrawer ? (
        <ReaderSideRail
          activeHeadingId={activeHeadingId}
          highlights={highlights}
          isMobileDrawer
          onChangeTab={setRailTab}
          onClose={() => setRailOpen(false)}
          onSelectHeading={(entry) => {
            entry.element.scrollIntoView({ behavior: "smooth", block: "start" });
            setRailOpen(false);
          }}
          onSelectHighlight={(hlId) => {
            onScrollToHighlight?.(hlId);
            setRailOpen(false);
          }}
          tab={railTab}
          tocItems={tocItems}
        />
      ) : null}

      <div
        className="ink-reader-scroll"
        onScroll={handleBackdropScroll}
        ref={(node) => {
          backdropRef.current = node;
          onScrollContainerChange?.(node);
        }}
      >
      {loading || !article ? (
        <div className="ink-reader-skeleton" aria-busy="true">
          <div className="ink-skeleton-line" style={{ width: "36%", height: 12 }} />
          <div className="ink-skeleton-line" style={{ width: "86%", height: 28 }} />
          <div className="ink-skeleton-line" style={{ width: "68%", height: 16 }} />
          <div style={{ height: 12 }} />
          <div className="ink-skeleton-line" style={{ width: "100%" }} />
          <div className="ink-skeleton-line" style={{ width: "95%" }} />
          <div className="ink-skeleton-line" style={{ width: "90%" }} />
          <div className="ink-skeleton-line" style={{ width: "82%" }} />
        </div>
      ) : (
        <div className={`ink-reader-shell ${showDesktopRail ? "with-rail" : ""}`}>
          {showDesktopRail ? (
            <ReaderSideRail
              activeHeadingId={activeHeadingId}
              highlights={highlights}
              isMobileDrawer={false}
              onChangeTab={setRailTab}
              onClose={() => setRailOpen(false)}
              onSelectHeading={(entry) =>
                entry.element.scrollIntoView({ behavior: "smooth", block: "start" })
              }
              onSelectHighlight={(hlId) => onScrollToHighlight?.(hlId)}
              tab={railTab}
              tocItems={tocItems}
            />
          ) : null}

          <div className="ink-reader-main" style={{ maxWidth: measureCss }}>
            {/* Editorial Hero */}
            <div className="ink-reader-hero">
              <div className="ink-reader-meta-row">
                {faviconUrl ? (
                  <img
                    alt=""
                    className="ink-reader-favicon"
                    onError={() => setFaviconBroken(true)}
                    src={faviconUrl}
                  />
                ) : null}
                <span>{siteLabel}</span>
                {showAuthor ? <span>{`· ${authorLabel}`}</span> : null}
                {publishedStr ? <span>{`· ${publishedStr}`}</span> : null}
                {stats ? (
                  <span>
                    {`· ${t("clipper.popupMetaReadMinutes", { minutes: stats.minutes })} · ${t("clipper.readerWordsMeta", { count: stats.words })}`}
                  </span>
                ) : null}
                <a
                  className="ink-reader-source-link"
                  href={article.url}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  <span>{t("clipper.readerOriginalSourceBtn")}</span>
                  <ExternalLinkIcon size={11} />
                </a>
              </div>

              <h1 className="ink-reader-hero-title">{article.title}</h1>

              {article.meta.description && article.meta.description.trim() !== article.title.trim() ? (
                <p className="ink-reader-deck">{article.meta.description}</p>
              ) : null}
            </div>

            <article
              className={`ink-reader-article ${fontFamily}`}
              ref={(node) => {
                articleElRef.current = node;
                onArticleElementChange?.(node);
              }}
              style={{ fontSize: `${safeFontSize}px`, lineHeight: lineHeightCss }}
            >
              {safeHtml ? (
                <div dangerouslySetInnerHTML={{ __html: safeHtml }} />
              ) : (
                <p>{article.markdown}</p>
              )}
            </article>
          </div>

          {/* Symmetric balance spacer on desktop >= 1280px when rail is open */}
          {showDesktopRail ? <div aria-hidden="true" /> : null}
        </div>
      )}
      </div>

      {/* Full-screen Image Lightbox */}
      {lightbox ? (
        <div
          className="ink-reader-lightbox"
          {...INKADE_UI_CHROME_PROPS}
          onClick={(e) => {
            e.stopPropagation();
            setLightbox(null);
          }}
          role="dialog"
        >
          <img alt={lightbox.caption} src={lightbox.src} />
          {lightbox.caption ? (
            <div className="ink-reader-lightbox-caption">{lightbox.caption}</div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
