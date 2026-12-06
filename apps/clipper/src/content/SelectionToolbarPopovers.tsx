import type { HighlightColor } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { PlaneIcon } from "@solar-icons/react/linear/plane";
import { HighlightColorDots } from "./HighlightColorDots.tsx";

export interface SelectionToolbarPopoversProps {
  readonly activePopover: "none" | "note" | "ade";
  readonly busy: boolean;
  readonly noteColor: HighlightColor;
  readonly noteText: string;
  readonly adePrompt: string;
  readonly onSelectNoteColor: (color: HighlightColor) => void;
  readonly onChangeNoteText: (text: string) => void;
  readonly onSaveNote: () => void;
  readonly onChangeAdePrompt: (text: string) => void;
  readonly onSubmitAde: () => void;
  readonly onClose: () => void;
}

export function SelectionToolbarPopovers({
  activePopover,
  busy,
  noteColor,
  noteText,
  adePrompt,
  onSelectNoteColor,
  onChangeNoteText,
  onSaveNote,
  onChangeAdePrompt,
  onSubmitAde,
  onClose,
}: SelectionToolbarPopoversProps) {
  const { t } = useInkadeTranslation();

  if (activePopover === "note") {
    return (
      <div className="ink-popover" style={{ width: 274, padding: "4px 2px 2px" }}>
        <textarea
          autoFocus
          className="ink-popover-textarea"
          onChange={(e) => onChangeNoteText(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              onSaveNote();
            }
          }}
          placeholder={t("clipper.toolbarNotePlaceholder")}
          value={noteText}
        />
        <div className="ink-popover-actions">
          <div className="ink-toolbar-row">
            <HighlightColorDots
              activeColor={noteColor}
              markPressed
              onSelect={onSelectNoteColor}
            />
          </div>
          <button
            className="ink-btn-sm primary"
            disabled={busy}
            onClick={onSaveNote}
            type="button"
          >
            {t("clipper.toolbarSaveNoteBtn")}
          </button>
        </div>
      </div>
    );
  }

  if (activePopover === "ade") {
    const adePresets = [
      t("clipper.adePresetSummarize"),
      t("clipper.adePresetFactCheck"),
      t("clipper.adePresetArchitecture"),
    ];
    return (
      <div className="ink-popover" style={{ width: 282, padding: "4px 2px 2px" }}>
        <div className="ink-popover-actions">
          <div className="ink-toolbar-row" style={{ flexWrap: "wrap" }}>
            {adePresets.map((preset) => (
              <button
                className="ink-btn-sm"
                disabled={busy}
                key={preset}
                onClick={() => onChangeAdePrompt(preset)}
                type="button"
              >
                {preset}
              </button>
            ))}
          </div>
          <button
            aria-label={t("common.close")}
            className="ink-icon-btn"
            onClick={onClose}
            type="button"
          >
            <CloseIcon size={12} />
          </button>
        </div>
        <textarea
          autoFocus
          className="ink-popover-textarea"
          onChange={(e) => onChangeAdePrompt(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              onSubmitAde();
            }
          }}
          placeholder={t("clipper.toolbarAdePromptPlaceholder")}
          value={adePrompt}
        />
        <div className="ink-popover-actions">
          <span style={{ fontSize: "11px", opacity: 0.72 }}>{t("clipper.toolbarAdeCmdEnterHint")}</span>
          <button
            className="ink-btn-sm primary"
            disabled={busy}
            onClick={onSubmitAde}
            type="button"
          >
            <PlaneIcon size={11} />
            <span>{t("clipper.toolbarAskAdeSend")}</span>
          </button>
        </div>
      </div>
    );
  }

  return null;
}
