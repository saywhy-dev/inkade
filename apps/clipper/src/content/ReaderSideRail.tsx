import type { EntityCommentId, EntityCommentRecord } from "@inkade/core/clipper-lite";
import { useInkadeTranslation } from "@inkade/i18n/clipper";
import { getCommentQuote, isTextQuoteComment } from "../shared/comment-helpers.ts";
import { CloseIcon } from "./page-ui-icons.tsx";
import { INKADE_UI_CHROME_PROPS } from "./overlay-geometry.ts";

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
  isMobileDrawer,
  onSelectHeading,
  onSelectHighlight,
  onClose,
}: ReaderSideRailProps) {
  const { t } = useInkadeTranslation();

  const renderContent = () => {
    if (tab === "toc") {
      if (tocItems.length === 0) {
        return (
          <p style={{ margin: "12px 4px", fontSize: 12, color: "var(--reader-muted)" }}>
            {t("clipper.readerTocEmpty")}
          </p>
        );
      }
      return (
        <nav style={{ display: "flex", flexDirection: "column", gap: 2 }}>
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
      return (
        <p style={{ margin: "12px 4px", fontSize: 12, color: "var(--reader-muted)" }}>
          {t("clipper.readerHighlightsEmpty")}
        </p>
      );
    }

    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {highlights.map((hl) => {
          const isDiscussion = !isTextQuoteComment(hl);
          return (
            <button
              className="ink-reader-hl-item"
              key={hl.id}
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
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
        <div className="ink-reader-rail-tabs" style={{ flex: 1 }}>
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
          <button
            aria-label={t("common.close")}
            className="ink-icon-btn"
            onClick={onClose}
            type="button"
          >
            <CloseIcon size={13} />
          </button>
        ) : null}
      </div>

      {renderContent()}
    </aside>
  );
}
