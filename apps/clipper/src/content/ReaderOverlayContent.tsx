import type { ExtractedArticle } from "@inkade/clipper-core/dom";
import type { EntityCommentId, EntityCommentRecord } from "@inkade/core/clipper-lite";
import type { ClipperReaderFontFamily } from "../shared/storage/types.ts";
import { INKADE_UI_CHROME_PROPS } from "./overlay-geometry.ts";
import { ReaderSideRail, type ReaderRailTab, type ReaderTocEntry } from "./ReaderSideRail.tsx";
import { ReaderOverlayHero } from "./ReaderOverlayHero.tsx";
import type { ReaderLightboxState } from "./ReaderOverlayUtils.ts";

export interface ReaderOverlayRailProps {
  readonly tocItems: readonly ReaderTocEntry[];
  readonly activeHeadingId: string | null;
  readonly highlights: readonly EntityCommentRecord[];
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
      <div className="ink-skeleton-line" style={{ width: "36%", height: 12 }} />
      <div className="ink-skeleton-line" style={{ width: "86%", height: 28 }} />
      <div className="ink-skeleton-line" style={{ width: "68%", height: 16 }} />
      <div style={{ height: 12 }} />
      <div className="ink-skeleton-line" style={{ width: "100%" }} />
      <div className="ink-skeleton-line" style={{ width: "95%" }} />
      <div className="ink-skeleton-line" style={{ width: "90%" }} />
      <div className="ink-skeleton-line" style={{ width: "82%" }} />
    </div>
  );
}

function ReaderOverlayDesktopRail({
  tocItems,
  activeHeadingId,
  highlights,
  tab,
  onChangeTab,
  onClose,
  onSelectHeading,
  onSelectHighlight,
}: ReaderOverlayRailProps) {
  return (
    <ReaderSideRail
      activeHeadingId={activeHeadingId}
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
    <ReaderSideRail
      activeHeadingId={props.activeHeadingId}
      highlights={props.highlights}
      isMobileDrawer
      onChangeTab={props.onChangeTab}
      onClose={props.onClose}
      onSelectHeading={props.onSelectHeading}
      onSelectHighlight={props.onSelectHighlight}
      tab={props.tab}
      tocItems={props.tocItems}
    />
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
  readonly tab: ReaderRailTab;
  readonly onChangeTab: (tab: ReaderRailTab) => void;
  readonly closeRail: () => void;
  readonly onScrollToHighlight: ((highlightId: EntityCommentId) => void) | undefined;
}

export function buildReaderOverlayRails({
  tocItems,
  activeHeadingId,
  highlights,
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
  return (
    <div
      className="ink-reader-lightbox"
      {...INKADE_UI_CHROME_PROPS}
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
      role="dialog"
    >
      <img alt={lightbox.caption} src={lightbox.src} />
      {lightbox.caption ? (
        <div className="ink-reader-lightbox-caption">{lightbox.caption}</div>
      ) : null}
    </div>
  );
}
