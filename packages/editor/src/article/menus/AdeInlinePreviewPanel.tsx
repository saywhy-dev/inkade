"use client";

import { autoUpdate, computePosition, flip, offset, shift } from "@floating-ui/dom";
import type { AiRewriteAction } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, InlineCallout, ScrollArea, StreamText } from "@inkade/ui";
import type { Editor } from "@tiptap/react";
import { CheckIcon, CopyIcon, RotateCwIcon, SettingsIcon, UndoIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { InkadeTranslate } from "../../core/editor-formatters.ts";
import {
  resolveEditorError,
  TechnicalErrorDetails,
} from "../../core/UserFacingErrorNotice.tsx";
import { sanitizeMarkdownRawHtml } from "../../core/html-sanitize.ts";
import {
  applyInlineRewriteSingleTransaction,
  revertInlineRewriteTransaction,
  type InlineRewriteContextSnapshot,
  type InlineRewriteInversePlan,
  type InlineRewriteValidationFailureReason,
} from "./inline-rewrite-transaction.ts";
import { AI_REWRITE_ACTIONS } from "@inkade/core/pure";

export type IntentId = AiRewriteAction;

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
  { id: AI_REWRITE_ACTIONS.byKey.Polish, labelKey: "editor.aiPolish" },
  { id: AI_REWRITE_ACTIONS.byKey.Concise, labelKey: "editor.aiConcise" },
  { id: AI_REWRITE_ACTIONS.byKey.Expand, labelKey: "editor.aiExpand" },
  { id: AI_REWRITE_ACTIONS.byKey.Translate, labelKey: "editor.aiTranslate" },
  { id: AI_REWRITE_ACTIONS.byKey.Summarize, labelKey: "editor.aiSummarize" },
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
  const markApplied = useCallback(
    (payload: {
      readonly action: IntentId;
      readonly instruction: string;
      readonly appliedFrom?: number | undefined;
      readonly appliedTo?: number | undefined;
      readonly originalText: string;
      readonly replacementText: string;
      readonly inversePlan?: InlineRewriteInversePlan | undefined;
    }) => {
      setRequestState({ phase: "applied", ...payload });
    },
    [],
  );
  const markConflict = useCallback(
    (payload: {
      readonly action: IntentId;
      readonly instruction: string;
      readonly candidateText: string;
      readonly reason: InlineRewriteValidationFailureReason;
    }) => {
      setRequestState({ phase: "conflict", ...payload });
    },
    [],
  );

  // Stable identity: the action menu keeps `runner` in `useCallback` deps (close / dispatch), so a
  // fresh object per render made every streamed delta rebuild the menu handlers.
  return useMemo(
    () => ({
      requestState,
      abortActiveStream,
      stopToPreview,
      runAction,
      resetRequestState,
      markApplied,
      markConflict,
    }),
    [
      requestState,
      abortActiveStream,
      stopToPreview,
      runAction,
      resetRequestState,
      markApplied,
      markConflict,
    ],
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
      readonly phase: "applied";
      readonly action: IntentId;
      readonly instruction: string;
      readonly appliedFrom?: number | undefined;
      readonly appliedTo?: number | undefined;
      readonly originalText: string;
      readonly replacementText: string;
      readonly inversePlan?: InlineRewriteInversePlan | undefined;
    }
  | {
      readonly phase: "conflict";
      readonly action: IntentId;
      readonly instruction: string;
      readonly candidateText: string;
      readonly reason: InlineRewriteValidationFailureReason;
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

function resolveConflictMessage(
  reason: InlineRewriteValidationFailureReason,
  t: InkadeTranslate,
): string {
  switch (reason) {
    case "VERSION_MISMATCH":
      return t("editor.aiConflictVersionMismatch");
    case "WORKSPACE_MISMATCH":
    case "DOCUMENT_MISMATCH":
      return t("editor.aiConflictDocumentMismatch");
    case "RANGE_INVALID":
      return t("editor.aiConflictRangeInvalid");
    case "TEXT_CHANGED":
      return t("editor.aiConflictDesc");
    case "EMPTY_REPLACEMENT":
      return t("editor.aiConflictEmptyReplacement");
    case "INLINE_ATOM_PROTECTED":
      return t("editor.aiConflictInlineAtomProtected");
  }
}

function copyTextBestEffort(text: string, onResult: (ok: boolean) => void): void {
  if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
    onResult(false);
    return;
  }
  void navigator.clipboard
    .writeText(text)
    .then(() => onResult(true))
    .catch(() => onResult(false));
}

function AppliedRewriteNotice({
  originalText,
  replacementText,
  onUndo,
  onRetry,
  onClose,
}: {
  readonly originalText: string;
  readonly replacementText: string;
  readonly onUndo: () => void;
  readonly onRetry: () => void;
  readonly onClose: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div
      className="flex flex-col gap-2 rounded-md border border-border/60 bg-muted/40 p-2.5"
      data-testid="ai-rewrite-applied-bar"
    >
      <span className="text-[11px] font-semibold text-foreground">
        {t("editor.aiAppliedTitle")}
      </span>
      <div className="grid grid-cols-1 gap-1.5 text-[11px]">
        <div className="rounded bg-destructive/10 px-2 py-1 text-muted-foreground line-through">
          <span className="mr-1 font-semibold no-underline">{t("editor.aiCompareOriginalLabel")}:</span>
          {originalText}
        </div>
        <div className="rounded bg-primary/10 px-2 py-1 text-foreground">
          <span className="mr-1 font-semibold">{t("editor.aiCompareNewLabel")}:</span>
          {replacementText}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        <Button data-testid="ai-rewrite-undo-btn" onClick={onUndo} size="xs" type="button" variant="outline">
          <UndoIcon className="size-3" />
          <span>{t("editor.aiUndoReplace")}</span>
        </Button>
        <Button data-testid="ai-rewrite-retry-btn" onClick={onRetry} size="xs" type="button" variant="ghost">
          <RotateCwIcon className="size-3" />
          <span>{t("editor.aiRegenerate")}</span>
        </Button>
        <Button onClick={onClose} size="xs" type="button" variant="default">
          <CheckIcon />
          <span>{t("editor.aiDone")}</span>
        </Button>
      </div>
    </div>
  );
}

function ConflictRewriteNotice({
  candidateText,
  reason,
  onRetry,
  onDiscard,
}: {
  readonly candidateText: string;
  readonly reason: InlineRewriteValidationFailureReason;
  readonly onRetry: () => void;
  readonly onDiscard: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  let copyLabel = t("editor.aiCopyCandidate");
  if (copyState === "copied") {
    copyLabel = t("editor.aiCandidateCopied");
  } else if (copyState === "failed") {
    copyLabel = t("editor.aiCopyCandidateFailed");
  }

  return (
    <InlineCallout
      className="flex flex-col items-stretch gap-2 px-2.5 py-2"
      role="alert"
      testId="ai-rewrite-conflict-callout"
      tone="warning"
    >
      <div className="flex flex-col gap-1">
        <p className="text-xs font-semibold">{t("editor.aiConflictTitle")}</p>
        <p className="text-[11px] leading-relaxed">{resolveConflictMessage(reason, t)}</p>
      </div>
      <ScrollArea
        className="max-h-32 rounded border border-border/60 bg-background/70 px-2 py-1.5"
        contentClassName="whitespace-pre-wrap font-sans text-xs text-foreground"
        lockAxis="x"
        scrollbarGutter="auto"
        viewportClassName="max-h-32"
      >
        {candidateText}
      </ScrollArea>
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        <Button
          aria-live="polite"
          data-testid="ai-rewrite-copy-candidate-btn"
          onClick={() => {
            setCopyState("idle");
            copyTextBestEffort(candidateText, (ok) =>
              setCopyState(ok ? "copied" : "failed"),
            );
          }}
          size="xs"
          type="button"
          variant="outline"
        >
          {copyState === "copied" ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
          <span className={copyState === "failed" ? "text-destructive-text" : undefined}>
            {copyLabel}
          </span>
        </Button>
        <Button onClick={onRetry} size="xs" type="button" variant="ghost">
          <RotateCwIcon className="size-3" />
          <span>{t("editor.aiRegenerate")}</span>
        </Button>
        <Button onClick={onDiscard} size="xs" type="button" variant="ghost">
          {t("editor.aiDiscard")}
        </Button>
      </div>
    </InlineCallout>
  );
}

function insertMarkdownPreviewBelow(
  editor: Editor,
  selectionRange: { readonly from: number; readonly to: number },
  previewText: string,
  onClose: () => void,
): void {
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
    .insertContentAt(insertPos, sanitizeMarkdownRawHtml(`\n\n${previewText}`), {
      contentType: "markdown",
    })
    .run();
  onClose();
}

export function AdeInlineResultBody({
  editor,
  selectionRange,
  initialContext,
  currentContext,
  requestState,
  onOpenAiSettings,
  onRegenerate,
  onApplied,
  onConflict,
  onUndoApplied,
  onDiscard,
  onClose,
}: {
  readonly editor: Editor;
  readonly selectionRange: {
    readonly from: number;
    readonly to: number;
    readonly text?: string | undefined;
  };
  readonly initialContext?: InlineRewriteContextSnapshot | undefined;
  readonly currentContext?: InlineRewriteContextSnapshot | undefined;
  readonly requestState: AiActionRequestState;
  readonly onOpenAiSettings?: (() => void) | undefined;
  readonly onRegenerate: (action: IntentId, instruction: string) => void;
  readonly onApplied?: ((payload: {
    readonly action: IntentId;
    readonly instruction: string;
    readonly appliedFrom?: number | undefined;
    readonly appliedTo?: number | undefined;
    readonly originalText: string;
    readonly replacementText: string;
    readonly inversePlan?: InlineRewriteInversePlan | undefined;
  }) => void) | undefined;
  readonly onConflict?: ((payload: {
    readonly action: IntentId;
    readonly instruction: string;
    readonly candidateText: string;
    readonly reason: InlineRewriteValidationFailureReason;
  }) => void) | undefined;
  readonly onUndoApplied?: (() => void) | undefined;
  readonly onDiscard: () => void;
  readonly onClose: () => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const [undoConflict, setUndoConflict] = useState<{
    readonly reason: InlineRewriteValidationFailureReason;
    readonly candidateText: string;
  } | null>(null);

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

  if (requestState.phase === "applied") {
    const handleUndoApplied = (): void => {
      const appliedFrom = requestState.appliedFrom ?? selectionRange.from;
      const appliedTo = requestState.appliedTo ?? selectionRange.to;
      const revertResult = revertInlineRewriteTransaction(
        editor,
        {
          appliedFrom,
          appliedTo,
          originalText: requestState.originalText,
          replacementText: requestState.replacementText,
          inversePlan: requestState.inversePlan,
        },
        requestState.inversePlan,
      );
      if (!revertResult.reverted) {
        setUndoConflict({
          reason: revertResult.reason,
          candidateText: requestState.replacementText,
        });
        onConflict?.({
          action: requestState.action,
          instruction: requestState.instruction,
          candidateText: requestState.replacementText,
          reason: revertResult.reason,
        });
        return;
      }
      setUndoConflict(null);
      if (onUndoApplied) {
        onUndoApplied();
      } else {
        onClose();
      }
    };
    return (
      <>
        {undoConflict && !onConflict ? (
          <InlineCallout className="px-2.5 py-2 text-xs" role="alert" tone="warning">
            {resolveConflictMessage(undoConflict.reason, t)}
          </InlineCallout>
        ) : null}
        <AppliedRewriteNotice
          onClose={onClose}
          onRetry={() => onRegenerate(requestState.action, requestState.instruction)}
          onUndo={handleUndoApplied}
          originalText={requestState.originalText}
          replacementText={requestState.replacementText}
        />
      </>
    );
  }

  if (requestState.phase === "conflict") {
    return (
      <ConflictRewriteNotice
        candidateText={requestState.candidateText}
        onDiscard={onDiscard}
        onRetry={() => onRegenerate(requestState.action, requestState.instruction)}
        reason={requestState.reason}
      />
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
    insertMarkdownPreviewBelow(editor, selectionRange, previewText, onClose);
  };

  const acceptReplacePreview = (): void => {
    setUndoConflict(null);
    const safeInitialContext = initialContext !== undefined ? initialContext : {};
    const safeCurrentContext = currentContext !== undefined ? currentContext : safeInitialContext;
    const result = applyInlineRewriteSingleTransaction(
      editor,
      {
        from: selectionRange.from,
        to: selectionRange.to,
        ...(selectionRange.text !== undefined ? { originalText: selectionRange.text } : {}),
      },
      previewText,
      safeInitialContext,
      safeCurrentContext,
    );
    if (!result.applied) {
      onConflict?.({
        action: requestState.action,
        instruction: requestState.instruction,
        candidateText: previewText,
        reason: result.reason,
      });
      return;
    }
    if (onApplied) {
      onApplied({
        action: requestState.action,
        instruction: requestState.instruction,
        appliedFrom: result.appliedFrom,
        appliedTo: result.appliedTo,
        originalText: result.originalText,
        replacementText: result.replacementText,
        inversePlan: result.inversePlan,
      });
      return;
    }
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
