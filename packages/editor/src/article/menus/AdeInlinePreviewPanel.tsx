"use client";

import { autoUpdate, computePosition, flip, offset, shift } from "@floating-ui/dom";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, InlineCallout, ScrollArea, StreamText } from "@inkade/ui";
import { TextSelection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import { CheckIcon, RotateCwIcon, SettingsIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { InkadeTranslate } from "../../core/editor-formatters.ts";
import {
  resolveEditorError,
  TechnicalErrorDetails,
} from "../../core/UserFacingErrorNotice.tsx";

export type IntentId = "polish" | "concise" | "expand" | "translate" | "summarize" | "custom";

const IDLE_AI_REQUEST_STATE: AiActionRequestState = { phase: "idle" };

export const AI_QUICK_INTENTS: ReadonlyArray<{
  readonly id: Exclude<IntentId, "custom">;
  readonly labelKey:
    | "editor.aiPolish"
    | "editor.aiConcise"
    | "editor.aiExpand"
    | "editor.aiTranslate"
    | "editor.aiSummarize";
}> = [
  { id: "polish", labelKey: "editor.aiPolish" },
  { id: "concise", labelKey: "editor.aiConcise" },
  { id: "expand", labelKey: "editor.aiExpand" },
  { id: "translate", labelKey: "editor.aiTranslate" },
  { id: "summarize", labelKey: "editor.aiSummarize" },
];

export function useAdeRewriteRunner({
  editor,
  selectionText,
  onAiRewrite,
  onAiRewriteStream,
  t,
}: {
  readonly editor: Editor;
  readonly selectionText: string;
  readonly onAiRewrite?: ((payload: {
    readonly action: string;
    readonly prompt: string;
    readonly selectedText: string;
    readonly fullMarkdown: string;
  }) => Promise<string>) | undefined;
  readonly onAiRewriteStream?: ((payload: {
    readonly action: IntentId;
    readonly prompt: string;
    readonly selectedText: string;
    readonly fullMarkdown: string;
    readonly onDelta: (chunk: string, accumulated: string) => void;
    readonly signal: AbortSignal;
  }) => Promise<string>) | undefined;
  readonly t: InkadeTranslate;
}) {
  const abortControllerRef = useRef<AbortController | null>(null);
  const [requestState, setRequestState] = useState<AiActionRequestState>(IDLE_AI_REQUEST_STATE);

  const abortActiveStream = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
  }, []);

  useEffect(() => abortActiveStream, [abortActiveStream]);

  const stopToPreview = useCallback(() => {
    abortActiveStream();
    setRequestState((prev) =>
      prev.phase === "running" && prev.preview ? { ...prev, phase: "preview" } : IDLE_AI_REQUEST_STATE,
    );
  }, [abortActiveStream]);

  const runAction = useCallback(
    async (action: IntentId, instructionLabel: string): Promise<void> => {
      abortActiveStream();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      setRequestState({ phase: "running", action, instruction: instructionLabel, preview: "" });

      try {
        const fullMarkdown = editor.getMarkdown();
        let result = "";
        if (onAiRewriteStream) {
          result = await onAiRewriteStream({
            action,
            prompt: instructionLabel,
            selectedText: selectionText,
            fullMarkdown,
            signal: controller.signal,
            onDelta: (_chunk, accumulated) => {
              if (!controller.signal.aborted) {
                setRequestState({
                  phase: "running",
                  action,
                  instruction: instructionLabel,
                  preview: accumulated,
                });
              }
            },
          });
        } else if (onAiRewrite) {
          result = await onAiRewrite({
            action,
            prompt: instructionLabel,
            selectedText: selectionText,
            fullMarkdown,
          });
        }
        if (!controller.signal.aborted) {
          setRequestState({ phase: "preview", action, instruction: instructionLabel, preview: result });
        }
      } catch (err) {
        if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) return;
        const rawMessage = err instanceof Error && err.message ? err.message : "";
        const rawCode =
          typeof err === "object" && err !== null && "code" in err
            ? (err as { code?: unknown }).code
            : undefined;
        const unconfigured =
          (typeof rawCode === "string" && rawCode === "VALIDATION_ERROR") ||
          /disabled|not configured|api key|base url/i.test(rawMessage);
        const resolved = resolveEditorError(err, t("editor.aiRewriteFailed"));
        const message = unconfigured ? t("editor.aiUnconfiguredMessage") : resolved.message;
        const technicalDetail =
          resolved.detail && resolved.detail !== message ? resolved.detail : undefined;
        setRequestState({
          phase: "error",
          action,
          instruction: instructionLabel,
          needsSettings: unconfigured,
          message,
          ...(technicalDetail ? { technicalDetail } : {}),
        });
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
      }
    },
    [abortActiveStream, editor, onAiRewrite, onAiRewriteStream, selectionText, t],
  );

  const resetRequestState = useCallback(() => setRequestState(IDLE_AI_REQUEST_STATE), []);

  // Stable identity: the action menu keeps `runner` in `useCallback` deps (close / dispatch), so a
  // fresh object per render made every streamed delta rebuild the menu handlers.
  return useMemo(
    () => ({ requestState, abortActiveStream, stopToPreview, runAction, resetRequestState }),
    [requestState, abortActiveStream, stopToPreview, runAction, resetRequestState],
  );
}

export type AiActionRequestState =
  | { readonly phase: "idle" }
  | {
      readonly phase: "running";
      readonly action: IntentId;
      readonly instruction: string;
      readonly preview: string;
    }
  | {
      readonly phase: "preview";
      readonly action: IntentId;
      readonly instruction: string;
      readonly preview: string;
    }
  | {
      readonly phase: "error";
      readonly action: IntentId;
      readonly instruction: string;
      readonly message: string;
      readonly technicalDetail?: string | undefined;
      readonly needsSettings: boolean;
    };

export function useFloatingSelectionMenuCoords(
  floatingRef: React.RefObject<HTMLDivElement | null>,
  editor: Editor,
  rangeTo: number,
  onClose: () => void,
): { readonly x: number; readonly y: number } | null {
  const [coords, setCoords] = useState<{ readonly x: number; readonly y: number } | null>(null);

  useLayoutEffect(() => {
    const floatingEl = floatingRef.current;
    if (!floatingEl) return;

    const virtualEl = {
      getBoundingClientRect: (): DOMRect => {
        try {
          const pos = Math.min(rangeTo, editor.state.doc.content.size);
          const c = editor.view.coordsAtPos(pos);
          return new DOMRect(
            c.left,
            c.top,
            Math.max(1, c.right - c.left),
            Math.max(18, c.bottom - c.top),
          );
        } catch {
          // intentional-fallback: best-effort operation failed; use safe fallback value
          return new DOMRect(160, 160, 1, 18);
        }
      },
      contextElement: editor.view.dom,
    };

    const update = (): void => {
      void computePosition(virtualEl, floatingEl, {
        strategy: "fixed",
        placement: "bottom-start",
        middleware: [offset(8), flip({ padding: 12 }), shift({ padding: 12, crossAxis: true })],
      })
        .then(({ x, y }) => {
          const maxY = Math.max(12, window.innerHeight - (floatingEl.offsetHeight || 220) - 12);
          setCoords({ x, y: Math.min(Math.max(12, y), maxY) });
        })
        .catch(() => undefined);
    };

    update();
    return autoUpdate(virtualEl, floatingEl, update);
  }, [editor, floatingRef, rangeTo]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    const onPointerDown = (e: PointerEvent): void => {
      const el = floatingRef.current;
      if (el && e.target instanceof Node && !el.contains(e.target)) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [floatingRef, onClose]);

  return coords;
}

export function AdeInlineResultBody({
  editor,
  selectionRange,
  requestState,
  onOpenAiSettings,
  onRegenerate,
  onDiscard,
  onClose,
}: {
  readonly editor: Editor;
  readonly selectionRange: { readonly from: number; readonly to: number };
  readonly requestState: AiActionRequestState;
  readonly onOpenAiSettings?: (() => void) | undefined;
  readonly onRegenerate: (action: IntentId, instruction: string) => void;
  readonly onDiscard: () => void;
  readonly onClose: () => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();

  if (requestState.phase === "error") {
    return (
      <InlineCallout
        actions={
          requestState.needsSettings && onOpenAiSettings ? (
            <Button
              onClick={() => {
                onClose();
                onOpenAiSettings();
              }}
              size="xs"
              type="button"
              variant="outline"
            >
              <SettingsIcon className="size-3" />
              <span>{t("editor.aiOpenSettingsCta")}</span>
            </Button>
          ) : undefined
        }
        className="flex-wrap items-start px-2.5 py-2"
        role="alert"
        tone="danger"
      >
        <p>{requestState.message}</p>
        <TechnicalErrorDetails detail={requestState.technicalDetail} />
      </InlineCallout>
    );
  }

  if (
    (requestState.phase !== "running" && requestState.phase !== "preview") ||
    (requestState.preview.length === 0 && requestState.phase !== "running")
  ) {
    return null;
  }

  const isRunning = requestState.phase === "running";
  const previewText = requestState.preview;

  const insertPreviewBelow = (): void => {
    const maxPos = editor.state.doc.content.size;
    const clampedTo = Math.min(Math.max(0, selectionRange.to), maxPos);
    let insertPos = clampedTo;
    try {
      const $to = editor.state.doc.resolve(clampedTo);
      insertPos = $to.depth >= 1 ? Math.min($to.after(1), maxPos) : clampedTo;
    } catch {
      insertPos = clampedTo;
    }
    editor
      .chain()
      .focus()
      .insertContentAt(insertPos, `\n\n${previewText}`, { contentType: "markdown" })
      .run();
    onClose();
  };

  const acceptReplacePreview = (): void => {
    const { state } = editor;
    const maxPos = state.doc.content.size;
    const clampedFrom = Math.min(Math.max(0, selectionRange.from), maxPos);
    const clampedTo = Math.min(Math.max(clampedFrom, selectionRange.to), maxPos);
    editor.view.dispatch(
      state.tr.setSelection(TextSelection.create(state.doc, clampedFrom, clampedTo)),
    );
    editor.chain().focus().insertContent(previewText, { contentType: "markdown" }).run();
    onClose();
  };

  return (
    <div className="flex flex-col gap-2 rounded-md border border-border/60 bg-muted/40 p-2.5">
      <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        {t("editor.aiPreviewLabel")}
      </span>
      <ScrollArea
        className="max-h-48"
        contentClassName="whitespace-pre-wrap font-sans text-xs leading-relaxed text-foreground"
        lockAxis="x"
        scrollbarGutter="auto"
        viewportClassName="max-h-48"
      >
        <StreamText streaming={isRunning} text={previewText} />
      </ScrollArea>
      {!isRunning && previewText.length > 0 && (
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <Button onClick={onDiscard} size="xs" type="button" variant="ghost">
            {t("editor.aiDiscard")}
          </Button>
          <Button
            onClick={() => onRegenerate(requestState.action, requestState.instruction)}
            size="xs"
            type="button"
            variant="ghost"
          >
            <RotateCwIcon className="size-3" />
            <span>{t("editor.aiRegenerate")}</span>
          </Button>
          <Button onClick={insertPreviewBelow} size="xs" type="button" variant="outline">
            {t("editor.aiInsertBelow")}
          </Button>
          <Button onClick={acceptReplacePreview} size="xs" type="button" variant="default">
            <CheckIcon />
            <span>{t("editor.aiAcceptReplace")}</span>
          </Button>
        </div>
      )}
    </div>
  );
}
