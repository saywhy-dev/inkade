import { useInkadeTranslation } from "@inkade/i18n";
import { Button, CaseSensitiveIcon, cn, EditorPopoverSurface, Input, isImeReactKeyEvent } from "@inkade/ui";
import type { EditorView } from "@tiptap/pm/view";
import type { Editor } from "@tiptap/react";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  CloseIcon,
  SearchIcon,
  TransferHorizontalIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DocumentFindReplaceRow } from "./DocumentFindReplaceRow.tsx";
import {
  applyDomHighlights,
  createDomFindEngine,
  createProseMirrorFindEngine,
  createTextareaFindEngine,
  createTiptapFindEngine,
  findTextareaMatches,
  type FindEngineAdapter,
  type FindMatchStatus,
} from "./find-engines.ts";

export { applyDomHighlights, findTextareaMatches };

export interface DocumentFindBarProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly editor?: Editor | null | undefined;
  readonly prosemirrorView?: EditorView | null | undefined;
  readonly prosemirrorTxSeq?: number | undefined;
  readonly textareaRef?: React.RefObject<HTMLTextAreaElement | null> | undefined;
  readonly textareaValue?: string | undefined;
  readonly onTextareaValueChange?: ((next: string) => void) | undefined;
  readonly containerRef?: React.RefObject<HTMLElement | null> | undefined;
  readonly canReplace?: boolean | undefined;
  readonly initialShowReplace?: boolean | undefined;
  readonly className?: string | undefined;
}

const EMPTY_STATUS: FindMatchStatus = { matchCount: 0, activeIndex: -1 };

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
  const [prevOpen, setPrevOpen] = useState(open);
  const [prevInitialShowReplace, setPrevInitialShowReplace] = useState(initialShowReplace);
  if (prevOpen !== open || prevInitialShowReplace !== initialShowReplace) {
    setPrevOpen(open);
    setPrevInitialShowReplace(initialShowReplace);
    if (open && initialShowReplace) {
      setShowReplace(true);
    }
  }
  const [status, setStatus] = useState<FindMatchStatus>(EMPTY_STATUS);
  const queryInputRef = useRef<HTMLInputElement | null>(null);
  const appliedQueryRef = useRef<{ query: string; caseSensitive: boolean } | null>(null);
  const latestTextRef = useRef({ textareaValue, onTextareaValueChange });

  useEffect(() => {
    latestTextRef.current = { textareaValue, onTextareaValueChange };
  });

  const hasTextareaEngine = !editor && !prosemirrorView && Boolean(textareaRef);
  const engine = useMemo<FindEngineAdapter>(() => {
    if (editor) return createTiptapFindEngine(editor);
    if (prosemirrorView) return createProseMirrorFindEngine(prosemirrorView);
    if (hasTextareaEngine && textareaRef) {
      return createTextareaFindEngine({
        textareaRef,
        getText: () => latestTextRef.current.textareaValue ?? textareaRef.current?.value ?? "",
        onTextChange: (next) => latestTextRef.current.onTextareaValueChange?.(next),
        getRestoreFocusEl: () => queryInputRef.current,
      });
    }
    return createDomFindEngine(containerRef);
  }, [containerRef, editor, hasTextareaEngine, prosemirrorView, textareaRef]);

  const supportsReplace =
    engine.supportsReplace && (engine.id !== "textarea" || Boolean(onTextareaValueChange));

  useLayoutEffect(() => {
    if (!open) return undefined;
    const input = queryInputRef.current;
    input?.focus();
    input?.select();
    if (typeof window === "undefined" || document.activeElement === input) {
      return undefined;
    }
    const id = window.requestAnimationFrame(() => {
      queryInputRef.current?.focus();
      queryInputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(id);
  }, [open]);

  useEffect(() => {
    if (!open) {
      appliedQueryRef.current = null;
      engine.clear();
      setStatus(EMPTY_STATUS);
      return;
    }
    const applied = appliedQueryRef.current;
    appliedQueryRef.current = { query, caseSensitive };
    if (applied && applied.query === query && applied.caseSensitive === caseSensitive) {
      // Only the searched text changed (source-mode typing). Revalidate through the
      // caret-preserving path: `setQuery` would reset the selection to match #1 and steal focus
      // from the textarea on every keystroke.
      if (!engine.refreshMatches) return;
      setStatus(engine.refreshMatches(query, caseSensitive));
      return;
    }
    setStatus(engine.setQuery(query, caseSensitive));
  }, [open, query, caseSensitive, engine, textareaValue]);

  useEffect(() => () => engine.clear(), [engine]);

  useEffect(() => {
    if (!open || !engine.subscribe) return;
    return engine.subscribe(setStatus);
  }, [open, engine]);

  useEffect(() => {
    if (!open || engine.id !== "prosemirror" || !engine.readStatus) return;
    setStatus(engine.readStatus());
  }, [open, engine, prosemirrorTxSeq]);

  const stepMatch = useCallback((dir: 1 | -1) => {
    const next = dir === 1 ? engine.stepNext() : engine.stepPrev();
    if (next) setStatus(next);
  }, [engine]);

  const handleClose = useCallback(() => {
    engine.clear();
    onClose();
  }, [engine, onClose]);

  if (!open) return null;

  const { matchCount, activeIndex } = status;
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
              if (isImeReactKeyEvent(e)) return;
              if (e.key === "Escape") {
                e.preventDefault();
                handleClose();
              } else if (e.key === "Enter") {
                e.preventDefault();
                if (e.shiftKey) stepMatch(-1);
                else stepMatch(1);
              }
            }}
            placeholder={t("editor.findPlaceholder")}
            ref={queryInputRef}
            size="xs"
            startAddon={<SearchIcon className="size-3.5 text-muted-foreground" />}
            value={query}
          />
        </div>

        <Button
          aria-label={t("editor.findCaseSensitiveAria")}
          aria-pressed={caseSensitive}
          onClick={() => setCaseSensitive((prev) => !prev)}
          size="icon-sm"
          title={t("editor.findCaseSensitiveAria")}
          type="button"
          variant={caseSensitive ? "secondary" : "ghost"}
        >
          <CaseSensitiveIcon className="size-4" />
        </Button>

        {countLabel ? (
          <span
            className="min-w-12 px-1 text-center font-mono text-[11px] tabular-nums text-muted-foreground"
            data-testid="document-find-counter"
          >
            {countLabel}
          </span>
        ) : null}

        <Button aria-label={t("editor.findPreviousAria")} disabled={matchCount === 0} onClick={() => stepMatch(-1)} size="icon-sm" title={t("editor.findPreviousAria")} type="button" variant="ghost">
          <ChevronUpIcon className="size-4" />
        </Button>

        <Button aria-label={t("editor.findNextAria")} disabled={matchCount === 0} onClick={() => stepMatch(1)} size="icon-sm" title={t("editor.findNextAria")} type="button" variant="ghost">
          <ChevronDownIcon className="size-4" />
        </Button>

        {canReplace && supportsReplace && (
          <Button
            aria-label={t("editor.findToggleReplaceAria")}
            aria-pressed={showReplace}
            onClick={() => setShowReplace((prev) => !prev)}
            size="icon-sm"
            title={t("editor.findToggleReplaceAria")}
            type="button"
            variant={showReplace ? "secondary" : "ghost"}
          >
            <TransferHorizontalIcon className="size-4" />
          </Button>
        )}

        <Button
          aria-label={t("common.close")}
          onClick={handleClose}
          size="icon-sm"
          type="button"
          variant="ghost"
        >
          <CloseIcon className="size-4" />
        </Button>
      </div>

      {canReplace && supportsReplace && showReplace && (
        <DocumentFindReplaceRow
          matchCount={matchCount}
          onChangeReplaceText={setReplaceText}
          onClose={handleClose}
          onReplaceAll={() => engine.replaceAll?.(replaceText)}
          onReplaceCurrent={() => engine.replaceCurrent?.(replaceText)}
          replaceText={replaceText}
        />
      )}
    </EditorPopoverSurface>
  );
}
