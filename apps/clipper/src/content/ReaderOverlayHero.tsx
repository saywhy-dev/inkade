import type { ExtractedArticle } from "@inkade/clipper-core/dom";
import { useInkadeTranslation } from "@inkade/i18n/clipper";
import { ExternalLinkIcon } from "./page-ui-icons.tsx";
import {
  estimateWordCountAndMinutes,
  formatPublishedDate,
  resolveFaviconUrl,
  shouldShowAuthor,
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
  const stats = estimateWordCountAndMinutes(article);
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
        <span>
          {`· ${t("clipper.popupMetaReadMinutes", { minutes: stats.minutes })} · ${t("clipper.readerWordsMeta", { count: stats.words })}`}
        </span>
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
  );
}
