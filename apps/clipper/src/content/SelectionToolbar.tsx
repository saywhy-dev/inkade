import {
  formatMarkdownBlockquote,
  type ExtractedHighlightAnchor,
} from "@inkade/clipper-core/dom";
import type { CommentColor } from "@inkade/core/clipper-lite";
import { formatRedactedDiagnostic } from "../shared/webext.ts";
import { useInkadeTranslation } from "@inkade/i18n/clipper";
import { ChatPlusIcon, CopyIcon, EyeOffIcon, ScissorsIcon, SparklesIcon } from "./page-ui-icons.tsx";
import { useLayoutEffect, useRef, useState } from "react";
import { HighlightColorDots } from "./HighlightColorDots.tsx";
import {
  clearDocumentAndShadowSelection,
  computeToolbarPillAndDrawerPosition,
  INKADE_UI_CHROME_PROPS,
} from "./overlay-geometry.ts";
import { SelectionToolbarPopovers } from "./SelectionToolbarPopovers.tsx";
import { InkButton } from "./ui/InkButton.tsx";
import { useSelectionToolbarState } from "./use-selection-toolbar.ts";

export interface SelectionToolbarProps {
  readonly enabled: boolean;
  readonly showAiAction?: boolean | undefined;
  readonly defaultHighlightColor?: CommentColor | undefined;
  readonly readerArticleEl?: HTMLElement | null | undefined;
  readonly shadowRoot?: ShadowRoot | null | undefined;
  readonly onCreateHighlight: (
    anchor: ExtractedHighlightAnchor,
    color: CommentColor,
    bodyMarkdown: string,
  ) => Promise<boolean>;
  readonly onClipSelection: (
    anchor: ExtractedHighlightAnchor,
    selectionMarkdown: string,
  ) => Promise<boolean>;
  readonly onAskAde: (anchor: ExtractedHighlightAnchor, prompt?: string) => Promise<boolean>;
  readonly onCopied: () => void;
  readonly onHiddenForSession?: ((restore: () => void) => void) | undefined;
  readonly onDisableSite?: (() => void) | undefined;
  readonly onSelectionChange?:
    | ((selection: ExtractedHighlightAnchor | null, selectionMarkdown: string) => void)
    | undefined;
}

export function SelectionToolbar({
  enabled,
  showAiAction = false,
  defaultHighlightColor = "amber",
  readerArticleEl,
  shadowRoot,
  onCreateHighlight,
  onClipSelection,
  onAskAde,
  onCopied,
  onHiddenForSession,
  onDisableSite,
  onSelectionChange,
}: SelectionToolbarProps) {
  const { t } = useInkadeTranslation();
  const [busy, setBusy] = useState(false);
  const pillRef = useRef<HTMLDivElement | null>(null);
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const [pillWidth, setPillWidth] = useState<number | undefined>(undefined);
  const [drawerHeight, setDrawerHeight] = useState<number | undefined>(undefined);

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
    showAiAction,
    readerArticleEl,
    shadowRoot,
    onSelectionChange,
  });

  useLayoutEffect(() => {
    const pillEl = pillRef.current;
    if (!pillEl || !state) {
      setPillWidth(undefined);
      return;
    }
    const w = pillEl.getBoundingClientRect().width;
    if (w > 40) {
      setPillWidth((prev) => (prev && Math.abs(prev - w) < 2 ? prev : w));
    }
  }, [state]);

  useLayoutEffect(() => {
    const drawerEl = drawerRef.current;
    if (!drawerEl || activePopover === "none") {
      setDrawerHeight(undefined);
      return;
    }
    const h = drawerEl.getBoundingClientRect().height;
    if (h > 40) {
      setDrawerHeight((prev) => (prev && Math.abs(prev - h) < 2 ? prev : h));
    }
  }, [activePopover, state]);

  if (!enabled || hiddenForSession || !state) return null;

  const handleHighlight = async (color: CommentColor, note = "") => {
    setBusy(true);
    try {
      const ok = await onCreateHighlight(state.anchor, color, note);
      if (!ok) return;
      clearDocumentAndShadowSelection(shadowRoot);
      setState(null);
      setActivePopover("none");
      setNoteText("");
    } catch (err) {
      // Caller surfaces error feedback; keep a diagnostic here instead of re-swallowing.
      console.warn("[Inkade Clipper] Highlight creation action failed:", formatRedactedDiagnostic(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitAde = async () => {
    const finalPrompt = adePrompt.trim() || t("clipper.adePresetSummarize");
    setBusy(true);
    try {
      const ok = await onAskAde(state.anchor, finalPrompt);
      if (!ok) return;
      clearDocumentAndShadowSelection(shadowRoot);
      setState(null);
      setActivePopover("none");
      setAdePrompt("");
    } catch (err) {
      // Caller surfaces error feedback; keep a diagnostic here instead of re-swallowing.
      console.warn("[Inkade Clipper] Dispatch-to-ADE action failed:", formatRedactedDiagnostic(err));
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

  const { pillLeft, pillTop, drawerLeft, drawerTop } = computeToolbarPillAndDrawerPosition({
    rectCenterX: state.rectCenterX,
    rectTop: state.rectTop,
    rectBottom: state.rectBottom,
    pillWidth,
    drawerHeight,
  });

  const hasNoteDraft = noteText.trim().length > 0;
  const hasUnsavedDraft =
    (activePopover === "note" && hasNoteDraft) ||
    (activePopover === "ade" && adePrompt.trim().length > 0);

  const handleClipSelectionClick = async () => {
    setBusy(true);
    try {
      const ok = await onClipSelection(state.anchor, state.selectionMarkdown);
      if (!ok) return;
      clearDocumentAndShadowSelection(shadowRoot);
      setState(null);
    } catch (err) {
      // Caller surfaces error feedback; keep selection and toolbar for retry and record the cause.
      console.warn("[Inkade Clipper] Clip selection action failed:", formatRedactedDiagnostic(err));
    } finally {
      setBusy(false);
    }
  };

  const handleHidePage = () => {
    setHiddenForSession(true);
    setState(null);
    setActivePopover("none");
    onHiddenForSession?.(() => setHiddenForSession(false));
  };

  const handleDisableSite = () => {
    setState(null);
    setActivePopover("none");
    onDisableSite?.();
  };

  return (
    <>
      <div
        className="ink-float-card ink-toolbar-pill"
        {...INKADE_UI_CHROME_PROPS}
        onMouseDown={(e) => {
          // Never steal focus or collapse the webpage selection when clicking pill buttons.
          e.preventDefault();
          e.stopPropagation();
        }}
        onMouseUp={(e) => e.stopPropagation()}
        ref={pillRef}
        style={{ left: pillLeft, top: pillTop }}
      >
        <div className="ink-toolbar-row">
          <InkButton
            aria-label={t("clipper.toolbarCopyQuote")}
            onClick={() => void handleCopyQuote()}
            title={t("clipper.toolbarCopyQuote")}
            variant="icon"
          >
            <CopyIcon size={14} />
          </InkButton>
          <span className="ink-sep" />
          <HighlightColorDots disabled={busy} onSelect={(color) => void handleHighlight(color)} />
          <span className="ink-sep" />
          <InkButton
            active={activePopover === "note"}
            aria-label={
              hasNoteDraft ? t("clipper.toolbarHasDraftAria") : t("clipper.toolbarAddNote")
            }
            aria-pressed={activePopover === "note"}
            className="ink-toolbar-note-btn"
            disabled={busy}
            onClick={() => setActivePopover((v) => (v === "note" ? "none" : "note"))}
            title={
              hasNoteDraft ? t("clipper.toolbarHasDraftAria") : t("clipper.toolbarAddNote")
            }
            variant="icon"
          >
            <ChatPlusIcon size={14} />
            {hasNoteDraft ? <span aria-hidden="true" className="ink-draft-dot" /> : null}
          </InkButton>
          <InkButton
            aria-label={t("clipper.toolbarClipSelection")}
            disabled={busy}
            onClick={() => void handleClipSelectionClick()}
            title={t("clipper.toolbarClipSelection")}
            variant="icon"
          >
            <ScissorsIcon size={14} />
          </InkButton>
          {showAiAction ? (
            <>
              <span className="ink-sep" />
              <InkButton
                active={activePopover === "ade"}
                aria-label={t("clipper.toolbarAskAde")}
                aria-pressed={activePopover === "ade"}
                disabled={busy}
                onClick={() => setActivePopover((v) => (v === "ade" ? "none" : "ade"))}
                title={t("clipper.toolbarAskAde")}
                variant="icon"
              >
                <SparklesIcon size={14} />
              </InkButton>
            </>
          ) : null}
          <span className="ink-sep" />
          <InkButton
            active={activePopover === "visibility"}
            aria-expanded={activePopover === "visibility"}
            aria-label={t("clipper.toolbarVisibilityMenuAria")}
            onClick={() => {
              if (!onDisableSite) {
                handleHidePage();
                return;
              }
              setActivePopover((v) => (v === "visibility" ? "none" : "visibility"));
            }}
            title={t("clipper.toolbarVisibilityMenuAria")}
            variant="icon"
          >
            <EyeOffIcon size={13} />
          </InkButton>
        </div>
      </div>

      {activePopover !== "none" ? (
        <div
          className="ink-float-card ink-toolbar-drawer"
          {...INKADE_UI_CHROME_PROPS}
          onMouseDown={(e) => e.stopPropagation()}
          onMouseUp={(e) => e.stopPropagation()}
          ref={drawerRef}
          style={{ left: drawerLeft, top: drawerTop }}
        >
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
            onDisableSite={onDisableSite ? handleDisableSite : undefined}
            onHidePage={handleHidePage}
            onSaveNote={() => void handleHighlight(noteColor, noteText)}
            onSelectNoteColor={setNoteColor}
            onSubmitAde={() => void handleSubmitAde()}
          />
        </div>
      ) : null}
    </>
  );
}
