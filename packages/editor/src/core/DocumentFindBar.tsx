import { useInkadeTranslation } from "@inkade/i18n";
import type { EditorView } from "@tiptap/pm/view";
import type { Editor } from "@tiptap/react";
import { AltArrowDownIcon } from "@solar-icons/react/linear/alt-arrow-down";
import { AltArrowUpIcon } from "@solar-icons/react/linear/alt-arrow-up";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { MagnifierIcon } from "@solar-icons/react/linear/magnifier";
import { RoundTransferHorizontalIcon } from "@solar-icons/react/linear/round-transfer-horizontal";
import { TransferHorizontalIcon } from "@solar-icons/react/linear/transfer-horizontal";
import { Button, CaseSensitiveIcon, cn, EditorPopoverSurface, Input } from "@inkade/ui";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  dispatchClearSearch,
  dispatchFindNextMatch,
  dispatchFindPreviousMatch,
  dispatchReplaceAllMatches,
  dispatchReplaceCurrentMatch,
  dispatchSetSearchTerm,
  getSearchReplaceState,
} from "../article/extensions/search-replace.ts";
import {
  dispatchViewClearSearch,
  dispatchViewFindNextMatch,
  dispatchViewFindPreviousMatch,
  dispatchViewSetSearchTerm,
} from "./prosemirror-search.ts";

export interface DocumentFindBarProps {
  readonly open: boolean;
  readonly onClose: () => void;
  /** Live TipTap editor instance when editing articles/clips in rich mode. */
  readonly editor?: Editor | null | undefined;
  /** Raw ProseMirror EditorView instance (OutlineEditor) using DecorationSet search. */
  readonly prosemirrorView?: EditorView | null | undefined;
  /** Monotonic transaction counter from a raw ProseMirror view to keep counts synced after edits. */
  readonly prosemirrorTxSeq?: number | undefined;
  /** Live Markdown source textarea target when editing in source mode. */
  readonly textareaRef?: React.RefObject<HTMLTextAreaElement | null> | undefined;
  readonly textareaValue?: string | undefined;
  readonly onTextareaValueChange?: ((next: string) => void) | undefined;
  /** Static DOM container when searching read-only ArticleReader views (never mutates .ProseMirror). */
  readonly containerRef?: React.RefObject<HTMLElement | null> | undefined;
  readonly canReplace?: boolean | undefined;
  readonly initialShowReplace?: boolean | undefined;
  readonly className?: string | undefined;
}

interface TextareaMatchRange {
  readonly start: number;
  readonly end: number;
}

const DOM_MARK_ATTR = "data-inkade-dom-search";
const DOM_ACTIVE_ATTR = "data-inkade-dom-search-active";

export function findTextareaMatches(
  text: string,
  query: string,
  caseSensitive: boolean,
): TextareaMatchRange[] {
  if (!query || !text) return [];
  const needle = caseSensitive ? query : query.toLowerCase();
  const hay = caseSensitive ? text : text.toLowerCase();
  const matches: TextareaMatchRange[] = [];
  let start = 0;
  while (start <= hay.length - needle.length) {
    const idx = hay.indexOf(needle, start);
    if (idx === -1) break;
    matches.push({ start: idx, end: idx + needle.length });
    start = idx + Math.max(1, needle.length);
  }
  return matches;
}

function selectTextareaMatch(
  textarea: HTMLTextAreaElement | null,
  match: TextareaMatchRange | undefined,
  restoreFocusTo: HTMLInputElement | null,
): void {
  if (!textarea || !match) return;
  try {
    textarea.setSelectionRange(match.start, match.end);
    const before = textarea.value.slice(0, match.start);
    const lineCount = before.split("\n").length;
    const lineHeight = Number.parseFloat(window.getComputedStyle(textarea).lineHeight) || 20;
    const targetTop = Math.max(0, (lineCount - 3) * lineHeight);
    textarea.scrollTop = targetTop;
  } catch {
    // Ignore selection errors in detached/non-browser environments
  } finally {
    if (restoreFocusTo && document.activeElement !== restoreFocusTo) {
      restoreFocusTo.focus();
    }
  }
}

function clearDomHighlights(root: HTMLElement | null): void {
  if (!root) return;
  const marks = root.querySelectorAll(`mark[${DOM_MARK_ATTR}]`);
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    const text = document.createTextNode(mark.textContent ?? "");
    parent.replaceChild(text, mark);
    parent.normalize();
  }
}

export function applyDomHighlights(
  root: HTMLElement | null,
  query: string,
  caseSensitive: boolean,
): HTMLElement[] {
  clearDomHighlights(root);
  if (!root || !query) {
    return [];
  }

  const needle = caseSensitive ? query : query.toLowerCase();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parentEl = node.parentElement;
      if (!parentEl) return NodeFilter.FILTER_REJECT;
      // Invariant: NEVER mutate live ProseMirror-owned DOM; use prosemirrorView/editor targets instead.
      if (
        parentEl.closest(".ProseMirror") ||
        parentEl.closest("[data-inkade-ui-overlay]") ||
        parentEl.closest('[data-testid="document-find-bar"]')
      ) {
        return NodeFilter.FILTER_REJECT;
      }
      const tag = parentEl.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "TEXTAREA" || tag === "INPUT") {
        return NodeFilter.FILTER_REJECT;
      }
      const value = node.nodeValue ?? "";
      if (!value) return NodeFilter.FILTER_REJECT;
      const hay = caseSensitive ? value : value.toLowerCase();
      return hay.includes(needle) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    },
  });

  const textNodes: Text[] = [];
  let curr = walker.nextNode();
  while (curr) {
    textNodes.push(curr as Text);
    curr = walker.nextNode();
  }

  const createdMarks: HTMLElement[] = [];
  for (const textNode of textNodes) {
    const raw = textNode.nodeValue ?? "";
    const hay = caseSensitive ? raw : raw.toLowerCase();
    let start = 0;
    const frag = document.createDocumentFragment();
    let changed = false;

    while (start <= hay.length - needle.length) {
      const idx = hay.indexOf(needle, start);
      if (idx === -1) break;
      changed = true;
      if (idx > start) {
        frag.appendChild(document.createTextNode(raw.slice(start, idx)));
      }
      const mark = document.createElement("mark");
      mark.setAttribute(DOM_MARK_ATTR, "true");
      mark.className = "inkade-search-match";
      mark.textContent = raw.slice(idx, idx + needle.length);
      frag.appendChild(mark);
      createdMarks.push(mark);
      start = idx + Math.max(1, needle.length);
    }

    if (changed) {
      if (start < raw.length) {
        frag.appendChild(document.createTextNode(raw.slice(start)));
      }
      textNode.parentNode?.replaceChild(frag, textNode);
    }
  }

  return createdMarks;
}

export function DocumentFindBar({
  open,
  onClose,
  editor,
  prosemirrorView,
  prosemirrorTxSeq = 0,
  textareaRef,
  textareaValue,
  onTextareaValueChange,
  containerRef,
  canReplace = false,
  initialShowReplace = false,
  className,
}: DocumentFindBarProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const [query, setQuery] = useState("");
  const [replaceText, setReplaceText] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [showReplace, setShowReplace] = useState(initialShowReplace);
  const [matchCount, setMatchCount] = useState(0);
  const [activeIndex, setActiveIndex] = useState(-1);
  const queryInputRef = useRef<HTMLInputElement | null>(null);
  const domMarksRef = useRef<HTMLElement[]>([]);
  const textareaMatchesRef = useRef<TextareaMatchRange[]>([]);

  const usesTextareaEngine = !editor && !prosemirrorView && Boolean(textareaRef);
  const supportsReplace = Boolean(editor) || (usesTextareaEngine && Boolean(onTextareaValueChange));

  useLayoutEffect(() => {
    if (!open) return undefined;
    setShowReplace((prev) => prev || initialShowReplace);
    const input = queryInputRef.current;
    input?.focus();
    input?.select();
    if (
      typeof window === "undefined" ||
      (typeof document !== "undefined" && document.activeElement === input)
    ) {
      return undefined;
    }
    const id = window.requestAnimationFrame(() => {
      queryInputRef.current?.focus();
      queryInputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(id);
  }, [open, initialShowReplace]);

  // Sync query & case sensitivity to active search engine
  useEffect(() => {
    if (!open) {
      if (editor && !editor.isDestroyed) {
        dispatchClearSearch(editor);
      }
      if (prosemirrorView && !prosemirrorView.isDestroyed) {
        dispatchViewClearSearch(prosemirrorView);
      }
      clearDomHighlights(containerRef?.current ?? null);
      domMarksRef.current = [];
      textareaMatchesRef.current = [];
      setMatchCount(0);
      setActiveIndex(-1);
      return;
    }

    if (editor && !editor.isDestroyed) {
      dispatchSetSearchTerm(editor, query, caseSensitive);
      const state = getSearchReplaceState(editor.state);
      setMatchCount(state.matches.length);
      setActiveIndex(state.activeIndex);
      return;
    }

    if (prosemirrorView && !prosemirrorView.isDestroyed) {
      dispatchViewSetSearchTerm(prosemirrorView, query, caseSensitive);
      const state = getSearchReplaceState(prosemirrorView.state);
      setMatchCount(state.matches.length);
      setActiveIndex(state.activeIndex);
      return;
    }

    if (textareaRef) {
      const text = textareaValue ?? textareaRef.current?.value ?? "";
      const matches = findTextareaMatches(text, query, caseSensitive);
      textareaMatchesRef.current = matches;
      setMatchCount(matches.length);
      if (matches.length > 0) {
        setActiveIndex(0);
        selectTextareaMatch(textareaRef.current, matches[0], queryInputRef.current);
      } else {
        setActiveIndex(-1);
      }
      return;
    }

    // Static DOM search (read-only ArticleReader views)
    const container = containerRef?.current ?? null;
    const marks = applyDomHighlights(container, query, caseSensitive);
    domMarksRef.current = marks;
    setMatchCount(marks.length);
    if (marks.length > 0) {
      setActiveIndex(0);
      marks[0]!.classList.add("inkade-search-match-active");
      marks[0]!.setAttribute(DOM_ACTIVE_ATTR, "true");
      marks[0]!.scrollIntoView({ block: "center", behavior: "smooth" });
    } else {
      setActiveIndex(-1);
    }

    return () => {
      clearDomHighlights(container);
      domMarksRef.current = [];
    };
  }, [open, query, caseSensitive, editor, prosemirrorView, textareaRef, textareaValue, containerRef]);

  // Subscribe to TipTap transactions so match counter stays exact after edits or replacements
  useEffect(() => {
    if (!open || !editor || editor.isDestroyed) return;
    const syncState = (): void => {
      const st = getSearchReplaceState(editor.state);
      setMatchCount(st.matches.length);
      setActiveIndex(st.activeIndex);
    };
    editor.on("transaction", syncState);
    return () => {
      editor.off("transaction", syncState);
    };
  }, [open, editor]);

  // Sync raw ProseMirror EditorView search state when transactions advance
  useEffect(() => {
    if (!open || !prosemirrorView || prosemirrorView.isDestroyed) return;
    const st = getSearchReplaceState(prosemirrorView.state);
    setMatchCount(st.matches.length);
    setActiveIndex(st.activeIndex);
  }, [open, prosemirrorView, prosemirrorTxSeq]);

  const highlightDomIndex = useCallback((nextIdx: number) => {
    const marks = domMarksRef.current;
    if (marks.length === 0) return;
    const normalized = ((nextIdx % marks.length) + marks.length) % marks.length;
    for (let i = 0; i < marks.length; i += 1) {
      const m = marks[i]!;
      if (i === normalized) {
        m.classList.add("inkade-search-match-active");
        m.setAttribute(DOM_ACTIVE_ATTR, "true");
        m.scrollIntoView({ block: "center", behavior: "smooth" });
      } else {
        m.classList.remove("inkade-search-match-active");
        m.removeAttribute(DOM_ACTIVE_ATTR);
      }
    }
    setActiveIndex(normalized);
  }, []);

  const stepTextareaIndex = useCallback(
    (nextIdx: number) => {
      const matches = textareaMatchesRef.current;
      if (matches.length === 0 || !textareaRef) return;
      const normalized = ((nextIdx % matches.length) + matches.length) % matches.length;
      setActiveIndex(normalized);
      selectTextareaMatch(textareaRef.current, matches[normalized], queryInputRef.current);
    },
    [textareaRef],
  );

  const handleNext = useCallback(() => {
    if (editor && !editor.isDestroyed) {
      dispatchFindNextMatch(editor);
      return;
    }
    if (prosemirrorView && !prosemirrorView.isDestroyed) {
      dispatchViewFindNextMatch(prosemirrorView);
      const st = getSearchReplaceState(prosemirrorView.state);
      setMatchCount(st.matches.length);
      setActiveIndex(st.activeIndex);
      return;
    }
    if (usesTextareaEngine) {
      stepTextareaIndex((activeIndex < 0 ? 0 : activeIndex) + 1);
      return;
    }
    if (domMarksRef.current.length > 0) {
      highlightDomIndex((activeIndex < 0 ? 0 : activeIndex) + 1);
    }
  }, [editor, prosemirrorView, usesTextareaEngine, activeIndex, stepTextareaIndex, highlightDomIndex]);

  const handlePrevious = useCallback(() => {
    if (editor && !editor.isDestroyed) {
      dispatchFindPreviousMatch(editor);
      return;
    }
    if (prosemirrorView && !prosemirrorView.isDestroyed) {
      dispatchViewFindPreviousMatch(prosemirrorView);
      const st = getSearchReplaceState(prosemirrorView.state);
      setMatchCount(st.matches.length);
      setActiveIndex(st.activeIndex);
      return;
    }
    if (usesTextareaEngine) {
      stepTextareaIndex((activeIndex <= 0 ? 0 : activeIndex) - 1);
      return;
    }
    if (domMarksRef.current.length > 0) {
      highlightDomIndex((activeIndex <= 0 ? 0 : activeIndex) - 1);
    }
  }, [editor, prosemirrorView, usesTextareaEngine, activeIndex, stepTextareaIndex, highlightDomIndex]);

  const handleReplaceCurrent = useCallback(() => {
    if (editor && !editor.isDestroyed) {
      dispatchReplaceCurrentMatch(editor, replaceText);
      return;
    }
    if (usesTextareaEngine && onTextareaValueChange) {
      const matches = textareaMatchesRef.current;
      const text = textareaValue ?? textareaRef?.current?.value ?? "";
      const idx = activeIndex >= 0 ? activeIndex : 0;
      const match = matches[idx];
      if (!match) return;
      const next = text.slice(0, match.start) + replaceText + text.slice(match.end);
      onTextareaValueChange(next);
    }
  }, [editor, usesTextareaEngine, onTextareaValueChange, textareaValue, textareaRef, activeIndex, replaceText]);

  const handleReplaceAll = useCallback(() => {
    if (editor && !editor.isDestroyed) {
      dispatchReplaceAllMatches(editor, replaceText);
      return;
    }
    if (usesTextareaEngine && onTextareaValueChange) {
      const matches = textareaMatchesRef.current;
      const text = textareaValue ?? textareaRef?.current?.value ?? "";
      if (matches.length === 0) return;
      let next = text;
      for (let i = matches.length - 1; i >= 0; i -= 1) {
        const m = matches[i]!;
        next = next.slice(0, m.start) + replaceText + next.slice(m.end);
      }
      onTextareaValueChange(next);
    }
  }, [editor, usesTextareaEngine, onTextareaValueChange, textareaValue, textareaRef, replaceText]);

  const handleClose = useCallback(() => {
    if (editor && !editor.isDestroyed) {
      dispatchClearSearch(editor);
    }
    if (prosemirrorView && !prosemirrorView.isDestroyed) {
      dispatchViewClearSearch(prosemirrorView);
    }
    clearDomHighlights(containerRef?.current ?? null);
    domMarksRef.current = [];
    textareaMatchesRef.current = [];
    onClose();
  }, [editor, prosemirrorView, containerRef, onClose]);

  if (!open) {
    return null;
  }

  const countLabel =
    query.length === 0
      ? ""
      : matchCount > 0 && activeIndex >= 0
        ? t("editor.findMatchCounter", { current: activeIndex + 1, total: matchCount })
        : t("editor.findNoMatches");

  return (
    <EditorPopoverSurface
      className={cn("sticky top-2 ms-auto w-fit max-w-full gap-1.5 p-2", className)}
      data-testid="document-find-bar"
      density="panel"
      role="search"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <div className="relative flex min-w-44 items-center sm:min-w-56">
          <Input
            aria-label={t("editor.findInputAria")}
            autoFocus
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                handleClose();
              } else if (e.key === "Enter") {
                e.preventDefault();
                if (e.shiftKey) {
                  handlePrevious();
                } else {
                  handleNext();
                }
              }
            }}
            placeholder={t("editor.findPlaceholder")}
            ref={queryInputRef}
            size="xs"
            startAddon={<MagnifierIcon className="size-3.5 text-muted-foreground" />}
            value={query}
          />
        </div>

        <Button
          aria-label={t("editor.findCaseSensitiveAria")}
          aria-pressed={caseSensitive}
          onClick={() => setCaseSensitive((prev) => !prev)}
          size="icon-xs"
          title={t("editor.findCaseSensitiveAria")}
          type="button"
          variant={caseSensitive ? "secondary" : "ghost"}
        >
          <CaseSensitiveIcon className="size-3.5" />
        </Button>

        {countLabel ? (
          <span
            className="min-w-12 px-1 text-center font-mono text-[11px] tabular-nums text-muted-foreground"
            data-testid="document-find-counter"
          >
            {countLabel}
          </span>
        ) : null}

        <Button
          aria-label={t("editor.findPreviousAria")}
          disabled={matchCount === 0}
          onClick={handlePrevious}
          size="icon-xs"
          title={t("editor.findPreviousAria")}
          type="button"
          variant="ghost"
        >
          <AltArrowUpIcon className="size-3.5" />
        </Button>

        <Button
          aria-label={t("editor.findNextAria")}
          disabled={matchCount === 0}
          onClick={handleNext}
          size="icon-xs"
          title={t("editor.findNextAria")}
          type="button"
          variant="ghost"
        >
          <AltArrowDownIcon className="size-3.5" />
        </Button>

        {canReplace && supportsReplace && (
          <Button
            aria-label={t("editor.findToggleReplaceAria")}
            aria-pressed={showReplace}
            onClick={() => setShowReplace((prev) => !prev)}
            size="icon-xs"
            title={t("editor.findToggleReplaceAria")}
            type="button"
            variant={showReplace ? "secondary" : "ghost"}
          >
            <TransferHorizontalIcon className="size-3.5" />
          </Button>
        )}

        <Button
          aria-label={t("common.close")}
          onClick={handleClose}
          size="icon-xs"
          type="button"
          variant="ghost"
        >
          <CloseIcon className="size-3.5" />
        </Button>
      </div>

      {canReplace && supportsReplace && showReplace && (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-1.5">
          <div className="flex min-w-44 flex-1 items-center sm:min-w-56">
            <Input
              aria-label={t("editor.replaceInputAria")}
              onChange={(e) => setReplaceText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  handleClose();
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  handleReplaceCurrent();
                }
              }}
              placeholder={t("editor.replacePlaceholder")}
              size="xs"
              value={replaceText}
            />
          </div>
          <Button
            disabled={matchCount === 0}
            onClick={handleReplaceCurrent}
            size="xs"
            type="button"
            variant="outline"
          >
            <TransferHorizontalIcon className="size-3" />
            <span>{t("editor.replaceOne")}</span>
          </Button>
          <Button
            disabled={matchCount === 0}
            onClick={handleReplaceAll}
            size="xs"
            type="button"
            variant="outline"
          >
            <RoundTransferHorizontalIcon className="size-3" />
            <span>{t("editor.replaceAll")}</span>
          </Button>
        </div>
      )}
    </EditorPopoverSurface>
  );
}
