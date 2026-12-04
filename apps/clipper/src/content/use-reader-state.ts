import {
  extractArticleFromDocumentAsync,
  type ExtractedArticle,
} from "@inkade/clipper-core/extractor";
import { useCallback, useState } from "react";
import { errorMessage, type PageTranslate } from "./page-actions.ts";
import type { PushToast } from "./use-page-toasts.tsx";

/** Reader Mode open/extract state for the page UI. */
export function useReaderState({
  pushToast,
  t,
}: {
  readonly pushToast: PushToast;
  readonly t: PageTranslate;
}) {
  const [readerOpen, setReaderOpen] = useState(false);
  const [readerLoading, setReaderLoading] = useState(false);
  const [readerArticle, setReaderArticle] = useState<ExtractedArticle | null>(null);
  const [readerArticleEl, setReaderArticleEl] = useState<HTMLElement | null>(null);

  const toggleReader = useCallback(() => {
    setReaderOpen((wasOpen) => {
      if (!wasOpen) {
        window.getSelection()?.removeAllRanges();
        setReaderLoading(true);
        void extractArticleFromDocumentAsync(document, window.location.href)
          .then((article) => {
            setReaderArticle(article);
          })
          .catch((err) => {
            setReaderOpen(false);
            pushToast({
              kind: "error",
              text: t("clipper.clipFailed", { error: errorMessage(err) }),
            });
          })
          .finally(() => {
            setReaderLoading(false);
          });
      }
      return !wasOpen;
    });
  }, [pushToast, t]);

  const closeReader = useCallback(() => {
    window.getSelection()?.removeAllRanges();
    setReaderOpen(false);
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
