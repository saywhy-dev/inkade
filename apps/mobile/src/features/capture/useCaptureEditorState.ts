import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CaptureContentInputRef } from "../../capture/capture-editor-types.ts";
import type { CaptureFormState } from "../../capture/useCaptureSubmission.ts";
import {
  isCaptureClipUrlMode,
  type CaptureMorphMode,
} from "../../lib/capture-intent.ts";
import type { CaptureToolbarCommand } from "./CaptureAccessoryToolbar.tsx";
import {
  applyMarkdownInlineWrap,
  applyTriggerSuggestion,
  detectCaptureTrigger,
  insertBlockquoteLine,
  insertChecklistLine,
  insertTriggerPrefix,
  type CaptureEditResult,
  type CaptureSelection,
} from "./capture-helpers.ts";

export interface UseCaptureEditorStateOptions {
  readonly form: CaptureFormState;
  readonly hasIncomingUrl: boolean;
  readonly hasIncomingText: boolean;
  readonly setField: <K extends keyof CaptureFormState>(field: K, value: CaptureFormState[K]) => void;
  readonly selectMorphMode: (mode: CaptureMorphMode) => void;
}

export function useCaptureEditorState({
  form,
  hasIncomingUrl,
  hasIncomingText,
  setField,
  selectMorphMode,
}: UseCaptureEditorStateOptions) {
  const [isPreview, setIsPreview] = useState(false);
  const [optionsExpanded, setOptionsExpanded] = useState(false);
  const [selection, setSelection] = useState<CaptureSelection>({ start: 0, end: 0 });
  const [triggerDismissedAt, setTriggerDismissedAt] = useState<number | null>(null);
  const contentInputRef = useRef<CaptureContentInputRef["current"]>(null);
  const didAutoFocusRef = useRef(false);

  const shouldAutoFocusContent =
    !isCaptureClipUrlMode(form.mode, form.target) &&
    !isPreview &&
    !hasIncomingUrl &&
    !hasIncomingText;

  useEffect(() => {
    if (!shouldAutoFocusContent || didAutoFocusRef.current) return;
    didAutoFocusRef.current = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const rafId = requestAnimationFrame(() => {
      timer = setTimeout(() => {
        contentInputRef.current?.focus();
      }, 120);
    });
    return () => {
      cancelAnimationFrame(rafId);
      if (timer !== null) {
        clearTimeout(timer);
      }
    };
  }, [shouldAutoFocusContent]);

  const activeTrigger = useMemo(() => {
    if (isPreview || isCaptureClipUrlMode(form.mode, form.target)) return null;
    const match = detectCaptureTrigger(form.content, selection.end);
    if (!match) return null;
    if (triggerDismissedAt !== null && match.rangeFrom === triggerDismissedAt) {
      return null;
    }
    return match;
  }, [form.content, form.mode, form.target, isPreview, selection.end, triggerDismissedAt]);

  const applyEditResult = useCallback(
    (result: CaptureEditResult): void => {
      setField("content", result.text);
      setSelection(result.selection);
      setTriggerDismissedAt(null);
      contentInputRef.current?.focus();
    },
    [setField],
  );

  const handleToolbarCommand = useCallback(
    (command: CaptureToolbarCommand): void => {
      switch (command) {
        case "bold":
          applyEditResult(applyMarkdownInlineWrap(form.content, selection, "**"));
          return;
        case "italic":
          applyEditResult(applyMarkdownInlineWrap(form.content, selection, "*"));
          return;
        case "checklist":
          applyEditResult(insertChecklistLine(form.content, selection));
          return;
        case "blockquote":
          applyEditResult(insertBlockquoteLine(form.content, selection));
          return;
        case "wikilink":
          applyEditResult(insertTriggerPrefix(form.content, selection, "[["));
          return;
        case "tag":
          applyEditResult(insertTriggerPrefix(form.content, selection, "#"));
          return;
      }
    },
    [applyEditResult, form.content, selection],
  );

  const handleSelectTriggerSuggestion = useCallback(
    (value: string): void => {
      if (!activeTrigger) return;
      applyEditResult(applyTriggerSuggestion(form.content, activeTrigger, value));
    },
    [activeTrigger, applyEditResult, form.content],
  );

  const handleSelectCaptureMorph = useCallback(
    (nextMode: CaptureMorphMode): void => {
      setIsPreview(false);
      if (nextMode === "note") setOptionsExpanded(false);
      selectMorphMode(nextMode);
    },
    [selectMorphMode],
  );

  return {
    isPreview,
    setIsPreview,
    optionsExpanded,
    setOptionsExpanded,
    setSelection,
    setTriggerDismissedAt,
    contentInputRef,
    activeTrigger,
    handleToolbarCommand,
    handleSelectTriggerSuggestion,
    handleSelectCaptureMorph,
  };
}
