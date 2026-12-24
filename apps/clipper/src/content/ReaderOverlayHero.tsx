import { computeReadingStats } from "@inkade/core/clipper-lite";
import type { ExtractedArticle } from "@inkade/clipper-core/dom";
import { useInkadeTranslation } from "@inkade/i18n/clipper";
import { ExternalLinkIcon } from "./page-ui-icons.tsx";
import {
  formatPublishedDate,
  resolveFaviconUrl,
  shouldShowAuthor,
  shouldShowReaderDeck,
} from "./ReaderOverlayUtils.ts";

export interface ReaderOverlayHeroProps {
  readonly article: ExtractedArticle;
  readonly faviconBroken: boolean;
  readonly onFaviconError: () => void;
}

export function ReaderOverlayHero({
  article,
  faviconBroken,
  onFaviconError,
}: ReaderOverlayHeroProps) {
  const { t } = useInkadeTranslation();
  const stats = computeReadingStats(article.markdown);
  const metaWordCount =
    typeof article.meta.wordCount === "number" && article.meta.wordCount > 0
      ? article.meta.wordCount
      : 0;
  const wordCount = stats.words > 0 ? stats.words : metaWordCount;
  let readMinutes = 0;
  if (wordCount > 0) {
    readMinutes = Math.max(1, stats.words > 0 ? stats.readingMinutes : Math.ceil(wordCount / 260));
  }
  const publishedStr = formatPublishedDate(article.meta.published);
  const siteLabel = (article.meta.site || article.meta.domain || "").trim();
  const authorLabel = (article.meta.author || "").trim();
  const showAuthor = shouldShowAuthor(authorLabel, siteLabel);
  const faviconUrl = resolveFaviconUrl(article, faviconBroken);

  return (
    <div className="ink-reader-hero">
      <div className="ink-reader-meta-row">
        {faviconUrl ? (
          <img
            alt=""
            className="ink-reader-favicon"
            onError={onFaviconError}
            src={faviconUrl}
          />
        ) : null}
        <span>{siteLabel}</span>
        {showAuthor ? <span>{`· ${authorLabel}`}</span> : null}
        {publishedStr ? <span>{`· ${publishedStr}`}</span> : null}
        {wordCount > 0 ? (
          <span>
            {`· ${t("clipper.popupMetaReadMinutes", { minutes: readMinutes })} · ${t("clipper.readerWordsMeta", { count: wordCount })}`}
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

      {shouldShowReaderDeck(article) ? (
        <p className="ink-reader-deck">{article.meta.description}</p>
      ) : null}
    </div>
  );
}
