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
import { InkButton } from "./ui/InkButton.tsx";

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
        <InkButton
          active={railOpen}
          aria-expanded={railOpen}
          disabled={loading || !article}
          onClick={onToggleRail}
        >
          <PanelLeftIcon size={13} />
          <span>{t("clipper.readerTocBtn")}</span>
          {highlightsCount > 0 ? (
            <span className="ink-reader-bar-count">{`· ${highlightsCount}`}</span>
          ) : null}
        </InkButton>
        {article ? (
          <span className="ink-reader-bar-title" ref={stickyTitleRef}>
            {article.title}
          </span>
        ) : null}
      </div>

      <div className="ink-reader-bar-group">
        <InkButton
          active={prefsOpen}
          aria-expanded={prefsOpen}
          aria-label={t("clipper.readerPrefsTitle")}
          onClick={onTogglePrefs}
          title={t("clipper.readerPrefsTitle")}
        >
          <span>{t("clipper.readerPrefsBtn")}</span>
        </InkButton>

        <InkButton
          aria-label={t("clipper.readerCopyMarkdownBtn")}
          disabled={loading || !article}
          onClick={onCopyMarkdown}
          title={t("clipper.readerCopyMarkdownBtn")}
          variant="icon"
        >
          <CopyIcon size={14} />
        </InkButton>

        <InkButton
          aria-label={t("clipper.readerPrintBtn")}
          disabled={loading || !article}
          onClick={onPrint}
          title={t("clipper.readerPrintBtn")}
          variant="icon"
        >
          <PrinterIcon size={14} />
        </InkButton>

        {documentId && onOpenInInkade ? (
          <InkButton onClick={() => onOpenInInkade(documentId)} variant="primary">
            <ExternalLinkIcon size={12} />
            <span>{t("clipper.readerSavedOpenBtn")}</span>
          </InkButton>
        ) : (
          <InkButton
            disabled={saving || loading || !article}
            onClick={onSave}
            variant="primary"
          >
            <BookmarkCheckIcon size={12} />
            <span>{saving ? t("clipper.clippingPage") : t("clipper.readerClipBtn")}</span>
          </InkButton>
        )}

        <InkButton
          aria-label={t("clipper.readerCloseBtn")}
          onClick={onClose}
          title={t("clipper.readerCloseBtn")}
          variant="icon"
        >
          <CloseIcon size={15} />
        </InkButton>
      </div>
    </header>
  );
}
