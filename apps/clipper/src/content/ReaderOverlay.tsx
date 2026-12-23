import type { ExtractedArticle } from "@inkade/clipper-core/dom";
import type { DocumentId, EntityCommentId, EntityCommentRecord } from "@inkade/core/clipper-lite";
import { CLIPPER_READER_FONT_SIZE, clampReaderFontSize } from "../shared/clipper-catalog.ts";
import type {
  ClipperReaderFontFamily,
  ClipperReaderLineHeight,
  ClipperReaderTheme,
  ClipperReaderWidth,
} from "../shared/storage/types.ts";
import type { ReaderPrefsUpdate } from "./ReaderPrefsPopover.tsx";
import { useReaderOverlayActions } from "./ReaderOverlayActions.ts";
import { useReaderOverlayChrome } from "./ReaderOverlayChrome.ts";
import { useReaderOverlayDocument } from "./ReaderOverlayDocument.ts";
import { useReaderOverlayHotkeys } from "./ReaderOverlayHotkeys.ts";
import { ReaderOverlayView } from "./ReaderOverlayView.tsx";

export type { ReaderPrefsUpdate };

export interface ReaderOverlayProps {
  readonly open: boolean;
  readonly article: ExtractedArticle | null;
  readonly loading?: boolean | undefined;
  readonly error?: string | undefined;
  readonly documentId?: DocumentId | undefined;
  readonly highlights?: readonly EntityCommentRecord[] | undefined;
  readonly driftedHighlightIds?: readonly string[] | undefined;
  readonly theme?: ClipperReaderTheme | undefined;
  readonly fontSize?: number | undefined;
  readonly fontFamily?: ClipperReaderFontFamily | undefined;
  readonly lineHeight?: ClipperReaderLineHeight | undefined;
  readonly width?: ClipperReaderWidth | undefined;
  readonly onPrefsChange?: ((prefs: ReaderPrefsUpdate) => void) | undefined;
  readonly onArticleElementChange?: ((el: HTMLElement | null) => void) | undefined;
  readonly onScrollContainerChange?: ((el: HTMLElement | null) => void) | undefined;
  readonly onScrollToHighlight?: ((highlightId: EntityCommentId) => void) | undefined;
  readonly onTopClipChange?: ((px: number) => void) | undefined;
  readonly onOpenInInkade?: ((documentId: DocumentId) => void) | undefined;
  readonly onCopiedMarkdown?: (() => void) | undefined;
  readonly onRetryExtract?: (() => void) | undefined;
  readonly onClip: (article: ExtractedArticle) => Promise<void>;
  readonly onClose: () => void;
}

export function ReaderOverlay(props: ReaderOverlayProps) {
  const {
    open,
    article,
    loading = false,
    error = "",
    documentId,
    highlights = [],
    driftedHighlightIds,
    theme = "sepia",
    fontSize = CLIPPER_READER_FONT_SIZE.default,
    fontFamily = "sans",
    lineHeight = "standard",
    width = "default",
    onPrefsChange,
    onArticleElementChange,
    onScrollContainerChange,
    onScrollToHighlight,
    onTopClipChange,
    onOpenInInkade,
    onCopiedMarkdown,
    onRetryExtract,
    onClip,
    onClose,
  } = props;

  const safeFontSize = clampReaderFontSize(fontSize);
  const chrome = useReaderOverlayChrome({ open, onTopClipChange });
  const readerDocument = useReaderOverlayDocument({
    open,
    article,
    progressBarRef: chrome.progressBarRef,
    stickyTitleRef: chrome.stickyTitleRef,
    closePrefs: chrome.closePrefs,
    onArticleElementChange,
    onScrollContainerChange,
  });
  const actions = useReaderOverlayActions({
    article,
    theme,
    safeFontSize,
    fontFamily,
    lineHeight,
    width,
    setZenMode: chrome.setZenMode,
    onPrefsChange,
    onCopiedMarkdown,
    onClip,
  });
  useReaderOverlayHotkeys({
    open,
    dialogRef: readerDocument.dialogRef,
    backdropRef: readerDocument.backdropRef,
    documentId,
    onOpenInInkade,
    onClose,
    handleSave: actions.handleSave,
    emitPrefs: actions.emitPrefs,
    isDesktopWide: chrome.isDesktopWide,
    lightbox: readerDocument.lightbox,
    setLightbox: readerDocument.setLightbox,
    prefsOpen: chrome.prefsOpen,
    setPrefsOpen: chrome.setPrefsOpen,
    railOpen: chrome.railOpen,
    setRailOpen: chrome.setRailOpen,
    railTab: chrome.railTab,
    setRailTab: chrome.setRailTab,
    zenMode: chrome.zenMode,
    setZenMode: chrome.setZenMode,
    safeFontSize,
    width,
  });

  if (!open) return null;

  return (
    <ReaderOverlayView
      actions={actions}
      article={article}
      chrome={chrome}
      doc={readerDocument}
      documentId={documentId}
      driftedHighlightIds={driftedHighlightIds}
      error={error}
      fontFamily={fontFamily}
      highlights={highlights}
      lineHeight={lineHeight}
      loading={loading}
      onClose={onClose}
      onOpenInInkade={onOpenInInkade}
      onRetryExtract={onRetryExtract}
      onScrollToHighlight={onScrollToHighlight}
      safeFontSize={safeFontSize}
      theme={theme}
      width={width}
    />
  );
}
