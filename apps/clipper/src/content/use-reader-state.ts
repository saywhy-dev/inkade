import type { ExtractedArticle } from "@inkade/clipper-core/dom";
import { useCallback, useEffect, useRef, useState } from "react";
import { CLIPPER_MESSAGES } from "../shared/runtime-protocol.ts";
import { formatLocalizedClipperError } from "../shared/error-format.ts";
import { sendBgMessage, type PageTranslate } from "./page-actions.ts";
import type { PushToast } from "./use-page-toasts.tsx";

export type ReaderArticleExtractor = (doc: Document, url: string) => Promise<ExtractedArticle>;

async function extractReaderArticleViaBackground(
  doc: Document,
  url: string,
): Promise<ExtractedArticle> {
  const res = await sendBgMessage<{
    readonly ok?: boolean;
    readonly article?: ExtractedArticle;
    readonly error?: string;
  }>({ type: CLIPPER_MESSAGES.uiExtractForReader });

  if (res?.ok && res.article) {
    return res.article;
  }

  // Fallback when running in standalone preview/test harness without background extractor
  const fallbackBody = doc.querySelector("article, main") ?? doc.body;
  const fallbackHtml = fallbackBody?.innerHTML ?? "";
  const fallbackText = fallbackBody?.textContent?.trim() ?? "";
  if (fallbackHtml.trim()) {
    return {
      url,
      title: doc.title?.trim() || url,
      markdown: fallbackText,
      excerpt: fallbackText.slice(0, 220),
      htmlSnapshot: fallbackHtml,
      cleanHtml: fallbackHtml,
      imageUrls: [],
      meta: { domain: doc.location?.hostname ?? "" },
      variables: {},
      extractor: "reader-fallback",
    };
  }
  throw new Error(res?.error || "Unable to extract readable content");
}

/** Reader Mode open/extract state for the page UI without bundling defuddle into content-page-ui.js. */
export function useReaderState({
  pushToast,
  t,
  extractArticle = extractReaderArticleViaBackground,
}: {
  readonly pushToast: PushToast;
  readonly t: PageTranslate;
  readonly extractArticle?: ReaderArticleExtractor | undefined;
}) {
  const [readerOpen, setReaderOpen] = useState(false);
  const [readerLoading, setReaderLoading] = useState(false);
  const [readerError, setReaderError] = useState("");
  const [readerArticle, setReaderArticle] = useState<ExtractedArticle | null>(null);
  const [readerArticleEl, setReaderArticleEl] = useState<HTMLElement | null>(null);
  const readerOpenRef = useRef(false);
  const extractSeqRef = useRef(0);

  useEffect(() => {
    readerOpenRef.current = readerOpen;
  }, [readerOpen]);

  useEffect(() => {
    return () => {
      extractSeqRef.current += 1;
    };
  }, []);

  const runExtract = useCallback(() => {
    const seq = ++extractSeqRef.current;
    setReaderError("");
    setReaderLoading(true);
    void extractArticle(document, window.location.href)
      .then((article) => {
        if (extractSeqRef.current !== seq || !readerOpenRef.current) return;
        setReaderArticle(article);
        setReaderError("");
      })
      .catch((err) => {
        if (extractSeqRef.current !== seq || !readerOpenRef.current) return;
        // Keep the Reader overlay open with a clear fallback and return-to-page exit instead of
        // silently slamming it shut.
        const localized = formatLocalizedClipperError(err, {
          fallback: t("clipper.readerExtractFailedDesc"),
          t,
        });
        setReaderArticle(null);
        setReaderError(localized);
        pushToast({
          kind: "error",
          text: t("clipper.clipFailed", { error: localized }),
        });
      })
      .finally(() => {
        if (extractSeqRef.current === seq) {
          setReaderLoading(false);
        }
      });
  }, [extractArticle, pushToast, t]);

  const toggleReader = useCallback(() => {
    const nextOpen = !readerOpenRef.current;
    readerOpenRef.current = nextOpen;
    window.getSelection()?.removeAllRanges();
    setReaderOpen(nextOpen);

    if (!nextOpen) {
      extractSeqRef.current += 1;
      setReaderLoading(false);
      setReaderError("");
      return;
    }

    runExtract();
  }, [runExtract]);

  const retryExtract = useCallback(() => {
    if (!readerOpenRef.current) return;
    runExtract();
  }, [runExtract]);

  const closeReader = useCallback(() => {
    window.getSelection()?.removeAllRanges();
    extractSeqRef.current += 1;
    readerOpenRef.current = false;
    setReaderOpen(false);
    setReaderLoading(false);
    setReaderError("");
  }, []);

  return {
    readerOpen,
    readerLoading,
    readerError,
    readerArticle,
    readerArticleEl,
    setReaderArticleEl,
    toggleReader,
    retryExtract,
    closeReader,
  };
}
