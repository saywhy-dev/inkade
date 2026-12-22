import type { EntityCommentId, EntityCommentRecord } from "@inkade/core/clipper-lite";
import { useInkadeTranslation } from "@inkade/i18n/clipper";
import { getCommentQuote, isTextQuoteComment } from "../shared/comment-helpers.ts";
import { CloseIcon, RotateCcwIcon } from "./page-ui-icons.tsx";
import { INKADE_UI_CHROME_PROPS } from "./overlay-geometry.ts";
import { InkButton } from "./ui/InkButton.tsx";
import { InkTag } from "./ui/InkTag.tsx";

export interface ReaderTocEntry {
  readonly id: string;
  readonly text: string;
  readonly level: number;
  readonly element: HTMLElement;
}

export type ReaderRailTab = "toc" | "highlights";

export interface ReaderSideRailProps {
  readonly tab: ReaderRailTab;
  readonly onChangeTab: (tab: ReaderRailTab) => void;
  readonly tocItems: readonly ReaderTocEntry[];
  readonly activeHeadingId: string | null;
  readonly highlights: readonly EntityCommentRecord[];
  readonly driftedHighlightIds?: readonly string[] | undefined;
  readonly isMobileDrawer: boolean;
  readonly onSelectHeading: (entry: ReaderTocEntry) => void;
  readonly onSelectHighlight: (highlightId: EntityCommentId) => void;
  readonly onClose: () => void;
}

export function ReaderSideRail({
  tab,
  onChangeTab,
  tocItems,
  activeHeadingId,
  highlights,
  driftedHighlightIds = [],
  isMobileDrawer,
  onSelectHeading,
  onSelectHighlight,
  onClose,
}: ReaderSideRailProps) {
  const { t } = useInkadeTranslation();

  const renderContent = () => {
    if (tab === "toc") {
      if (tocItems.length === 0) {
        return <p className="ink-reader-rail-empty">{t("clipper.readerTocEmpty")}</p>;
      }
      return (
        <nav className="ink-reader-rail-toc">
          {tocItems.map((entry) => {
            const indent = Math.max(0, entry.level - 2) * 12;
            return (
              <button
                className={`ink-reader-toc-item ${activeHeadingId === entry.id ? "active" : ""}`}
                key={entry.id}
                onClick={() => onSelectHeading(entry)}
                style={{ paddingLeft: 8 + indent }}
                type="button"
              >
                {entry.text}
              </button>
            );
          })}
        </nav>
      );
    }

    if (highlights.length === 0) {
      return <p className="ink-reader-rail-empty">{t("clipper.readerHighlightsEmpty")}</p>;
    }

    return (
      <div className="ink-reader-rail-list">
        {highlights.map((hl) => {
          const isDiscussion = !isTextQuoteComment(hl);
          const isDrifted = !isDiscussion && driftedHighlightIds.includes(hl.id);
          return (
            <div className={`ink-reader-hl-item ${isDrifted ? "drifted" : ""}`} key={hl.id}>
              <button
                className="ink-reader-hl-item-btn"
                onClick={() => {
                  if (!isDiscussion) onSelectHighlight(hl.id);
                }}
                type="button"
              >
                <span className={`ink-reader-hl-quote ${hl.color}`}>
                  {isDiscussion ? t("clipper.discussionsTitle") : getCommentQuote(hl)}
                </span>
                {hl.bodyMarkdown.trim() ? (
                  <span className="ink-reader-hl-note">{hl.bodyMarkdown}</span>
                ) : null}
              </button>
              {isDrifted ? (
                <div className="ink-reader-hl-drifted">
                  <InkTag variant="draft">{t("clipper.sidePanelHighlightDriftedBadge")}</InkTag>
                  <InkButton onClick={() => onSelectHighlight(hl.id)}>
                    <RotateCcwIcon size={11} />
                    <span>{t("clipper.overlayRelocateBtn")}</span>
                  </InkButton>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <aside
      aria-label={t("clipper.readerTocBtn")}
      className={isMobileDrawer ? "ink-reader-rail-drawer" : "ink-reader-rail"}
      {...INKADE_UI_CHROME_PROPS}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="ink-reader-rail-header">
        <div className="ink-reader-rail-tabs ink-reader-rail-tabs--flex">
          <button
            aria-pressed={tab === "toc"}
            className={`ink-reader-rail-tab ${tab === "toc" ? "active" : ""}`}
            onClick={() => onChangeTab("toc")}
            type="button"
          >
            {t("clipper.readerTocBtn")}
          </button>
          <button
            aria-pressed={tab === "highlights"}
            className={`ink-reader-rail-tab ${tab === "highlights" ? "active" : ""}`}
            onClick={() => onChangeTab("highlights")}
            type="button"
          >
            {t("clipper.readerHighlightsTab", { count: highlights.length })}
          </button>
        </div>
        {isMobileDrawer ? (
          <InkButton aria-label={t("common.close")} onClick={onClose} variant="icon">
            <CloseIcon size={13} />
          </InkButton>
        ) : null}
      </div>

      {renderContent()}
    </aside>
  );
}
