import type { ExtractedArticle } from "@inkade/clipper-core/dom";
import { useInkadeTranslation } from "@inkade/i18n/clipper";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PageTranslate } from "./page-actions.ts";
import type { ReaderTocEntry } from "./ReaderSideRail.tsx";
import type { ReaderLightboxState } from "./ReaderOverlayUtils.ts";
import { sanitizeReaderHtml } from "./reader-sanitizer.ts";
import { stripDuplicateLeadingH1 } from "./ReaderOverlayUtils.ts";

interface ReaderTocEnhanceParams {
  readonly el: HTMLElement;
  readonly t: PageTranslate;
  readonly setLightbox: Dispatch<SetStateAction<ReaderLightboxState | null>>;
}

function enhanceReaderArticleDom({
  el,
  t,
  setLightbox,
}: ReaderTocEnhanceParams): { readonly entries: readonly ReaderTocEntry[]; readonly cleanup: () => void } {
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

  const onArticleClick = (ev: MouseEvent) => {
    const target = ev.target;
    if (target instanceof HTMLImageElement && target.src) {
      const figure = target.closest("figure");
      const caption = figure?.querySelector("figcaption")?.textContent?.trim() || target.alt || "";
      setLightbox({ src: target.src, caption });
    }
  };
  el.addEventListener("click", onArticleClick);

  return {
    entries,
    cleanup: () => {
      el.removeEventListener("click", onArticleClick);
      for (const btn of copyButtons) btn.remove();
    },
  };
}

interface ReaderScrollProgressParams {
  readonly backdrop: HTMLDivElement | null;
  readonly progressBar: HTMLDivElement | null;
  readonly stickyTitle: HTMLSpanElement | null;
  readonly entries: readonly ReaderTocEntry[];
  readonly activeHeadingIdRef: { current: string | null };
  readonly setActiveHeadingId: Dispatch<SetStateAction<string | null>>;
}

function updateReaderScrollProgress({
  backdrop,
  progressBar,
  stickyTitle,
  entries,
  activeHeadingIdRef,
  setActiveHeadingId,
}: ReaderScrollProgressParams): void {
  const el = backdrop;
  if (!el) return;
  const scrollable = Math.max(1, el.scrollHeight - el.clientHeight);
  const ratio = Math.max(0, Math.min(1, el.scrollTop / scrollable));
  if (progressBar) progressBar.style.transform = `scaleX(${ratio.toFixed(4)})`;
  if (stickyTitle) stickyTitle.classList.toggle("visible", el.scrollTop > 120);
  if (entries.length === 0) return;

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

interface ReaderOverlayDocumentParams {
  readonly open: boolean;
  readonly article: ExtractedArticle | null;
  readonly progressBarRef: RefObject<HTMLDivElement | null>;
  readonly stickyTitleRef: RefObject<HTMLSpanElement | null>;
  readonly closePrefs: () => void;
  readonly onArticleElementChange?: ((el: HTMLElement | null) => void) | undefined;
  readonly onScrollContainerChange?: ((el: HTMLElement | null) => void) | undefined;
}

export interface ReaderOverlayDocument {
  readonly dialogRef: RefObject<HTMLDivElement | null>;
  readonly backdropRef: RefObject<HTMLDivElement | null>;
  readonly tocItems: readonly ReaderTocEntry[];
  readonly activeHeadingId: string | null;
  readonly faviconBroken: boolean;
  readonly setFaviconBroken: Dispatch<SetStateAction<boolean>>;
  readonly lightbox: ReaderLightboxState | null;
  readonly setLightbox: Dispatch<SetStateAction<ReaderLightboxState | null>>;
  readonly safeHtml: string;
  readonly setArticleNode: (node: HTMLElement | null) => void;
  readonly setBackdropNode: (node: HTMLDivElement | null) => void;
  readonly handleBackdropScroll: () => void;
}

export function useReaderOverlayDocument({
  open,
  article,
  progressBarRef,
  stickyTitleRef,
  closePrefs,
  onArticleElementChange,
  onScrollContainerChange,
}: ReaderOverlayDocumentParams): ReaderOverlayDocument {
  const { t } = useInkadeTranslation();
  const [tocItems, setTocItems] = useState<readonly ReaderTocEntry[]>([]);
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
  const [faviconBroken, setFaviconBroken] = useState(false);
  const [lightbox, setLightbox] = useState<ReaderLightboxState | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const articleElRef = useRef<HTMLElement | null>(null);
  const scrollRafRef = useRef(0);
  const tocItemsRef = useRef<readonly ReaderTocEntry[]>([]);
  const activeHeadingIdRef = useRef<string | null>(null);

  const safeHtml = useMemo(() => {
    if (!article?.cleanHtml) return "";
    const sanitized = sanitizeReaderHtml(article.cleanHtml);
    return stripDuplicateLeadingH1(sanitized, article.title);
  }, [article?.cleanHtml, article?.title]);

  useEffect(() => {
    setFaviconBroken(false);
  }, [article?.url]);

  useEffect(() => {
    if (!open || !article) {
      onArticleElementChange?.(null);
      onScrollContainerChange?.(null);
      setTocItems([]);
      setActiveHeadingId(null);
      closePrefs();
      setLightbox(null);
    }
  }, [article, closePrefs, onArticleElementChange, onScrollContainerChange, open]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== 0) window.cancelAnimationFrame(scrollRafRef.current);
    };
  }, []);

  // Extract TOC headings (h1–h4), inject <pre> copy buttons, wire image lightbox clicks
  useEffect(() => {
    const el = articleElRef.current;
    if (!open || !article || !el) {
      setTocItems([]);
      return;
    }
    const { entries, cleanup } = enhanceReaderArticleDom({ el, t, setLightbox });
    setTocItems(entries);
    tocItemsRef.current = entries;
    const initialActive = entries[0]?.id ?? null;
    activeHeadingIdRef.current = initialActive;
    setActiveHeadingId(initialActive);
    return () => {
      tocItemsRef.current = [];
      cleanup();
    };
  }, [article, open, safeHtml, t]);

  const setArticleNode = useCallback(
    (node: HTMLElement | null) => {
      articleElRef.current = node;
      onArticleElementChange?.(node);
    },
    [onArticleElementChange],
  );

  const setBackdropNode = useCallback(
    (node: HTMLDivElement | null) => {
      backdropRef.current = node;
      onScrollContainerChange?.(node);
    },
    [onScrollContainerChange],
  );

  const handleBackdropScroll = () => {
    if (scrollRafRef.current !== 0) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = 0;
      updateReaderScrollProgress({
        backdrop: backdropRef.current,
        progressBar: progressBarRef.current,
        stickyTitle: stickyTitleRef.current,
        entries: tocItemsRef.current,
        activeHeadingIdRef,
        setActiveHeadingId,
      });
    });
  };

  return {
    dialogRef,
    backdropRef,
    tocItems,
    activeHeadingId,
    faviconBroken,
    setFaviconBroken,
    lightbox,
    setLightbox,
    safeHtml,
    setArticleNode,
    setBackdropNode,
    handleBackdropScroll,
  };
}
