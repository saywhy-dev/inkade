import type { CommentColor } from "@inkade/core/clipper-lite";
import { useInkadeTranslation } from "@inkade/i18n/clipper";
import { CloseIcon, EyeOffIcon, SendIcon } from "./page-ui-icons.tsx";
import { HighlightColorDots } from "./HighlightColorDots.tsx";
import { InkButton } from "./ui/InkButton.tsx";
import { InkTag } from "./ui/InkTag.tsx";
import type { ToolbarPopoverKind } from "./use-selection-toolbar.ts";

export interface SelectionToolbarPopoversProps {
  readonly activePopover: ToolbarPopoverKind;
  readonly busy: boolean;
  readonly hasUnsavedDraft?: boolean | undefined;
  readonly noteColor: CommentColor;
  readonly noteText: string;
  readonly adePrompt: string;
  readonly onSelectNoteColor: (color: CommentColor) => void;
  readonly onChangeNoteText: (text: string) => void;
  readonly onSaveNote: () => void;
  readonly onChangeAdePrompt: (text: string) => void;
  readonly onSubmitAde: () => void;
  readonly onHidePage: () => void;
  readonly onDisableSite?: (() => void) | undefined;
  readonly onClose: () => void;
}

function resolvePlatformModKeyLabel(): string {
  if (typeof navigator === "undefined") return "Ctrl";
  const hint = navigator.platform ? navigator.platform : navigator.userAgent;
  return /mac|iphone|ipad/i.test(hint) ? "⌘" : "Ctrl";
}

export function SelectionToolbarPopovers({
  activePopover,
  busy,
  hasUnsavedDraft = false,
  noteColor,
  noteText,
  adePrompt,
  onSelectNoteColor,
  onChangeNoteText,
  onSaveNote,
  onChangeAdePrompt,
  onSubmitAde,
  onHidePage,
  onDisableSite,
  onClose,
}: SelectionToolbarPopoversProps) {
  const { t } = useInkadeTranslation();
  const modKey = resolvePlatformModKeyLabel();

  if (activePopover === "note") {
    return (
      <>
        <div className="ink-popover-actions">
          <div className="ink-toolbar-row">
            <HighlightColorDots
              activeColor={noteColor}
              markPressed
              onSelect={onSelectNoteColor}
            />
            {hasUnsavedDraft ? (
              <InkTag variant="draft">{t("clipper.toolbarUnsavedDraftNotice")}</InkTag>
            ) : null}
          </div>
          <InkButton aria-label={t("common.close")} onClick={onClose} variant="icon">
            <CloseIcon size={12} />
          </InkButton>
        </div>
        <textarea
          autoFocus
          className="ink-popover-textarea"
          onChange={(e) => onChangeNoteText(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              onClose();
              return;
            }
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              onSaveNote();
            }
          }}
          placeholder={t("clipper.toolbarNotePlaceholder")}
          value={noteText}
        />
        <div className="ink-popover-actions">
          <span className="ink-popover-hint">{t("clipper.toolbarNoteCmdEnterHint", { modKey })}</span>
          <InkButton disabled={busy} onClick={onSaveNote} variant="primary">
            {t("clipper.toolbarSaveNoteBtn")}
          </InkButton>
        </div>
      </>
    );
  }

  if (activePopover === "ade") {
    const adePresets = [
      t("clipper.adePresetSummarize"),
      t("clipper.adePresetFactCheck"),
      t("clipper.adePresetArchitecture"),
    ];
    const applyPreset = (preset: string) => {
      const trimmed = adePrompt.trim();
      if (!trimmed || adePresets.includes(trimmed)) {
        onChangeAdePrompt(preset);
      } else if (!trimmed.includes(preset)) {
        onChangeAdePrompt(`${trimmed}\n${preset}`);
      }
    };
    return (
      <>
        <div className="ink-popover-actions">
          <div className="ink-toolbar-row">
            {adePresets.map((preset) => (
              <InkButton disabled={busy} key={preset} onClick={() => applyPreset(preset)}>
                {preset}
              </InkButton>
            ))}
          </div>
          <InkButton aria-label={t("common.close")} onClick={onClose} variant="icon">
            <CloseIcon size={12} />
          </InkButton>
        </div>
        <textarea
          autoFocus
          className="ink-popover-textarea"
          onChange={(e) => onChangeAdePrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              onClose();
              return;
            }
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              onSubmitAde();
            }
          }}
          placeholder={t("clipper.toolbarAdePromptPlaceholder", { modKey })}
          value={adePrompt}
        />
        <div className="ink-popover-actions">
          <span className="ink-popover-hint">{t("clipper.toolbarAdeCmdEnterHint", { modKey })}</span>
          <InkButton disabled={busy} onClick={onSubmitAde} variant="primary">
            <SendIcon size={11} />
            <span>{t("clipper.toolbarAskAdeSend")}</span>
          </InkButton>
        </div>
      </>
    );
  }

  if (activePopover === "visibility") {
    return (
      <div className="ink-visibility-menu" role="menu">
        <div className="ink-popover-actions">
          <span className="ink-popover-title">{t("clipper.toolbarVisibilityMenuAria")}</span>
          <InkButton aria-label={t("common.close")} onClick={onClose} variant="icon">
            <CloseIcon size={12} />
          </InkButton>
        </div>
        <InkButton onClick={onHidePage} role="menuitem">
          <EyeOffIcon size={13} />
          <span>{t("clipper.toolbarHidePage")}</span>
        </InkButton>
        {onDisableSite ? (
          <InkButton onClick={onDisableSite} role="menuitem" variant="danger">
            <EyeOffIcon size={13} />
            <span>{t("clipper.toolbarDisableSite")}</span>
          </InkButton>
        ) : null}
      </div>
    );
  }

  return null;
}
