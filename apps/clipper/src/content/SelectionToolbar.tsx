import {
  formatMarkdownBlockquote,
  type ExtractedHighlightAnchor,
} from "@inkade/clipper-core/dom";
import type { HighlightColor } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { ChatPlusIcon, CopyIcon, EyeOffIcon, ScissorsIcon, SparklesIcon } from "@inkade/ui/icons";
import { useLayoutEffect, useRef, useState } from "react";
import { HighlightColorDots } from "./HighlightColorDots.tsx";
import { computeToolbarPosition, INKADE_UI_CHROME_PROPS } from "./overlay-geometry.ts";
import { SelectionToolbarPopovers } from "./SelectionToolbarPopovers.tsx";
import { useSelectionToolbarState } from "./use-selection-toolbar.ts";

export interface SelectionToolbarProps {
  readonly enabled: boolean;
  readonly defaultHighlightColor?: HighlightColor | undefined;
  readonly readerArticleEl?: HTMLElement | null | undefined;
  readonly shadowRoot?: ShadowRoot | null | undefined;
  readonly onCreateHighlight: (
    anchor: ExtractedHighlightAnchor,
    color: HighlightColor,
    noteMarkdown: string,
  ) => Promise<void>;
  readonly onClipSelection: (
    anchor: ExtractedHighlightAnchor,
    selectionMarkdown: string,
  ) => Promise<void>;
  readonly onAskAde: (anchor: ExtractedHighlightAnchor, prompt?: string) => Promise<void>;
  readonly onCopied: () => void;
  readonly onHiddenForSession?: ((restore: () => void) => void) | undefined;
  readonly onSelectionChange?:
    | ((selection: ExtractedHighlightAnchor | null, selectionMarkdown: string) => void)
    | undefined;
}

export function SelectionToolbar({
  enabled,
  defaultHighlightColor = "amber",
  readerArticleEl,
  shadowRoot,
  onCreateHighlight,
  onClipSelection,
  onAskAde,
  onCopied,
  onHiddenForSession,
  onSelectionChange,
}: SelectionToolbarProps) {
  const { t } = useInkadeTranslation();
  const [busy, setBusy] = useState(false);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [measuredSize, setMeasuredSize] = useState<{
    readonly width: number;
    readonly height: number;
  } | null>(null);

  const {
    hiddenForSession,
    setHiddenForSession,
    state,
    setState,
    activePopover,
    setActivePopover,
    noteText,
    setNoteText,
    adePrompt,
    setAdePrompt,
    noteColor,
    setNoteColor,
  } = useSelectionToolbarState({
    enabled,
    defaultHighlightColor,
    readerArticleEl,
    shadowRoot,
    onSelectionChange,
  });

  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el || !state) {
      setMeasuredSize(null);
      return;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      setMeasuredSize((prev) =>
        prev &&
        Math.abs(prev.width - rect.width) < 2 &&
        Math.abs(prev.height - rect.height) < 2
          ? prev
          : { width: rect.width, height: rect.height },
      );
    }
  }, [activePopover, state]);

  if (!enabled || hiddenForSession || !state) return null;

  const handleHighlight = async (color: HighlightColor, note = "") => {
    setBusy(true);
    try {
      await onCreateHighlight(state.anchor, color, note);
      window.getSelection()?.removeAllRanges();
      setState(null);
      setActivePopover("none");
      setNoteText("");
    } catch {
      // Caller surfaces error feedback.
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitAde = async () => {
    const finalPrompt = adePrompt.trim() || t("clipper.adePresetSummarize");
    setBusy(true);
    try {
      await onAskAde(state.anchor, finalPrompt);
      setState(null);
      setActivePopover("none");
      setAdePrompt("");
    } catch {
      // Caller surfaces error feedback.
    } finally {
      setBusy(false);
    }
  };

  const handleCopyQuote = async () => {
    const md = `${formatMarkdownBlockquote(state.anchor.quote)}\n\n— [${state.anchor.title || state.anchor.url}](${state.anchor.url})`;
    try {
      await navigator.clipboard.writeText(md);
      onCopied();
    } catch (err) {
      console.warn("[Inkade Clipper] Failed to copy quote:", err);
    }
    setState(null);
  };

  const { left, top } = computeToolbarPosition({
    rectCenterX: state.rectCenterX,
    rectTop: state.rectTop,
    rectBottom: state.rectBottom,
    popoverOpen: activePopover !== "none",
    measuredWidth: measuredSize?.width,
    measuredHeight: measuredSize?.height,
  });

  const hasUnsavedDraft =
    (activePopover === "none" && (noteText.trim().length > 0 || adePrompt.trim().length > 0)) ||
    (activePopover === "note" && noteText.trim().length > 0) ||
    (activePopover === "ade" && adePrompt.trim().length > 0);

  return (
    <div
      className="ink-float-card ink-toolbar"
      {...INKADE_UI_CHROME_PROPS}
      onMouseDown={(e) => e.stopPropagation()}
      onMouseUp={(e) => e.stopPropagation()}
      ref={cardRef}
      style={{ left, top }}
    >
      <div className="ink-toolbar-row">
        <HighlightColorDots disabled={busy} onSelect={(color) => void handleHighlight(color)} />
        <span className="ink-sep" />
        <button
          aria-label={t("clipper.toolbarAddNote")}
          className="ink-icon-btn"
          disabled={busy}
          onClick={() => setActivePopover((v) => (v === "note" ? "none" : "note"))}
          title={t("clipper.toolbarAddNote")}
          type="button"
        >
          <ChatPlusIcon size={14} />
        </button>
        <button
          aria-label={t("clipper.toolbarClipSelection")}
          className="ink-icon-btn"
          disabled={busy}
          onClick={() =>
            void (async () => {
              setBusy(true);
              try {
                await onClipSelection(state.anchor, state.selectionMarkdown);
                setState(null);
              } finally {
                setBusy(false);
              }
            })()
          }
          title={t("clipper.toolbarClipSelection")}
          type="button"
        >
          <ScissorsIcon size={14} />
        </button>
        <button
          aria-label={t("clipper.toolbarAskAde")}
          className="ink-icon-btn"
          disabled={busy}
          onClick={() => setActivePopover((v) => (v === "ade" ? "none" : "ade"))}
          title={t("clipper.toolbarAskAde")}
          type="button"
        >
          <SparklesIcon size={14} />
        </button>
        <button
          aria-label={t("clipper.toolbarCopyQuote")}
          className="ink-icon-btn"
          onClick={() => void handleCopyQuote()}
          title={t("clipper.toolbarCopyQuote")}
          type="button"
        >
          <CopyIcon size={14} />
        </button>
        <button
          aria-label={t("clipper.toolbarHidePage")}
          className="ink-icon-btn"
          onClick={() => {
            setHiddenForSession(true);
            setState(null);
            setActivePopover("none");
            onHiddenForSession?.(() => setHiddenForSession(false));
          }}
          title={t("clipper.toolbarHidePage")}
          type="button"
        >
          <EyeOffIcon size={13} />
        </button>
      </div>

      <SelectionToolbarPopovers
        activePopover={activePopover}
        adePrompt={adePrompt}
        busy={busy}
        hasUnsavedDraft={hasUnsavedDraft}
        noteColor={noteColor}
        noteText={noteText}
        onChangeAdePrompt={setAdePrompt}
        onChangeNoteText={setNoteText}
        onClose={() => setActivePopover("none")}
        onSaveNote={() => void handleHighlight(noteColor, noteText)}
        onSelectNoteColor={setNoteColor}
        onSubmitAde={() => void handleSubmitAde()}
      />
    </div>
  );
}
