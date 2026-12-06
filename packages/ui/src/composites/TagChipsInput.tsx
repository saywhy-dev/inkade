"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Badge } from "../control-ui/adapters/inkade-badge.tsx";
import { Input } from "../control-ui/adapters/inkade-input.tsx";
import { CloseIcon } from "../icons/index.ts";
import { normalizeTagKey, stripTagPrefix } from "../lib/tag.ts";
import { cn } from "../lib/utils.ts";

export interface TagSuggestionItem {
  readonly tag: string;
  readonly count?: number | undefined;
}

export interface TagChipsInputHandle {
  /** Commits any uncommitted inline draft text synchronously and returns the resulting tags list. */
  readonly flushPending: () => string[];
  readonly focus: () => void;
}

export interface TagChipsInputProps {
  readonly id?: string | undefined;
  readonly tags: readonly string[];
  readonly onChange: (next: string[]) => void;
  readonly suggestions?: readonly TagSuggestionItem[] | undefined;
  readonly placeholder?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly className?: string | undefined;
  /** Injects a business chip (e.g. Inkade TagPill) while the shell stays core-free. */
  readonly renderTag?: (tag: string, onRemove: () => void) => React.ReactNode;
  readonly ref?: React.Ref<TagChipsInputHandle> | undefined;
}

function isImeKeyEvent(e: React.KeyboardEvent<HTMLInputElement>): boolean {
  return e.nativeEvent.isComposing || e.keyCode === 229;
}

export function TagChipsInput({
  id,
  tags,
  onChange,
  suggestions = [],
  placeholder,
  disabled = false,
  className,
  renderTag,
  ref,
}: TagChipsInputProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const generatedId = useId();
  const listboxId = `${id ?? generatedId}-suggestions`;
  const [draft, setDraft] = useState("");
  const [focused, setFocused] = useState(false);
  const [suggestionsDismissed, setSuggestionsDismissed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [duplicateKey, setDuplicateKey] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const blurTimerRef = useRef<number | null>(null);
  const dupTimerRef = useRef<number | null>(null);
  const composingRef = useRef(false);
  const latestTagsRef = useRef<readonly string[]>(tags);
  const latestDraftRef = useRef<string>(draft);

  useLayoutEffect(() => {
    latestTagsRef.current = tags;
    latestDraftRef.current = draft;
  }, [tags, draft]);

  const normalizedTagSet = useMemo(
    () => new Set(tags.map((item) => normalizeTagKey(item))),
    [tags],
  );

  useEffect(() => {
    return () => {
      if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
      if (dupTimerRef.current !== null) window.clearTimeout(dupTimerRef.current);
    };
  }, []);

  const pulseDuplicate = useCallback((key: string) => {
    setDuplicateKey(key);
    if (dupTimerRef.current !== null) window.clearTimeout(dupTimerRef.current);
    dupTimerRef.current = window.setTimeout(() => {
      dupTimerRef.current = null;
      setDuplicateKey(null);
    }, 650);
  }, []);

  const commitDraftTokens = useCallback(
    (raw: string): string[] => {
      const currentTags = latestTagsRef.current;
      const parts = raw
        .split(/[,，\n]/)
        .map(stripTagPrefix)
        .filter(Boolean);
      if (parts.length === 0) {
        setDraft("");
        latestDraftRef.current = "";
        return [...currentTags];
      }
      const seen = new Set(currentTags.map((item) => normalizeTagKey(item)));
      const additions: string[] = [];
      let lastDupKey: string | null = null;
      for (const part of parts) {
        const key = normalizeTagKey(part);
        if (!seen.has(key)) {
          seen.add(key);
          additions.push(part);
        } else {
          lastDupKey = key;
        }
      }
      const nextTags = additions.length > 0 ? [...currentTags, ...additions] : [...currentTags];
      if (additions.length > 0) {
        latestTagsRef.current = nextTags;
        onChange(nextTags);
      } else if (lastDupKey) {
        pulseDuplicate(lastDupKey);
      }
      setDraft("");
      latestDraftRef.current = "";
      setActiveIndex(-1);
      return nextTags;
    },
    [onChange, pulseDuplicate],
  );

  const addSingleTag = useCallback(
    (tag: string) => {
      const clean = stripTagPrefix(tag);
      if (!clean) return;
      const key = normalizeTagKey(clean);
      const currentTags = latestTagsRef.current;
      if (currentTags.some((item) => normalizeTagKey(item) === key)) {
        pulseDuplicate(key);
        setDraft("");
        latestDraftRef.current = "";
        setActiveIndex(-1);
        return;
      }
      const nextTags = [...currentTags, clean];
      latestTagsRef.current = nextTags;
      onChange(nextTags);
      setDraft("");
      latestDraftRef.current = "";
      setActiveIndex(-1);
    },
    [onChange, pulseDuplicate],
  );

  const removeTag = useCallback(
    (target: string) => {
      const nextTags = latestTagsRef.current.filter((item) => item !== target);
      latestTagsRef.current = nextTags;
      onChange(nextTags);
    },
    [onChange],
  );

  useImperativeHandle(
    ref,
    () => ({
      flushPending: () => {
        const pending = latestDraftRef.current;
        if (!pending.trim()) return [...latestTagsRef.current];
        return commitDraftTokens(pending);
      },
      focus: () => {
        inputRef.current?.focus();
      },
    }),
    [commitDraftTokens],
  );

  const visibleSuggestions = useMemo(() => {
    const q = normalizeTagKey(draft);
    return suggestions
      .filter((item) => !normalizedTagSet.has(normalizeTagKey(item.tag)))
      .filter((item) => !q || normalizeTagKey(item.tag).includes(q))
      .slice(0, 8);
  }, [normalizedTagSet, suggestions, draft]);

  const showSuggestions =
    !disabled &&
    !suggestionsDismissed &&
    (focused || draft.trim().length > 0) &&
    visibleSuggestions.length > 0;

  useEffect(() => {
    if (!showSuggestions) {
      setActiveIndex(-1);
    } else if (activeIndex >= visibleSuggestions.length) {
      setActiveIndex(visibleSuggestions.length - 1);
    }
  }, [showSuggestions, activeIndex, visibleSuggestions.length]);

  const activeOptionId =
    showSuggestions && activeIndex >= 0 && activeIndex < visibleSuggestions.length
      ? `${listboxId}-opt-${activeIndex}`
      : undefined;

  const defaultRenderTag = (tag: string, onRemove: () => void): React.ReactNode => {
    const isPulsing = duplicateKey === normalizeTagKey(tag);
    return (
      <span
        className={cn(
          "inline-flex max-w-full items-center gap-0.5 rounded-md border border-border/75 bg-muted/65 pr-0.5 transition-[border-color,box-shadow] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)]",
          isPulsing && "border-primary/70 ring-1 ring-primary/40",
        )}
        key={tag}
      >
        <Badge className="border-0 bg-transparent px-1.5 py-0 text-[11.5px]" size="sm" variant="secondary">
          {tag}
        </Badge>
        <button
          aria-label={t("composites.removeTagAria", { tag })}
          className="relative inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors duration-[var(--duration-micro)] after:absolute after:-inset-0.5 after:content-[''] hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--border-focus)]"
          disabled={disabled}
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          onMouseDown={(e) => e.preventDefault()}
          tabIndex={-1}
          type="button"
        >
          <CloseIcon className="size-2.5" />
        </button>
      </span>
    );
  };

  return (
    <div className={cn("relative flex w-full flex-col gap-1", className)}>
      {/* Single-box chip flow container */}
      <div
        className={cn(
          "flex min-h-8 w-full flex-wrap items-center gap-1 rounded-[var(--radius-control)] border border-input bg-card px-2 py-1 text-xs transition-[border-color,box-shadow] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)]",
          "hover:border-[color-mix(in_oklab,var(--input)_72%,var(--foreground)_28%)] focus-within:border-[color-mix(in_oklab,var(--primary)_72%,var(--foreground)_28%)] focus-within:ring-1 focus-within:ring-[color-mix(in_oklab,var(--primary)_26%,transparent)]",
          disabled && "cursor-not-allowed opacity-60",
        )}
        onClick={() => {
          if (!disabled) inputRef.current?.focus();
        }}
      >
        {tags.map((tag) =>
          renderTag ? (
            <span key={tag}>{renderTag(tag, () => removeTag(tag))}</span>
          ) : (
            defaultRenderTag(tag, () => removeTag(tag))
          ),
        )}

        <Input
          aria-activedescendant={activeOptionId}
          aria-autocomplete="list"
          aria-controls={showSuggestions ? listboxId : undefined}
          aria-expanded={showSuggestions}
          className="h-5 min-w-20 flex-1 bg-transparent px-0.5 text-xs text-foreground placeholder:text-muted-foreground"
          disabled={disabled}
          id={id}
          onBlur={() => {
            const wasComposing = composingRef.current;
            composingRef.current = false;
            if (blurTimerRef.current !== null) {
              window.clearTimeout(blurTimerRef.current);
            }
            // Defer both draft commit and suggestion collapse past pointer mouseup->click
            // so wrapping a newly added chip never shifts a submit button below out from under the cursor.
            blurTimerRef.current = window.setTimeout(() => {
              blurTimerRef.current = null;
              if (!wasComposing && latestDraftRef.current.trim()) {
                commitDraftTokens(latestDraftRef.current);
              }
              setFocused(false);
              setActiveIndex(-1);
            }, 150);
          }}
          onChange={(e) => {
            const val = e.target.value;
            setSuggestionsDismissed(false);
            // Never split mid-IME composition (e.g. Chinese pinyin typing fullwidth comma)
            if (!composingRef.current && !("isComposing" in e.nativeEvent && (e.nativeEvent as InputEvent).isComposing) && /[,，\n]/.test(val)) {
              commitDraftTokens(val);
            } else {
              setDraft(val);
              latestDraftRef.current = val;
            }
          }}
          onCompositionEnd={(e) => {
            composingRef.current = false;
            const val = e.currentTarget.value;
            if (/[,，\n]/.test(val)) {
              commitDraftTokens(val);
            }
          }}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onFocus={() => {
            if (blurTimerRef.current !== null) {
              window.clearTimeout(blurTimerRef.current);
              blurTimerRef.current = null;
            }
            setFocused(true);
            setSuggestionsDismissed(false);
          }}
          onKeyDown={(e) => {
            if (isImeKeyEvent(e)) return;

            if (e.key === "ArrowDown" && showSuggestions) {
              e.preventDefault();
              setActiveIndex((prev) => (prev + 1) % visibleSuggestions.length);
              return;
            }
            if (e.key === "ArrowUp" && showSuggestions) {
              e.preventDefault();
              setActiveIndex((prev) =>
                prev <= 0 ? visibleSuggestions.length - 1 : prev - 1,
              );
              return;
            }
            if (e.key === "Escape" && showSuggestions) {
              e.preventDefault();
              e.stopPropagation();
              setSuggestionsDismissed(true);
              setActiveIndex(-1);
              return;
            }
            if (e.key === "Enter") {
              if (e.metaKey || e.ctrlKey) {
                // Allow parent Cmd/Ctrl+Enter submission while committing inline draft first
                if (latestDraftRef.current.trim()) {
                  commitDraftTokens(latestDraftRef.current);
                }
                return;
              }
              e.preventDefault();
              if (showSuggestions && activeIndex >= 0 && visibleSuggestions[activeIndex]) {
                addSingleTag(visibleSuggestions[activeIndex].tag);
              } else if (latestDraftRef.current.trim()) {
                commitDraftTokens(latestDraftRef.current);
              }
              return;
            }
            if (e.key === "Backspace" && !latestDraftRef.current && latestTagsRef.current.length > 0) {
              removeTag(latestTagsRef.current[latestTagsRef.current.length - 1]!);
            }
          }}
          placeholder={tags.length === 0 ? placeholder : undefined}
          ref={inputRef}
          role="combobox"
          type="text"
          unstyled
          value={draft}
        />
      </div>

      {showSuggestions ? (
        <ul
          className="absolute inset-x-0 top-full z-[var(--z-popup)] mt-1 flex max-h-40 flex-col gap-0.5 overflow-y-auto rounded-[var(--radius-menu)] border border-border bg-popover p-1 text-xs text-popover-foreground shadow-[var(--elevation-raised)]"
          data-inkade-ui-overlay="true"
          id={listboxId}
          role="listbox"
        >
          {visibleSuggestions.map((item, idx) => {
            const selected = idx === activeIndex;
            return (
              <li
                aria-selected={selected}
                className={cn(
                  "flex cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-menu-item,0.375rem)] px-2 py-1 text-left transition-colors duration-[var(--duration-micro)]",
                  selected
                    ? "bg-accent text-accent-foreground"
                    : "text-foreground hover:bg-accent/70 hover:text-accent-foreground",
                )}
                id={`${listboxId}-opt-${idx}`}
                key={item.tag}
                onClick={() => addSingleTag(item.tag)}
                onMouseDown={(e) => e.preventDefault()}
                onPointerEnter={() => setActiveIndex(idx)}
                role="option"
              >
                <span className="truncate font-medium">{`#${item.tag}`}</span>
                {typeof item.count === "number" && item.count > 0 ? (
                  <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                    {item.count}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
