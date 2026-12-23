import type { ExtractedArticle } from "@inkade/clipper-core/dom";
import type { DocumentId, EntityCommentId, EntityCommentRecord } from "@inkade/core/clipper-lite";
import { useInkadeTranslation } from "@inkade/i18n/clipper";
import type { ClipperReaderFontFamily, ClipperReaderLineHeight, ClipperReaderTheme, ClipperReaderWidth } from "../shared/storage/types.ts";
import { ReaderOverlayHeader } from "./ReaderOverlayHeader.tsx";
import {
  buildReaderOverlayRails,
  ReaderOverlayContent,
  ReaderOverlayErrorFallback,
  ReaderOverlayLightbox,
  ReaderOverlayMobileRail,
  ReaderOverlaySkeleton,
} from "./ReaderOverlayContent.tsx";
import type { ReaderOverlayChrome } from "./ReaderOverlayChrome.ts";
import type { ReaderOverlayDocument } from "./ReaderOverlayDocument.ts";
import type { ReaderOverlayActions } from "./ReaderOverlayActions.ts";
import { ReaderPrefsPopover } from "./ReaderPrefsPopover.tsx";
import {
  LINE_HEIGHT_CSS,
  WIDTH_MEASURE_CSS,
  printSanitizedReaderArticle,
} from "./ReaderOverlayUtils.ts";

export interface ReaderOverlayViewProps {
  readonly article: ExtractedArticle | null;
  readonly loading: boolean;
  readonly error?: string | undefined;
  readonly documentId: DocumentId | undefined;
  readonly highlights: readonly EntityCommentRecord[];
  readonly driftedHighlightIds?: readonly string[] | undefined;
  readonly theme: ClipperReaderTheme;
  readonly fontFamily: ClipperReaderFontFamily;
  readonly lineHeight: ClipperReaderLineHeight;
  readonly width: ClipperReaderWidth;
  readonly safeFontSize: number;
  readonly chrome: ReaderOverlayChrome;
  readonly doc: ReaderOverlayDocument;
  readonly actions: ReaderOverlayActions;
  readonly onRetryExtract?: (() => void) | undefined;
  readonly onScrollToHighlight: ((highlightId: EntityCommentId) => void) | undefined;
  readonly onOpenInInkade: ((documentId: DocumentId) => void) | undefined;
  readonly onClose: () => void;
}

export function ReaderOverlayView({
  article,
  loading,
  error = "",
  documentId,
  highlights,
  driftedHighlightIds,
  theme,
  fontFamily,
  lineHeight,
  width,
  safeFontSize,
  chrome,
  doc,
  actions,
  onRetryExtract,
  onScrollToHighlight,
  onOpenInInkade,
  onClose,
}: ReaderOverlayViewProps) {
  const { t } = useInkadeTranslation();
  const measureCss = WIDTH_MEASURE_CSS[width];
  const lineHeightCss = LINE_HEIGHT_CSS[lineHeight];
  const showDesktopRail = chrome.railOpen && chrome.isDesktopWide && !loading && Boolean(article);
  const showMobileDrawer = chrome.railOpen && !chrome.isDesktopWide && !loading && Boolean(article);

  const rails = buildReaderOverlayRails({
    tocItems: doc.tocItems,
    activeHeadingId: doc.activeHeadingId,
    highlights,
    driftedHighlightIds,
    tab: chrome.railTab,
    onChangeTab: chrome.setRailTab,
    closeRail: () => chrome.setRailOpen(false),
    onScrollToHighlight,
  });

  return (
    <div
      aria-label={article?.title || t("clipper.readerViewBtn")}
      aria-modal="true"
      className={`ink-reader-backdrop ${theme} ${chrome.zenMode ? "zen" : ""} ${chrome.zenHovered ? "zen-hover" : ""}`}
      onClick={() => {
        if (chrome.prefsOpen) chrome.setPrefsOpen(false);
        if (showMobileDrawer) chrome.setRailOpen(false);
      }}
      ref={doc.dialogRef}
      role="dialog"
      tabIndex={-1}
    >
      <div aria-hidden="true" className="ink-reader-progress" ref={chrome.progressBarRef} />

      {chrome.zenMode ? (
        <div
          className="ink-reader-zen-sensor"
          onMouseEnter={() => chrome.setZenHovered(true)}
          onMouseLeave={() => chrome.setZenHovered(false)}
        />
      ) : null}

      <ReaderOverlayHeader
        article={article}
        documentId={documentId}
        highlightsCount={highlights.length}
        loading={loading}
        onClose={onClose}
        onCopyMarkdown={() => void actions.handleCopyMarkdown()}
        onOpenInInkade={onOpenInInkade}
        onPrint={() => { if (article) printSanitizedReaderArticle(article, doc.safeHtml); }}
        onSave={() => void actions.handleSave()}
        onTogglePrefs={() => chrome.setPrefsOpen((v) => !v)}
        onToggleRail={() => chrome.setRailOpen((v) => !v)}
        onZenHover={chrome.setZenHovered}
        prefsOpen={chrome.prefsOpen}
        railOpen={chrome.railOpen}
        saving={actions.saving}
        stickyTitleRef={chrome.stickyTitleRef}
        zenMode={chrome.zenMode}
      />

      <ReaderPrefsPopover
        fontFamily={fontFamily}
        fontSize={safeFontSize}
        lineHeight={lineHeight}
        onClose={() => chrome.setPrefsOpen(false)}
        onEmitPrefs={actions.emitPrefs}
        onResetDefaults={actions.handleResetDefaults}
        onToggleZen={() => chrome.setZenMode((v) => !v)}
        open={chrome.prefsOpen}
        theme={theme}
        width={width}
        zenMode={chrome.zenMode}
      />

      {showMobileDrawer ? <ReaderOverlayMobileRail {...rails.mobile} /> : null}

      <div
        className="ink-reader-scroll"
        onScroll={doc.handleBackdropScroll}
        ref={doc.setBackdropNode}
      >
        {loading ? <ReaderOverlaySkeleton /> : null}
        {!loading && !article && error ? (
          <ReaderOverlayErrorFallback
            documentId={documentId}
            error={error}
            onClose={onClose}
            onOpenInInkade={onOpenInInkade}
            onRetry={onRetryExtract}
          />
        ) : null}
        {!loading && !article && !error ? <ReaderOverlaySkeleton /> : null}
        {!loading && article ? (
          <ReaderOverlayContent
            article={article}
            faviconBroken={doc.faviconBroken}
            fontFamily={fontFamily}
            lineHeightCss={lineHeightCss}
            measureCss={measureCss}
            onArticleNodeChange={doc.setArticleNode}
            onFaviconError={() => doc.setFaviconBroken(true)}
            safeFontSize={safeFontSize}
            safeHtml={doc.safeHtml}
            showDesktopRail={showDesktopRail}
            {...rails.desktop}
          />
        ) : null}
      </div>

      {doc.lightbox ? (
        <ReaderOverlayLightbox
          lightbox={doc.lightbox}
          onClose={() => doc.setLightbox(null)}
        />
      ) : null}
    </div>
  );
}
