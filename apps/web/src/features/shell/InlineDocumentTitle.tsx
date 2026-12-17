"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { cn, useSaveFlushHandler } from "@inkade/ui";
import type React from "react";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef } from "react";
import { useDebounceCallback } from "usehooks-ts";
import { isImeReactKeyEvent } from "../../lib/shortcuts.ts";

export interface InlineDocumentTitleHandle {
  readonly focusEnd: () => void;
  readonly flushCommit: () => void;
}

export interface InlineDocumentTitleCommitOptions {
  readonly keepalive?: boolean | undefined;
}

export interface InlineDocumentTitleProps {
  readonly title: string;
  readonly documentId: string;
  readonly sessionKey?: string | undefined;
  readonly allowEmpty?: boolean | undefined;
  readonly readOnly?: boolean | undefined;
  readonly onDraftChange?: ((nextTitle: string) => void) | undefined;
  readonly onCommitTitle: (
    nextTitle: string,
    targetDocumentId?: string,
    options?: InlineDocumentTitleCommitOptions,
  ) => void;
  readonly onEnterToBody?: (() => void) | undefined;
  readonly className?: string | undefined;
}

/**
 * Seamless Notion/Capacities-style inline editable document title (`<h1 contentEditable>`).
 * Preserves true semantic heading role, zero layout shift on click, direct caret placement
 * where clicked, CJK IME safety, debounced auto-save, and smooth Enter/ArrowDown flow into body.
 */
function collapseTitleNewlines(raw: string): string {
  return raw.replace(/\r?\n/g, " ");
}

function cleanTitleText(raw: string): string {
  return collapseTitleNewlines(raw).trim();
}

export const InlineDocumentTitle = forwardRef<InlineDocumentTitleHandle, InlineDocumentTitleProps>(
  function InlineDocumentTitle(
    {
      title,
      documentId,
      sessionKey,
      allowEmpty = false,
      readOnly = false,
      onDraftChange,
      onCommitTitle,
      onEnterToBody,
      className,
    },
    ref,
  ): React.ReactElement {
    const { t } = useInkadeTranslation();
    const effectiveSessionKey = sessionKey ?? documentId;
    const headingRef = useRef<HTMLHeadingElement>(null);
    const composingRef = useRef(false);
    const lastCommittedRef = useRef(title);
    const draftTextRef = useRef<string | null>(null);
    const lastSessionKeyRef = useRef(effectiveSessionKey);
    const onCommitRef = useRef(onCommitTitle);
    const onDraftChangeRef = useRef(onDraftChange);
    const latestDocIdRef = useRef(documentId);
    const latestTitleRef = useRef(title);
    const latestReadOnlyRef = useRef(readOnly);
    const latestAllowEmptyRef = useRef(allowEmpty);
    useLayoutEffect(() => {
      onCommitRef.current = onCommitTitle;
      onDraftChangeRef.current = onDraftChange;
      latestDocIdRef.current = documentId;
      latestTitleRef.current = title;
      latestReadOnlyRef.current = readOnly;
      latestAllowEmptyRef.current = allowEmpty;
    });
    const committedSessionRef = useRef<{
      readonly sessionKey: string;
      readonly documentId: string;
      readonly readOnly: boolean;
      readonly onCommitTitle: (
        nextTitle: string,
        targetDocumentId?: string,
        options?: InlineDocumentTitleCommitOptions,
      ) => void;
    }>({ sessionKey: effectiveSessionKey, documentId, readOnly, onCommitTitle });

    const runDebouncedCommit = useCallback(() => {
      const el = headingRef.current;
      const cleaned = cleanTitleText(draftTextRef.current ?? el?.textContent ?? "");
      const canPersist = latestAllowEmptyRef.current ? true : cleaned.length > 0;
      if (canPersist && cleaned !== lastCommittedRef.current) {
        lastCommittedRef.current = cleaned;
        draftTextRef.current = null;
        committedSessionRef.current.onCommitTitle(cleaned, committedSessionRef.current.documentId);
      }
    }, []);
    const scheduleCommit = useDebounceCallback(runDebouncedCommit, 750);

    useEffect(() => {
      if (committedSessionRef.current.sessionKey === effectiveSessionKey) {
        committedSessionRef.current = {
          sessionKey: effectiveSessionKey,
          documentId,
          readOnly,
          onCommitTitle,
        };
      }
    }, [documentId, effectiveSessionKey, onCommitTitle, readOnly]);

    // Initialize & sync DOM text before paint; flush pending edits on session switch, unmount, or pagehide
    useLayoutEffect(() => {
      const el = headingRef.current;
      const currentTitle = latestTitleRef.current;
      const prevDocId = committedSessionRef.current.documentId;
      const isFocused = typeof document !== "undefined" && Boolean(el) && document.activeElement === el;
      const liveText = el?.textContent ?? "";
      const preserveFocusedDraftPromotion =
        isFocused &&
        prevDocId.startsWith("doc_draft_") &&
        !latestDocIdRef.current.startsWith("doc_draft_") &&
        liveText.trim().length > 0;
      lastSessionKeyRef.current = effectiveSessionKey;
      committedSessionRef.current = {
        sessionKey: effectiveSessionKey,
        documentId: latestDocIdRef.current,
        readOnly: latestReadOnlyRef.current,
        onCommitTitle: onCommitRef.current,
      };
      lastCommittedRef.current = currentTitle;
      if (preserveFocusedDraftPromotion) {
        draftTextRef.current = liveText;
        if (cleanTitleText(liveText) !== currentTitle) {
          scheduleCommit();
        }
      } else {
        draftTextRef.current = null;
        if (el && el.textContent !== currentTitle) {
          el.textContent = currentTitle;
        }
      }

      const flushSessionDraft = (keepalive: boolean): void => {
        scheduleCommit.cancel();
        const session = committedSessionRef.current;
        if (session.readOnly) return;
        const cleaned = cleanTitleText(draftTextRef.current ?? headingRef.current?.textContent ?? "");
        draftTextRef.current = null;
        const canPersist = latestAllowEmptyRef.current ? true : cleaned.length > 0;
        if (canPersist && cleaned !== lastCommittedRef.current) {
          lastCommittedRef.current = cleaned;
          session.onCommitTitle(
            cleaned,
            session.documentId,
            keepalive ? { keepalive: true } : undefined,
          );
        }
      };

      const handleUnloadFlush = (): void => {
        flushSessionDraft(true);
      };

      if (typeof window !== "undefined") {
        window.addEventListener("beforeunload", handleUnloadFlush);
        window.addEventListener("pagehide", handleUnloadFlush);
      }

      return () => {
        if (typeof window !== "undefined") {
          window.removeEventListener("beforeunload", handleUnloadFlush);
          window.removeEventListener("pagehide", handleUnloadFlush);
        }
        flushSessionDraft(false);
      };
    }, [effectiveSessionKey, scheduleCommit]);

    // Keep DOM synced with external title updates when not actively editing
    useLayoutEffect(() => {
      const el = headingRef.current;
      if (lastSessionKeyRef.current !== effectiveSessionKey) return;
      const isFocused = typeof document !== "undefined" && document.activeElement === el;
      if (!isFocused && draftTextRef.current === null && el && el.textContent !== title) {
        lastCommittedRef.current = title;
        el.textContent = title;
      }
    }, [effectiveSessionKey, title]);

    const flushCommit = useCallback((): void => {
      scheduleCommit.cancel();
      const el = headingRef.current;
      if (!el) return;
      const cleaned = cleanTitleText(el.textContent ?? "");
      draftTextRef.current = null;
      if (!cleaned && !latestAllowEmptyRef.current) {
        // Never persist an empty title unless allowEmpty is enabled; restore last known good title on blur
        el.textContent = lastCommittedRef.current;
        return;
      }
      if (cleaned !== lastCommittedRef.current) {
        lastCommittedRef.current = cleaned;
        committedSessionRef.current.onCommitTitle(cleaned, committedSessionRef.current.documentId);
      }
    }, [scheduleCommit]);

    useSaveFlushHandler(flushCommit, !readOnly);

    useImperativeHandle(
      ref,
      () => ({
        focusEnd: () => {
          const el = headingRef.current;
          if (!el) return;
          el.focus();
          const sel = window.getSelection();
          if (sel) {
            const range = document.createRange();
            range.selectNodeContents(el);
            range.collapse(false);
            sel.removeAllRanges();
            sel.addRange(range);
          }
        },
        flushCommit,
      }),
      [flushCommit],
    );

    return (
      <h1
        className={cn(
          "inkade-inline-title min-w-0 break-words rounded-md text-2xl font-bold tracking-tight text-foreground outline-none transition-colors sm:text-3xl leading-[1.22]",
          !readOnly && "cursor-text",
          className,
        )}
        contentEditable={readOnly ? false : "plaintext-only"}
        data-placeholder={t("document.untitledPlaceholder")}
        data-testid="document-inline-title"
        onBlur={flushCommit}
        onCompositionEnd={() => {
          composingRef.current = false;
          const next = headingRef.current?.textContent ?? "";
          draftTextRef.current = next;
          onDraftChangeRef.current?.(cleanTitleText(next));
          scheduleCommit();
        }}
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onInput={() => {
          if (composingRef.current) return;
          const next = headingRef.current?.textContent ?? "";
          draftTextRef.current = next;
          onDraftChangeRef.current?.(cleanTitleText(next));
          scheduleCommit();
        }}
        onKeyDown={(e) => {
          if (composingRef.current || isImeReactKeyEvent(e)) return;
          if (e.key === "Enter") {
            e.preventDefault();
            flushCommit();
            headingRef.current?.blur();
            onEnterToBody?.();
            return;
          }
          if (e.key === "ArrowDown" && !e.shiftKey && !e.metaKey && !e.ctrlKey && onEnterToBody) {
            e.preventDefault();
            flushCommit();
            headingRef.current?.blur();
            onEnterToBody();
            return;
          }
          if (e.key === "Escape") {
            e.preventDefault();
            scheduleCommit.cancel();
            draftTextRef.current = null;
            if (headingRef.current) {
              headingRef.current.textContent = lastCommittedRef.current;
              headingRef.current.blur();
            }
          }
        }}
        onPaste={(e) => {
          if (readOnly) return;
          e.preventDefault();
          const plain = collapseTitleNewlines(e.clipboardData.getData("text/plain"));
          document.execCommand("insertText", false, plain);
        }}
        ref={headingRef}
        spellCheck={false}
        suppressContentEditableWarning
      />
    );
  },
);
