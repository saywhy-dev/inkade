import type { ExtractedArticle } from "@inkade/clipper-core/dom";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  AlignLeftIcon,
  BookmarkCheckIcon,
  CloseIcon,
  MinusIcon,
  PlusIcon,
} from "@inkade/ui/icons";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  CLIPPER_READER_FONT_SIZE,
  clampReaderFontSize,
  READER_THEMES,
} from "../shared/clipper-catalog.ts";
import type {
  ClipperReaderFontFamily,
  ClipperReaderTheme,
  ClipperReaderWidth,
} from "../shared/storage/types.ts";
import { INKADE_UI_CHROME_PROPS } from "./overlay-geometry.ts";
import { sanitizeReaderHtml } from "./reader-sanitizer.ts";

interface ReaderTocEntry {
  readonly id: string;
  readonly text: string;
  readonly level: number;
  readonly element: HTMLElement;
}

const WIDTH_MEASURE_CSS: Readonly<Record<ClipperReaderWidth, string>> = {
  narrow: "58ch",
  default: "70ch",
  wide: "86ch",
};

export interface ReaderPrefsUpdate {
  readonly readerTheme: ClipperReaderTheme;
  readonly readerFontSize: number;
  readonly readerFontFamily: ClipperReaderFontFamily;
  readonly readerWidth: ClipperReaderWidth;
}

export interface ReaderOverlayProps {
  readonly open: boolean;
  readonly article: ExtractedArticle | null;
  readonly loading?: boolean | undefined;
  readonly theme?: ClipperReaderTheme | undefined;
  readonly fontSize?: number | undefined;
  readonly fontFamily?: ClipperReaderFontFamily | undefined;
  readonly width?: ClipperReaderWidth | undefined;
  readonly onPrefsChange?: ((prefs: ReaderPrefsUpdate) => void) | undefined;
  readonly onArticleElementChange?: ((el: HTMLElement | null) => void) | undefined;
  readonly onScrollChange?: (() => void) | undefined;
  readonly onClip: (article: ExtractedArticle) => Promise<void>;
  readonly onClose: () => void;
}

export function ReaderOverlay({
  open,
  article,
  loading = false,
  theme = "sepia",
  fontSize = CLIPPER_READER_FONT_SIZE.default,
  fontFamily = "sans",
  width = "default",
  onPrefsChange,
  onArticleElementChange,
  onScrollChange,
  onClip,
  onClose,
}: ReaderOverlayProps) {
  const { t } = useInkadeTranslation();
  const [saving, setSaving] = useState(false);
  const [progressPercent, setProgressPercent] = useState(0);
  const [tocOpen, setTocOpen] = useState(false);
  const [tocItems, setTocItems] = useState<readonly ReaderTocEntry[]>([]);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const articleElRef = useRef<HTMLElement | null>(null);
  const safeFontSize = clampReaderFontSize(fontSize);

  const emitPrefs = (patch: Partial<ReaderPrefsUpdate>) => {
    onPrefsChange?.({
      readerTheme: patch.readerTheme ?? theme,
      readerFontSize: patch.readerFontSize ?? safeFontSize,
      readerFontFamily: patch.readerFontFamily ?? fontFamily,
      readerWidth: patch.readerWidth ?? width,
    });
  };

  // Lock background page scroll while Reader Mode is open and support Escape to close
  useEffect(() => {
    if (!open || typeof document === "undefined") return;
    const prevOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.documentElement.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, onClose]);

  useEffect(() => {
    if (!open || !article) {
      onArticleElementChange?.(null);
      setTocItems([]);
      setTocOpen(false);
    }
  }, [open, article, onArticleElementChange]);

  const safeHtml = useMemo(() => {
    if (!article?.cleanHtml) return "";
    return sanitizeReaderHtml(article.cleanHtml);
  }, [article?.cleanHtml]);

  useEffect(() => {
    const el = articleElRef.current;
    if (!open || !article || !el) {
      setTocItems([]);
      return;
    }
    const nodes = Array.from(el.querySelectorAll("h2, h3"));
    const entries: ReaderTocEntry[] = [];
    for (let i = 0; i < nodes.length; i += 1) {
      const heading = nodes[i] as HTMLElement;
      const text = (heading.textContent ?? "").trim();
      if (!text) continue;
      entries.push({
        id: `ink-toc-${i}`,
        text,
        level: heading.tagName === "H3" ? 3 : 2,
        element: heading,
      });
    }
    setTocItems(entries);
  }, [article, open, safeHtml]);

  if (!open) return null;

  const handleBackdropScroll = () => {
    const el = backdropRef.current;
    if (el) {
      const scrollable = Math.max(1, el.scrollHeight - el.clientHeight);
      const pct = Math.max(0, Math.min(100, Math.round((el.scrollTop / scrollable) * 100)));
      setProgressPercent(pct);
    }
    onScrollChange?.();
  };

  const handleSave = async () => {
    if (!article) return;
    setSaving(true);
    try {
      await onClip(article);
    } catch {
      // Caller surfaces error feedback.
    } finally {
      setSaving(false);
    }
  };

  const measureCss = WIDTH_MEASURE_CSS[width];

  return (
    <div
      className={`ink-reader-backdrop ${theme === "light" ? "light" : theme}`}
      onScroll={handleBackdropScroll}
      ref={backdropRef}
    >
      <div className="ink-reader-bar" {...INKADE_UI_CHROME_PROPS}>
        <div
          aria-hidden="true"
          className="ink-reader-progress"
          style={{ width: `${progressPercent}%` }}
        />
        <div className="ink-toolbar-row">
          {READER_THEMES.map((mode) => (
            <button
              className={`ink-btn-sm ${theme === mode.id ? "primary" : ""}`}
              key={mode.id}
              onClick={() => emitPrefs({ readerTheme: mode.id })}
              type="button"
            >
              {t(mode.labelKey)}
            </button>
          ))}
          <span className="ink-sep" />
          <button
            aria-label={t("clipper.readerDecreaseFont")}
            className="ink-btn-sm"
            onClick={() => emitPrefs({ readerFontSize: clampReaderFontSize(safeFontSize - 1) })}
            title={t("clipper.readerDecreaseFont")}
            type="button"
          >
            <MinusIcon size={12} />
          </button>
          <span className="ink-reader-fontsize">
            {t("clipper.fontSizePx", { count: safeFontSize })}
          </span>
          <button
            aria-label={t("clipper.readerIncreaseFont")}
            className="ink-btn-sm"
            onClick={() => emitPrefs({ readerFontSize: clampReaderFontSize(safeFontSize + 1) })}
            title={t("clipper.readerIncreaseFont")}
            type="button"
          >
            <PlusIcon size={12} />
          </button>
          <span className="ink-sep" />
          <button
            className={`ink-btn-sm ${fontFamily === "sans" ? "primary" : ""}`}
            onClick={() => emitPrefs({ readerFontFamily: "sans" })}
            type="button"
          >
            {t("clipper.readerFontSans")}
          </button>
          <button
            className={`ink-btn-sm ${fontFamily === "serif" ? "primary" : ""}`}
            onClick={() => emitPrefs({ readerFontFamily: "serif" })}
            type="button"
          >
            {t("clipper.readerFontSerif")}
          </button>
          <span className="ink-sep" />
          {(
            [
              { id: "narrow", labelKey: "clipper.readerWidthNarrow" },
              { id: "default", labelKey: "clipper.readerWidthDefault" },
              { id: "wide", labelKey: "clipper.readerWidthWide" },
            ] as const
          ).map((w) => (
            <button
              className={`ink-btn-sm ${width === w.id ? "primary" : ""}`}
              key={w.id}
              onClick={() => emitPrefs({ readerWidth: w.id })}
              type="button"
            >
              {t(w.labelKey)}
            </button>
          ))}
          {tocItems.length > 0 ? (
            <>
              <span className="ink-sep" />
              <button
                aria-expanded={tocOpen}
                className={`ink-btn-sm ${tocOpen ? "primary" : ""}`}
                onClick={() => setTocOpen((v) => !v)}
                type="button"
              >
                <AlignLeftIcon size={12} />
                <span>{t("clipper.readerTocBtn")}</span>
              </button>
            </>
          ) : null}
        </div>

        <div className="ink-toolbar-row">
          {article ? (
            <button
              className="ink-btn-sm primary"
              disabled={saving}
              onClick={() => void handleSave()}
              type="button"
            >
              <BookmarkCheckIcon size={13} />
              <span>{saving ? t("clipper.clippingPage") : t("clipper.readerClipBtn")}</span>
            </button>
          ) : null}
          <button className="ink-btn-sm" onClick={onClose} type="button">
            <CloseIcon size={13} />
            <span>{t("clipper.readerCloseBtn")}</span>
          </button>
        </div>
      </div>

      {tocOpen && tocItems.length > 0 ? (
        <nav
          aria-label={t("clipper.readerTocBtn")}
          className="ink-reader-toc"
          {...INKADE_UI_CHROME_PROPS}
          style={{ maxWidth: measureCss }}
        >
          {tocItems.map((entry) => (
            <button
              className="ink-reader-toc-item"
              key={entry.id}
              onClick={() => {
                entry.element.scrollIntoView({ behavior: "smooth", block: "start" });
                setTocOpen(false);
              }}
              style={{ paddingLeft: entry.level === 3 ? "18px" : "6px" }}
              type="button"
            >
              {entry.text}
            </button>
          ))}
        </nav>
      ) : null}

      {article ? (
        <article
          className={`ink-reader-article ${fontFamily === "serif" ? "serif" : ""}`}
          ref={(node) => {
            articleElRef.current = node;
            onArticleElementChange?.(node);
          }}
          style={{ maxWidth: measureCss, fontSize: `${safeFontSize}px` }}
        >
          <h1>{article.title}</h1>
          {article.meta.author || article.meta.domain ? (
            <p style={{ opacity: 0.7, fontSize: "0.88em" }}>
              {[article.meta.author, article.meta.domain].filter(Boolean).join(" · ")}
            </p>
          ) : null}
          {safeHtml ? (
            <div dangerouslySetInnerHTML={{ __html: safeHtml }} />
          ) : (
            <pre style={{ whiteSpace: "pre-wrap" }}>{article.markdown}</pre>
          )}
        </article>
      ) : loading ? (
        <div className="ink-reader-loading">{t("common.loading")}</div>
      ) : null}
    </div>
  );
}
