import {
  extractArticleFromDocumentAsync,
  type ExtractedArticle,
} from "@inkade/clipper-core/extractor";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatErrorMessage } from "../shared/webext.ts";
import type { PageTranslate } from "./page-actions.ts";
import type { PushToast } from "./use-page-toasts.tsx";

/** Reader Mode open/extract state for the page UI without triggering async extraction inside React state updaters. */
export function useReaderState({
  pushToast,
  t,
  extractArticle = extractArticleFromDocumentAsync,
}: {
  readonly pushToast: PushToast;
  readonly t: PageTranslate;
  readonly extractArticle?: typeof extractArticleFromDocumentAsync | undefined;
}) {
  const [readerOpen, setReaderOpen] = useState(false);
  const [readerLoading, setReaderLoading] = useState(false);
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

  const toggleReader = useCallback(() => {
    const nextOpen = !readerOpenRef.current;
    readerOpenRef.current = nextOpen;
    window.getSelection()?.removeAllRanges();
    setReaderOpen(nextOpen);

    if (!nextOpen) {
      extractSeqRef.current += 1;
      setReaderLoading(false);
      return;
    }

    const seq = ++extractSeqRef.current;
    setReaderLoading(true);
    void extractArticle(document, window.location.href)
      .then((article) => {
        if (extractSeqRef.current !== seq || !readerOpenRef.current) return;
        setReaderArticle(article);
      })
      .catch((err) => {
        if (extractSeqRef.current !== seq) return;
        readerOpenRef.current = false;
        setReaderOpen(false);
        pushToast({
          kind: "error",
          text: t("clipper.clipFailed", { error: formatErrorMessage(err) }),
        });
      })
      .finally(() => {
        if (extractSeqRef.current === seq) {
          setReaderLoading(false);
        }
      });
  }, [extractArticle, pushToast, t]);

  const closeReader = useCallback(() => {
    window.getSelection()?.removeAllRanges();
    extractSeqRef.current += 1;
    readerOpenRef.current = false;
    setReaderOpen(false);
    setReaderLoading(false);
  }, []);

  return {
    readerOpen,
    readerLoading,
    readerArticle,
    readerArticleEl,
    setReaderArticleEl,
    toggleReader,
    closeReader,
  };
}
