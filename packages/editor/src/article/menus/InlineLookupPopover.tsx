"use client";

import { ignoreExpectedError } from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, EditorPopoverSurface, InlineCallout, ScrollArea, StreamText, ThinkingIndicator } from "@inkade/ui";
import { BookOpenIcon, CheckIcon, CloseIcon, CopyIcon, StopIcon } from "@inkade/ui/icons";
import { TextSelection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { EditorPortal } from "../../core/EditorPortal.tsx";
import { resolveEditorError } from "../../core/UserFacingErrorNotice.tsx";
import { useFloatingSelectionMenuCoords } from "./AdeInlinePreviewPanel.tsx";
import { resolveEditorDomAnchor } from "./floating-menu-helpers.ts";

export interface InlineLookupPopoverProps {
  readonly editor: Editor;
  readonly documentId?: string | undefined;
  readonly selectionRange: { readonly from: number; readonly to: number; readonly text: string };
  readonly onLookupStream: (payload: {
    readonly selectedText: string;
    readonly prompt: string;
    readonly fullMarkdown: string;
    readonly onDelta: (chunk: string, accumulated: string) => void;
    readonly signal: AbortSignal;
  }) => Promise<string>;
  readonly onClose: () => void;
}

type LookupState =
  | { readonly phase: "loading"; readonly text: string }
  | { readonly phase: "done"; readonly text: string }
  | { readonly phase: "error"; readonly message: string };

interface SavedRestoreSnapshot {
  readonly from: number;
  readonly to: number;
  readonly windowScrollY: number;
  readonly scrollParent: HTMLElement | null;
  readonly scrollParentTop: number;
}

function findScrollableAncestor(el: HTMLElement | null): HTMLElement | null {
  if (typeof window === "undefined" || !el) return null;
  let curr = el.parentElement;
  while (curr) {
    const overflowY = window.getComputedStyle(curr).overflowY;
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") {
      return curr;
    }
    curr = curr.parentElement;
  }
  return null;
}

function captureRestoreSnapshot(
  editor: Editor,
  from: number,
  to: number,
): SavedRestoreSnapshot {
  const dom = resolveEditorDomAnchor(editor);
  const scrollParent = findScrollableAncestor(dom);
  let windowScrollY = 0;
  if (typeof window !== "undefined") {
    windowScrollY = window.scrollY;
  }
  let scrollParentTop = 0;
  if (scrollParent) {
    scrollParentTop = scrollParent.scrollTop;
  }
  return {
    from,
    to,
    windowScrollY,
    scrollParent,
    scrollParentTop,
  };
}

function restoreEditorSelectionAndScroll(editor: Editor, snapshot: SavedRestoreSnapshot): void {
  if (!editor.isDestroyed) {
    try {
      const maxPos = editor.state.doc.content.size;
      const from = Math.min(Math.max(0, snapshot.from), maxPos);
      const to = Math.min(Math.max(from, snapshot.to), maxPos);
      const tr = editor.state.tr
        .setSelection(TextSelection.create(editor.state.doc, from, to))
        .setMeta("addToHistory", false);
      editor.view.dispatch(tr);
      editor.view.focus();
    } catch (err) {
      if (err instanceof RangeError) {
        ignoreExpectedError(err, "not_found");
      } else {
        ignoreExpectedError(err, "cleanup_best_effort");
      }
    }
  }
  if (snapshot.scrollParent) {
    snapshot.scrollParent.scrollTop = snapshot.scrollParentTop;
  }
  if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
    window.scrollTo({ top: snapshot.windowScrollY });
  }
}

/**
 * Strictly read-only inline lookup popover. Never mutates document content and always restores
 * original selection, focus, and scroll position when dismissed.
 */
export function InlineLookupPopover({
  editor,
  documentId,
  selectionRange,
  onLookupStream,
  onClose,
}: InlineLookupPopoverProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const onLookupStreamRef = useRef(onLookupStream);
  const tRef = useRef(t);
  useEffect(() => {
    onLookupStreamRef.current = onLookupStream;
  }, [onLookupStream]);
  useEffect(() => {
    tRef.current = t;
  }, [t]);
  const floatingRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const restoreSnapshotRef = useRef<SavedRestoreSnapshot | null>(null);
  const restoredRef = useRef(false);
  const initialDocumentIdRef = useRef<string | undefined>(documentId);
  const [state, setState] = useState<LookupState>({ phase: "loading", text: "" });
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    if (documentId === undefined) return;
    if (initialDocumentIdRef.current === undefined) {
      initialDocumentIdRef.current = documentId;
      return;
    }
    if (initialDocumentIdRef.current !== documentId) {
      initialDocumentIdRef.current = documentId;
      abortRef.current?.abort();
      abortRef.current = null;
      onClose();
    }
  }, [documentId, onClose]);

  useLayoutEffect(() => {
    if (restoreSnapshotRef.current === null) {
      restoreSnapshotRef.current = captureRestoreSnapshot(
        editor,
        selectionRange.from,
        selectionRange.to,
      );
    }
  }, [editor, selectionRange.from, selectionRange.to]);

  const restoreOnce = useCallback(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    const snap = restoreSnapshotRef.current;
    if (snap) restoreEditorSelectionAndScroll(editor, snap);
  }, [editor]);

  const handleClose = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    restoreOnce();
    onClose();
  }, [onClose, restoreOnce]);

  const handleStop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setState((prev) =>
      prev.phase === "loading" ? { phase: "done", text: prev.text } : prev,
    );
  }, []);

  const handleCopy = useCallback(() => {
    if (state.phase === "error" || !state.text.trim()) return;
    setCopyState("idle");
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      setCopyState("failed");
      return;
    }
    void navigator.clipboard
      .writeText(state.text)
      .then(() => setCopyState("copied"))
      .catch(() => setCopyState("failed"));
  }, [state]);

  useEffect(() => {
    const controller = new AbortController();
    abortRef.current = controller;
    setState({ phase: "loading", text: "" });
    setCopyState("idle");

    void (async () => {
      try {
        const result = await onLookupStreamRef.current({
          selectedText: selectionRange.text,
          prompt: tRef.current("editor.inlineLookupPrompt"),
          fullMarkdown: editor.getMarkdown(),
          signal: controller.signal,
          onDelta: (_chunk, accumulated) => {
            if (!controller.signal.aborted) {
              setState({ phase: "loading", text: accumulated });
            }
          },
        });
        if (!controller.signal.aborted) {
          setState({ phase: "done", text: result });
        }
      } catch (err) {
        if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) return;
        const resolved = resolveEditorError(err, tRef.current("editor.inlineLookupFailed"));
        setState({ phase: "error", message: resolved.message });
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
      }
    })();

    return () => {
      controller.abort();
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    };
  }, [editor, selectionRange.text]);

  const coords = useFloatingSelectionMenuCoords(
    floatingRef,
    editor,
    selectionRange.to,
    handleClose,
  );

  const isLoading = state.phase === "loading";
  const hasText = state.phase !== "error" && state.text.trim().length > 0;
  let copyLabel = t("editor.inlineLookupCopy");
  if (copyState === "copied") {
    copyLabel = t("editor.inlineLookupCopied");
  } else if (copyState === "failed") {
    copyLabel = t("editor.inlineLookupCopyFailed");
  }

  return (
    <EditorPortal anchor={resolveEditorDomAnchor(editor)}>
      <EditorPopoverSurface
        className="fixed w-[22rem] gap-2 p-3"
        data-slot="inline-lookup-popover"
        data-testid="editor-inline-lookup-popover"
        density="panel"
        role="dialog"
        style={
          coords
            ? { top: `${coords.y}px`, left: `${coords.x}px`, visibility: "visible" }
            : { top: "-9999px", left: "-9999px", visibility: "hidden" }
        }
        surfaceRef={floatingRef}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-semibold text-foreground">
            <BookOpenIcon className="size-3.5 shrink-0 text-primary" />
            <span className="truncate">{t("editor.inlineLookupTitle")}</span>
          </span>
          <div className="flex shrink-0 items-center gap-1">
            {isLoading && (
              <Button
                aria-label={t("editor.aiStopStreaming")}
                onClick={handleStop}
                size="icon-xs"
                type="button"
                variant="ghost"
              >
                <StopIcon className="size-3" />
              </Button>
            )}
            <Button
              aria-label={t("common.close")}
              data-testid="inline-lookup-close-btn"
              onClick={handleClose}
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <CloseIcon />
            </Button>
          </div>
        </div>

        <p className="truncate rounded bg-muted/60 px-2 py-1 text-[11px] text-muted-foreground">
          {selectionRange.text}
        </p>

        {state.phase === "error" ? (
          <InlineCallout className="px-2.5 py-2 text-xs" role="alert" tone="danger">
            {state.message}
          </InlineCallout>
        ) : (
          <ScrollArea
            className="max-h-48"
            contentClassName="whitespace-pre-wrap font-sans text-xs leading-relaxed text-foreground"
            lockAxis="x"
            scrollbarGutter="auto"
            viewportClassName="max-h-48"
          >
            {isLoading && !state.text ? (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <ThinkingIndicator size="sm" />
                <span>{t("editor.inlineLookupLoading")}</span>
              </div>
            ) : (
              <StreamText streaming={isLoading} text={state.text} />
            )}
          </ScrollArea>
        )}

        <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2">
          <span className="text-[10px] text-muted-foreground">
            {t("editor.inlineLookupReadOnlyBadge")}
          </span>
          {hasText && (
            <Button
              aria-live="polite"
              data-testid="inline-lookup-copy-btn"
              onClick={handleCopy}
              size="xs"
              type="button"
              variant="outline"
            >
              {copyState === "copied" ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
              <span className={copyState === "failed" ? "text-destructive-text" : undefined}>
                {copyLabel}
              </span>
            </Button>
          )}
        </div>
      </EditorPopoverSurface>
    </EditorPortal>
  );
}
