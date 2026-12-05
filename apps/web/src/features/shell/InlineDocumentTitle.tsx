"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { cn } from "@inkade/ui";
import type React from "react";
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef } from "react";
import { useDebounceCallback } from "usehooks-ts";

export interface InlineDocumentTitleHandle {
  readonly focusEnd: () => void;
}

export interface InlineDocumentTitleCommitOptions {
  readonly keepalive?: boolean | undefined;
}

export interface InlineDocumentTitleProps {
  readonly title: string;
  readonly documentId: string;
  readonly readOnly?: boolean | undefined;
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
export const InlineDocumentTitle = forwardRef<InlineDocumentTitleHandle, InlineDocumentTitleProps>(
  function InlineDocumentTitle(
    { title, documentId, readOnly = false, onCommitTitle, onEnterToBody, className },
    ref,
  ): React.ReactElement {
    const { t } = useInkadeTranslation();
    const headingRef = useRef<HTMLHeadingElement>(null);
    const composingRef = useRef(false);
    const lastCommittedRef = useRef(title);
    const draftTextRef = useRef<string | null>(null);
    const lastDocIdRef = useRef(documentId);
    const onCommitRef = useRef(onCommitTitle);
    onCommitRef.current = onCommitTitle;
    const latestTitleRef = useRef(title);
    latestTitleRef.current = title;
    const latestReadOnlyRef = useRef(readOnly);
    latestReadOnlyRef.current = readOnly;
    const committedSessionRef = useRef<{
      readonly documentId: string;
      readonly readOnly: boolean;
      readonly onCommitTitle: (
        nextTitle: string,
        targetDocumentId?: string,
        options?: InlineDocumentTitleCommitOptions,
      ) => void;
    }>({ documentId, readOnly, onCommitTitle });

    const scheduleCommit = useDebounceCallback(() => {
      const el = headingRef.current;
      const raw = draftTextRef.current ?? el?.textContent ?? "";
      const cleaned = raw.replace(/\r?\n/g, " ").trim();
      if (cleaned && cleaned !== lastCommittedRef.current) {
        lastCommittedRef.current = cleaned;
        draftTextRef.current = null;
        committedSessionRef.current.onCommitTitle(cleaned, committedSessionRef.current.documentId);
      }
    }, 750);

    useEffect(() => {
      if (committedSessionRef.current.documentId === documentId) {
        committedSessionRef.current = { documentId, readOnly, onCommitTitle };
      }
    }, [documentId, onCommitTitle, readOnly]);

    // Initialize & sync DOM text before paint; flush pending edits on doc switch, unmount, or pagehide
    useLayoutEffect(() => {
      const el = headingRef.current;
      const currentTitle = latestTitleRef.current;
      lastDocIdRef.current = documentId;
      committedSessionRef.current = {
        documentId,
        readOnly: latestReadOnlyRef.current,
        onCommitTitle: onCommitRef.current,
      };
      lastCommittedRef.current = currentTitle;
      draftTextRef.current = null;
      if (el && el.textContent !== currentTitle) {
        el.textContent = currentTitle;
      }

      const flushSessionDraft = (keepalive: boolean): void => {
        scheduleCommit.cancel();
        const session = committedSessionRef.current;
        if (session.readOnly) return;
        const raw = draftTextRef.current ?? headingRef.current?.textContent ?? "";
        const cleaned = raw.replace(/\r?\n/g, " ").trim();
        draftTextRef.current = null;
        if (cleaned && cleaned !== lastCommittedRef.current) {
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
    }, [documentId, scheduleCommit]);

    // Keep DOM synced with external title updates when not actively editing
    useLayoutEffect(() => {
      const el = headingRef.current;
      if (lastDocIdRef.current !== documentId) return;
      const isFocused = typeof document !== "undefined" && document.activeElement === el;
      if (!isFocused && draftTextRef.current === null && el && el.textContent !== title) {
        lastCommittedRef.current = title;
        el.textContent = title;
      }
    }, [documentId, title]);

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
      }),
      [],
    );

    const flushCommit = (): void => {
      scheduleCommit.cancel();
      const el = headingRef.current;
      if (!el) return;
      const cleaned = (el.textContent ?? "").replace(/\r?\n/g, " ").trim();
      draftTextRef.current = null;
      if (!cleaned) {
        // Never persist an empty title; restore last known good title on blur
        el.textContent = lastCommittedRef.current;
        return;
      }
      if (cleaned !== lastCommittedRef.current) {
        lastCommittedRef.current = cleaned;
        committedSessionRef.current.onCommitTitle(cleaned, committedSessionRef.current.documentId);
      }
    };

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
          draftTextRef.current = headingRef.current?.textContent ?? "";
          scheduleCommit();
        }}
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onInput={() => {
          if (composingRef.current) return;
          draftTextRef.current = headingRef.current?.textContent ?? "";
          scheduleCommit();
        }}
        onKeyDown={(e) => {
          if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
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
          const plain = e.clipboardData.getData("text/plain").replace(/\r?\n/g, " ");
          document.execCommand("insertText", false, plain);
        }}
        ref={headingRef}
        spellCheck={false}
        suppressContentEditableWarning
      />
    );
  },
);
