import type { ExtractedArticle } from "@inkade/clipper-core/dom";
import type { DocumentId, EntityCommentId, EntityCommentRecord } from "@inkade/core/clipper-lite";
import { useInkadeTranslation } from "@inkade/i18n/clipper";
import type { ClipperReaderFontFamily } from "../shared/storage/types.ts";
import { AlertTriangleIcon, CloseIcon, ExternalLinkIcon, RotateCcwIcon } from "./page-ui-icons.tsx";
import { INKADE_UI_CHROME_PROPS } from "./overlay-geometry.ts";
import { ReaderSideRail, type ReaderRailTab, type ReaderTocEntry } from "./ReaderSideRail.tsx";
import { ReaderOverlayHero } from "./ReaderOverlayHero.tsx";
import type { ReaderLightboxState } from "./ReaderOverlayUtils.ts";
import { InkButton } from "./ui/InkButton.tsx";

export interface ReaderOverlayRailProps {
  readonly tocItems: readonly ReaderTocEntry[];
  readonly activeHeadingId: string | null;
  readonly highlights: readonly EntityCommentRecord[];
  readonly driftedHighlightIds?: readonly string[] | undefined;
  readonly tab: ReaderRailTab;
  readonly onChangeTab: (tab: ReaderRailTab) => void;
  readonly onClose: () => void;
  readonly onSelectHeading: (entry: ReaderTocEntry) => void;
  readonly onSelectHighlight: (highlightId: EntityCommentId) => void;
}

export interface ReaderOverlayContentProps extends ReaderOverlayRailProps {
  readonly article: ExtractedArticle;
  readonly safeHtml: string;
  readonly showDesktopRail: boolean;
  readonly measureCss: string;
  readonly lineHeightCss: number;
  readonly fontFamily: ClipperReaderFontFamily;
  readonly safeFontSize: number;
  readonly faviconBroken: boolean;
  readonly onFaviconError: () => void;
  readonly onArticleNodeChange: (node: HTMLElement | null) => void;
}

export function ReaderOverlaySkeleton() {
  return (
    <div className="ink-reader-skeleton" aria-busy="true">
      <div className="ink-skeleton-line ink-skeleton-line--kicker" />
      <div className="ink-skeleton-line ink-skeleton-line--title" />
      <div className="ink-skeleton-line ink-skeleton-line--sub" />
      <div className="ink-skeleton-spacer" />
      <div className="ink-skeleton-line" />
      <div className="ink-skeleton-line ink-skeleton-line--w95" />
      <div className="ink-skeleton-line ink-skeleton-line--w90" />
      <div className="ink-skeleton-line ink-skeleton-line--w82" />
    </div>
  );
}

export function ReaderOverlayErrorFallback({
  error,
  documentId,
  onRetry,
  onOpenInInkade,
  onClose,
}: {
  readonly error: string;
  readonly documentId?: DocumentId | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly onOpenInInkade?: ((documentId: DocumentId) => void) | undefined;
  readonly onClose: () => void;
}) {
  const { t } = useInkadeTranslation();
  return (
    <div className="ink-reader-error-card" role="alert">
      <AlertTriangleIcon size={20} />
      <h2 className="ink-reader-error-title">{t("clipper.readerExtractFailedTitle")}</h2>
      <p className="ink-reader-error-desc">{error || t("clipper.readerExtractFailedDesc")}</p>
      <div className="ink-reader-error-actions">
        {onRetry ? (
          <InkButton onClick={onRetry} variant="primary">
            <RotateCcwIcon size={12} />
            <span>{t("clipper.readerRetryExtractBtn")}</span>
          </InkButton>
        ) : null}
        {documentId && onOpenInInkade ? (
          <InkButton onClick={() => onOpenInInkade(documentId)}>
            <ExternalLinkIcon size={12} />
            <span>{t("clipper.readerSavedOpenBtn")}</span>
          </InkButton>
        ) : null}
        <InkButton onClick={onClose}>
          <CloseIcon size={12} />
          <span>{t("clipper.readerReturnToPageBtn")}</span>
        </InkButton>
      </div>
    </div>
  );
}

function ReaderOverlayDesktopRail({
  tocItems,
  activeHeadingId,
  highlights,
  driftedHighlightIds,
  tab,
  onChangeTab,
  onClose,
  onSelectHeading,
  onSelectHighlight,
}: ReaderOverlayRailProps) {
  return (
    <ReaderSideRail
      activeHeadingId={activeHeadingId}
      driftedHighlightIds={driftedHighlightIds}
      highlights={highlights}
      isMobileDrawer={false}
      onChangeTab={onChangeTab}
      onClose={onClose}
      onSelectHeading={onSelectHeading}
      onSelectHighlight={onSelectHighlight}
      tab={tab}
      tocItems={tocItems}
    />
  );
}

export function ReaderOverlayMobileRail(props: ReaderOverlayRailProps) {
  return (
    <>
      <div
        aria-hidden="true"
        className="ink-reader-rail-scrim"
        onClick={(e) => {
          e.stopPropagation();
          props.onClose();
        }}
      />
      <ReaderSideRail
        activeHeadingId={props.activeHeadingId}
        driftedHighlightIds={props.driftedHighlightIds}
        highlights={props.highlights}
        isMobileDrawer
        onChangeTab={props.onChangeTab}
        onClose={props.onClose}
        onSelectHeading={props.onSelectHeading}
        onSelectHighlight={props.onSelectHighlight}
        tab={props.tab}
        tocItems={props.tocItems}
      />
    </>
  );
}

export function ReaderOverlayContent({
  article,
  safeHtml,
  showDesktopRail,
  measureCss,
  lineHeightCss,
  fontFamily,
  safeFontSize,
  faviconBroken,
  onFaviconError,
  onArticleNodeChange,
  ...rail
}: ReaderOverlayContentProps) {
  return (
    <div className={`ink-reader-shell ${showDesktopRail ? "with-rail" : ""}`}>
      {showDesktopRail ? <ReaderOverlayDesktopRail {...rail} /> : null}

      <div className="ink-reader-main" style={{ maxWidth: measureCss }}>
        <ReaderOverlayHero
          article={article}
          faviconBroken={faviconBroken}
          onFaviconError={onFaviconError}
        />

        <article
          className={`ink-reader-article ${fontFamily}`}
          ref={onArticleNodeChange}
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
  );
}

interface ReaderOverlayRailBuildParams {
  readonly tocItems: readonly ReaderTocEntry[];
  readonly activeHeadingId: string | null;
  readonly highlights: readonly EntityCommentRecord[];
  readonly driftedHighlightIds?: readonly string[] | undefined;
  readonly tab: ReaderRailTab;
  readonly onChangeTab: (tab: ReaderRailTab) => void;
  readonly closeRail: () => void;
  readonly onScrollToHighlight: ((highlightId: EntityCommentId) => void) | undefined;
}

export function buildReaderOverlayRails({
  tocItems,
  activeHeadingId,
  highlights,
  driftedHighlightIds,
  tab,
  onChangeTab,
  closeRail,
  onScrollToHighlight,
}: ReaderOverlayRailBuildParams): {
  readonly desktop: ReaderOverlayRailProps;
  readonly mobile: ReaderOverlayRailProps;
} {
  const scrollToHeading = (entry: ReaderTocEntry) =>
    entry.element.scrollIntoView({ behavior: "smooth", block: "start" });
  const desktop: ReaderOverlayRailProps = {
    tocItems,
    activeHeadingId,
    highlights,
    driftedHighlightIds,
    tab,
    onChangeTab,
    onClose: closeRail,
    onSelectHeading: scrollToHeading,
    onSelectHighlight: (hlId) => onScrollToHighlight?.(hlId),
  };
  const mobile: ReaderOverlayRailProps = {
    ...desktop,
    onSelectHeading: (entry) => {
      scrollToHeading(entry);
      closeRail();
    },
    onSelectHighlight: (hlId) => {
      onScrollToHighlight?.(hlId);
      closeRail();
    },
  };
  return { desktop, mobile };
}

export function ReaderOverlayLightbox({
  lightbox,
  onClose,
}: {
  readonly lightbox: ReaderLightboxState;
  readonly onClose: () => void;
}) {
  const { t } = useInkadeTranslation();
  return (
    <div
      aria-label={lightbox.caption || t("common.close")}
      aria-modal="true"
      className="ink-reader-lightbox"
      {...INKADE_UI_CHROME_PROPS}
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
      role="dialog"
      tabIndex={-1}
    >
      <div className="ink-reader-lightbox-close">
        <InkButton
          aria-label={t("common.close")}
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
          title={t("common.close")}
          variant="icon"
        >
          <CloseIcon size={15} />
        </InkButton>
      </div>
      <img alt={lightbox.caption} src={lightbox.src} />
      {lightbox.caption ? (
        <div className="ink-reader-lightbox-caption">{lightbox.caption}</div>
      ) : null}
    </div>
  );
}
