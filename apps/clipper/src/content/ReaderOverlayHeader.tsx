import type { ExtractedArticle } from "@inkade/clipper-core/dom";
import type { DocumentId } from "@inkade/core/clipper-lite";
import { useInkadeTranslation } from "@inkade/i18n/clipper";
import type { RefObject } from "react";
import {
  BookmarkCheckIcon,
  CloseIcon,
  CopyIcon,
  ExternalLinkIcon,
  PanelLeftIcon,
  PrinterIcon,
} from "./page-ui-icons.tsx";
import { INKADE_UI_CHROME_PROPS } from "./overlay-geometry.ts";

export interface ReaderOverlayHeaderProps {
  readonly article: ExtractedArticle | null;
  readonly loading: boolean;
  readonly documentId: DocumentId | undefined;
  readonly saving: boolean;
  readonly prefsOpen: boolean;
  readonly railOpen: boolean;
  readonly zenMode: boolean;
  readonly highlightsCount: number;
  readonly stickyTitleRef: RefObject<HTMLSpanElement | null>;
  readonly onToggleRail: () => void;
  readonly onTogglePrefs: () => void;
  readonly onCopyMarkdown: () => void;
  readonly onPrint: () => void;
  readonly onSave: () => void;
  readonly onOpenInInkade: ((documentId: DocumentId) => void) | undefined;
  readonly onClose: () => void;
  readonly onZenHover: (hovered: boolean) => void;
}

export function ReaderOverlayHeader({
  article,
  loading,
  documentId,
  saving,
  prefsOpen,
  railOpen,
  zenMode,
  highlightsCount,
  stickyTitleRef,
  onToggleRail,
  onTogglePrefs,
  onCopyMarkdown,
  onPrint,
  onSave,
  onOpenInInkade,
  onClose,
  onZenHover,
}: ReaderOverlayHeaderProps) {
  const { t } = useInkadeTranslation();

  return (
    <header
      className="ink-reader-bar"
      {...INKADE_UI_CHROME_PROPS}
      onClick={(e) => e.stopPropagation()}
      onMouseEnter={() => {
        if (zenMode) onZenHover(true);
      }}
      onMouseLeave={() => {
        if (zenMode) onZenHover(false);
      }}
    >
      <div className="ink-reader-bar-group">
        <button
          aria-expanded={railOpen}
          className={`ink-btn-sm ${railOpen ? "primary" : ""}`}
          disabled={loading || !article}
          onClick={onToggleRail}
          type="button"
        >
          <PanelLeftIcon size={13} />
          <span>{t("clipper.readerTocBtn")}</span>
          {highlightsCount > 0 ? (
            <span style={{ opacity: 0.75 }}>{`· ${highlightsCount}`}</span>
          ) : null}
        </button>
        {article ? (
          <span className="ink-reader-bar-title" ref={stickyTitleRef}>
            {article.title}
          </span>
        ) : null}
      </div>

      <div className="ink-reader-bar-group">
        <button
          aria-expanded={prefsOpen}
          aria-label={t("clipper.readerPrefsTitle")}
          className={`ink-btn-sm ${prefsOpen ? "primary" : ""}`}
          onClick={onTogglePrefs}
          title={t("clipper.readerPrefsTitle")}
          type="button"
        >
          <span>{t("clipper.readerPrefsBtn")}</span>
        </button>

        <button
          aria-label={t("clipper.readerCopyMarkdownBtn")}
          className="ink-icon-btn"
          disabled={loading || !article}
          onClick={onCopyMarkdown}
          title={t("clipper.readerCopyMarkdownBtn")}
          type="button"
        >
          <CopyIcon size={14} />
        </button>

        <button
          aria-label={t("clipper.readerPrintBtn")}
          className="ink-icon-btn"
          disabled={loading || !article}
          onClick={onPrint}
          title={t("clipper.readerPrintBtn")}
          type="button"
        >
          <PrinterIcon size={14} />
        </button>

        {documentId && onOpenInInkade ? (
          <button className="ink-btn-sm primary" onClick={() => onOpenInInkade(documentId)} type="button">
            <ExternalLinkIcon size={12} />
            <span>{t("clipper.readerSavedOpenBtn")}</span>
          </button>
        ) : (
          <button
            className="ink-btn-sm primary"
            disabled={saving || loading || !article}
            onClick={onSave}
            type="button"
          >
            <BookmarkCheckIcon size={12} />
            <span>{saving ? t("clipper.clippingPage") : t("clipper.readerClipBtn")}</span>
          </button>
        )}

        <button
          aria-label={t("clipper.readerCloseBtn")}
          className="ink-icon-btn"
          onClick={onClose}
          title={t("clipper.readerCloseBtn")}
          type="button"
        >
          <CloseIcon size={15} />
        </button>
      </div>
    </header>
  );
}
