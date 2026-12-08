import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TextInput } from "react-native";
import type { CaptureFormState } from "../../capture/useCaptureSubmission.ts";
import type { CaptureTarget } from "../../lib/capture-intent.ts";
import type { CaptureToolbarCommand } from "./CaptureAccessoryToolbar.tsx";
import {
  applyMarkdownInlineWrap,
  applyTriggerSuggestion,
  detectCaptureTrigger,
  insertBlockquoteLine,
  insertChecklistLine,
  insertTriggerPrefix,
  insertVoiceTranscriptToggle,
  type CaptureEditResult,
  type CaptureSelection,
} from "./capture-helpers.ts";

export interface UseCaptureEditorStateOptions {
  readonly form: CaptureFormState;
  readonly hasIncomingUrl: boolean;
  readonly hasIncomingText: boolean;
  readonly setField: <K extends keyof CaptureFormState>(field: K, value: CaptureFormState[K]) => void;
  readonly selectTarget: (target: CaptureTarget) => void;
}

export function useCaptureEditorState({
  form,
  hasIncomingUrl,
  hasIncomingText,
  setField,
  selectTarget,
}: UseCaptureEditorStateOptions) {
  const { t } = useInkadeTranslation();
  const [isPreview, setIsPreview] = useState(false);
  const [optionsExpanded, setOptionsExpanded] = useState(false);
  const [selection, setSelection] = useState<CaptureSelection>({ start: 0, end: 0 });
  const [triggerDismissedAt, setTriggerDismissedAt] = useState<number | null>(null);
  const contentInputRef = useRef<React.ComponentRef<typeof TextInput> | null>(null);
  const didAutoFocusRef = useRef(false);

  const shouldAutoFocusContent =
    form.target !== "clip" && !isPreview && !hasIncomingUrl && !hasIncomingText;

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
    if (isPreview || form.target === "clip") return null;
    const match = detectCaptureTrigger(form.content, selection.end);
    if (!match) return null;
    if (triggerDismissedAt !== null && match.rangeFrom === triggerDismissedAt) {
      return null;
    }
    return match;
  }, [form.content, form.target, isPreview, selection.end, triggerDismissedAt]);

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
        case "voiceToggle":
          applyEditResult(
            insertVoiceTranscriptToggle(form.content, selection, t("mobile.capture.voiceTranscript")),
          );
          return;
      }
    },
    [applyEditResult, form.content, selection, t],
  );

  const handleSelectTriggerSuggestion = useCallback(
    (value: string): void => {
      if (!activeTrigger) return;
      applyEditResult(applyTriggerSuggestion(form.content, activeTrigger, value));
    },
    [activeTrigger, applyEditResult, form.content],
  );

  const handleSelectCaptureTarget = useCallback(
    (key: CaptureTarget): void => {
      setIsPreview(false);
      if (key === "daily") setOptionsExpanded(false);
      selectTarget(key);
    },
    [selectTarget],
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
    handleSelectCaptureTarget,
  };
}
